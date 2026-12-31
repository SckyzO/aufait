import { describe, expect, test } from 'vitest';
import type { Inbox, Overview } from '../../src/shared/api.ts';
import type { RepoSetting } from '../../src/shared/sources.ts';
import { NOW, repo, TOKEN } from '../fake-forge/world.ts';
import { produced, startApi } from './api-harness.ts';

/** Three repositories: two of acme, followed in full, and one of ann, which no source owns. */
async function start() {
  const api = await startApi();
  await api.add();
  await api.collect('1');
  const list = async () => (await api.send<RepoSetting[]>('GET', '/api/repos')).body;
  const choose = (n: number, choice: unknown) =>
    api.send<RepoSetting>('PATCH', `/api/repos/${encodeURIComponent(`${api.host}/${n}`)}`, choice);
  return { ...api, list, choose };
}

describe('the repositories', () => {
  test('are told with what is chosen for them, and what it gives today', async () => {
    const { list, stores, host, world, collect } = await start();
    world.repos.push(repo(4, { archived: true, fork: true }));
    await collect('1');
    stores.forge.replaceItems(`${host}/1`, [], NOW);
    stores.forge.setReadable(`${host}/2`, false);
    stores.forge.choose(`${host}/2`, { pinned: true });
    const found = await list();
    const common = { sourceId: '1', archived: false, fork: false, readable: true, read: false };
    const auto = { follow: 'auto', pinned: false, space: 'auto' };
    expect(found).toStrictEqual([
      {
        ...{ ...common, id: `${host}/1`, owner: 'acme', name: 'widget-1' },
        ...{ read: true, follow: 'full', choice: auto },
      },
      {
        ...{ ...common, id: `${host}/2`, owner: 'acme', name: 'widget-2' },
        ...{ readable: false, follow: 'full', choice: { ...auto, pinned: true } },
      },
      // Read by the token, and shown nowhere: this list is where to find it.
      {
        ...{ ...common, id: `${host}/3`, owner: 'ann', name: 'widget-3' },
        ...{ follow: null, choice: auto },
      },
      {
        ...{ ...common, id: `${host}/4`, owner: 'acme', name: 'widget-4' },
        ...{ archived: true, fork: true, follow: null, choice: auto },
      },
    ]);
  });

  test('one is hidden, then found again', async () => {
    const { choose, list, host, snapshot, collector } = await start();
    const { status, body } = await choose(1, { follow: 'hidden' });
    expect(status).toBe(200);
    expect(body).toMatchObject({ id: `${host}/1`, follow: null, choice: { follow: 'hidden' } });
    expect(snapshot().repos.map(({ id }) => id)).toEqual([`${host}/2`]);
    expect(collector.requested).toEqual([]);
    expect((await choose(1, { follow: 'auto' })).body.follow).toBe('full');
    expect((await list()).map(({ follow }) => follow)).toEqual(['full', 'full', null]);
  });

  test('one followed in full that is shown again is read at once', async () => {
    const { choose, collector, stores, host } = await start();
    stores.forge.replaceItems(`${host}/1`, [], NOW);
    await choose(1, { follow: 'hidden' });
    await choose(1, { follow: 'auto' });
    expect(collector.requested).toEqual(['1']);
  });

  test('a choice keeps the other one', async () => {
    const { choose } = await start();
    await choose(1, { pinned: true });
    const { body } = await choose(1, { follow: 'mine' });
    expect(body).toMatchObject({ follow: 'mine', choice: { follow: 'mine', pinned: true } });
  });

  test('repository settings survive removing and adding the same source', async () => {
    const { add, choose, collect, list, send } = await start();
    await choose(2, { pinned: true, follow: 'hidden' });
    expect((await send('DELETE', '/api/sources/1')).status).toBe(204);
    expect(await list()).toEqual([]);
    const again = await add();
    await collect(again.id);
    const repo = (await list()).find(({ name }) => name === 'widget-2');
    expect(repo?.choice).toEqual({ pinned: true, follow: 'hidden', space: 'auto' });
  });

  test('one that is followed from now on is read at once, unless it already was', async () => {
    const { choose, collector, stores, host } = await start();
    await choose(3, { follow: 'full' });
    expect(collector.requested).toEqual(['1']);
    stores.forge.replaceItems(`${host}/3`, [], NOW);
    await choose(3, { follow: 'full' });
    await choose(1, { pinned: true });
    expect(collector.requested).toEqual(['1']);
  });

  // Some proxies decode %2F on the way.
  test('the slash of an identifier may come as it is', async () => {
    const { send, host } = await start();
    const { status } = await send('PATCH', `/api/repos/${host}/1`, { pinned: true });
    expect(status).toBe(200);
  });

  test('an unknown one is not found, and no choice is kept for it', async () => {
    const { choose, db } = await start();
    expect(await choose(9, { pinned: true })).toEqual({
      status: 404,
      body: { error: 'not_found' },
    });
    expect(db.prepare('SELECT * FROM repo_choices').all()).toEqual([]);
  });

  test.each<unknown>([{ follow: 'elsewhere' }, { pinned: 1 }, { name: 'x' }, [], '{'])(
    '%j is refused',
    async (choice) => {
      const { choose } = await start();
      expect(await choose(1, choice)).toEqual({ status: 400, body: { error: 'invalid_input' } });
    }
  );
});

test.each(['1', 'empty', 'late'])('DEMO=%s has those of its views, and more', async (demo) => {
  const { send } = await startApi({ demo, signedIn: false });
  const { body: found } = await send<RepoSetting[]>('GET', '/api/repos');
  const { body: overview } = await send<Overview>('GET', '/api/overview');
  const byId = new Map(found.map((one) => [one.id, one]));
  for (const { id, owner, name, pinned, readable } of overview.repos) {
    expect(byId.get(id)).toMatchObject({ owner, name, readable, choice: { pinned } });
    expect(byId.get(id)?.follow).not.toBeNull();
  }
  // One of each kind that the page of the settings has to show.
  const away = found.filter(({ follow }) => follow === null);
  expect(away.some(({ archived }) => archived)).toBe(true);
  expect(away.some(({ fork }) => fork)).toBe(true);
  expect(away.some(({ choice }) => choice.follow === 'hidden')).toBe(true);
  expect(new Set(found.map(({ follow }) => follow))).toEqual(
    new Set(['full', 'mine', 'elsewhere', null])
  );
});

test('a demonstration lets a repository be hidden and shown again, and nothing else', async () => {
  const { send } = await startApi({ demo: '1', signedIn: false });
  const todo = async () => (await send<Inbox>('GET', '/api/inbox')).body.todo;
  const before = await todo();
  const { repoId } = before[0]!;
  const at = `/api/repos/${encodeURIComponent(repoId)}`;

  expect(await send<RepoSetting>('PATCH', at, { follow: 'hidden' })).toMatchObject({
    status: 200,
    body: { follow: null, choice: { follow: 'hidden' } },
  });
  expect((await todo()).map((row) => row.repoId)).not.toContain(repoId);
  // Nobody would ever read it again: it must not wait for that.
  expect(await send('PATCH', at, { follow: 'auto' })).toMatchObject({ body: { read: true } });
  expect(await todo()).toEqual(before);

  // What it would not show is refused, rather than saved to no effect.
  const refused = [
    { follow: 'full' },
    { follow: 'mine' },
    { pinned: true },
    { follow: 'hidden', pinned: true },
    {},
  ];
  for (const change of refused) {
    expect(await send('PATCH', at, change)).toEqual({ status: 403, body: { error: 'demo' } });
  }
  expect((await send('PATCH', '/api/repos/nope', { follow: 'hidden' })).status).toBe(404);
});

// Last: it reads what all the tests above made the server say.
test('no token was ever said', () => {
  expect(produced.length).toBeGreaterThan(20);
  expect(produced.join('\n')).not.toContain(TOKEN);
});
