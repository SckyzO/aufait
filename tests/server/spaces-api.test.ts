import { describe, expect, test } from 'vitest';
import type { Overview } from '../../src/shared/api.ts';
import type { StoredItem } from '../../src/server/db/forge-data.ts';
import { NOW } from '../fake-forge/world.ts';
import type { RepoSetting } from '../../src/shared/sources.ts';
import type { SpaceSetting } from '../../src/shared/spaces.ts';
import { startApi } from './api-harness.ts';

/** Two repositories of acme, followed in full, and one of ann, which no source owns. */
async function start() {
  const api = await startApi();
  await api.add();
  await api.collect('1');
  const list = async () => (await api.send<SpaceSetting[]>('GET', '/api/spaces')).body;
  const names = async () => (await list()).map(({ name }) => name);
  const create = async (name: string) =>
    (await api.send<SpaceSetting>('POST', '/api/spaces', { name })).body.id;
  const assign = (login: string, spaceId: string | null, host = api.host) =>
    api.send('PUT', '/api/spaces/owner', { host, login, spaceId });
  const choose = (n: number, space: unknown) =>
    api.send<RepoSetting>('PATCH', `/api/repos/${encodeURIComponent(`${api.host}/${n}`)}`, {
      space,
    });
  const overview = async (query = '') =>
    (await api.send<Overview>('GET', `/api/overview${query}`)).body;
  /** Where each repository of the map is. */
  const placed = async () => (await overview()).repos.map((repo) => [repo.name, repo.spaceId]);
  return { ...api, list, names, create, assign, choose, overview, placed };
}

const INVALID = { status: 400, body: { error: 'invalid_input' } };
const NOT_FOUND = { status: 404, body: { error: 'not_found' } };
const DONE = { status: 204, body: null };

describe('the spaces', () => {
  test('nothing is said or written without a session', async () => {
    const { send } = await startApi({ signedIn: false });
    for (const [method, path] of [
      ['GET', '/api/spaces'],
      ['POST', '/api/spaces'],
      ['DELETE', '/api/spaces/1'],
    ] as const) {
      const body = method === 'GET' ? undefined : {};
      expect((await send(method, path, body)).status).toBe(401);
    }
  });

  test('are named, without the spaces around, and listed in the order they came', async () => {
    const { send, list, overview } = await start();
    expect(await list()).toEqual([]);
    const home = await send('POST', '/api/spaces', { name: '  Home ' });
    expect(home).toEqual({
      status: 201,
      body: { id: '1', name: 'Home', repos: 0, owners: [] },
    });
    await send('POST', '/api/spaces', { name: 'Office' });
    expect((await list()).map(({ id, name }) => [id, name])).toEqual([
      ['1', 'Home'],
      ['2', 'Office'],
    ]);
    expect((await overview()).spaces).toEqual([
      { id: '1', name: 'Home' },
      { id: '2', name: 'Office' },
    ]);
  });

  test.each<unknown>([
    { name: '' },
    { name: '   ' },
    { name: 'x'.repeat(31) },
    { name: 'pro' },
    { name: ' PRO ' },
    { name: 'ÉCOLE' },
    { name: 'E\u0301COLE' },
    { name: 'Home', rank: 1 },
    {},
    '{',
  ])('the name %j is refused', async (body) => {
    const { send, create, names } = await start();
    await create('Pro');
    await create('école');
    expect(await send('POST', '/api/spaces', body)).toEqual(INVALID);
    expect(await names()).toEqual(['Pro', 'école']);
  });

  test('there are eight at most', async () => {
    const { send, create, names } = await start();
    await create('x'.repeat(30));
    for (let i = 2; i <= 8; i += 1) await create(`Space ${i}`);
    expect(await send('POST', '/api/spaces', { name: 'One more' })).toEqual(INVALID);
    expect(await names()).toHaveLength(8);
  });

  test('one is renamed, but not to the name of another', async () => {
    const { send, create, names } = await start();
    const pro = await create('Pro');
    await create('École');
    expect(await send('PATCH', `/api/spaces/${pro}`, { name: ' PRO ' })).toEqual({
      status: 200,
      body: { id: pro, name: 'PRO', repos: 0, owners: [] },
    });
    for (const name of ['école', 'e\u0301cole', '', 'x'.repeat(31)]) {
      expect(await send('PATCH', `/api/spaces/${pro}`, { name })).toEqual(INVALID);
    }
    expect(await names()).toEqual(['PRO', 'École']);
    expect(await send('PATCH', '/api/spaces/9', { name: 'Other' })).toEqual(NOT_FOUND);
    expect(await send('PATCH', '/api/spaces/nope', { name: 'Other' })).toEqual(NOT_FOUND);
  });

  test('are put in order, all of them at once', async () => {
    const { send, create, names, overview } = await start();
    const [a, b, c] = [await create('a'), await create('b'), await create('c')];
    const order = (ids: unknown) => send('PUT', '/api/spaces/order', { ids });
    for (const ids of [[b, a], [a, b, c, c], [a, a, b], [a, b, '9'], [a, b, c, '9'], 'abc', []]) {
      expect(await order(ids)).toEqual(INVALID);
      expect(await names()).toEqual(['a', 'b', 'c']);
    }
    expect(await order([c, a, b])).toEqual(DONE);
    expect(await names()).toEqual(['c', 'a', 'b']);
    expect((await overview()).spaces.map(({ name }) => name)).toEqual(['c', 'a', 'b']);
    // A new one goes last.
    await create('d');
    expect(await names()).toEqual(['c', 'a', 'b', 'd']);
  });

  test('take the repositories of an owner, and count those the filter shows', async () => {
    const { create, assign, list, placed, overview, host } = await start();
    const office = await create('Office');
    expect(await assign('ACME', office)).toEqual(DONE);
    expect(await placed()).toEqual([
      ['widget-1', office],
      ['widget-2', office],
    ]);
    const [space] = await list();
    expect(space).toMatchObject({ repos: 2, owners: [{ host, login: 'ACME' }] });
    expect((await overview(`?space=${office}`)).repos).toHaveLength(space!.repos);

    // One assignment for each owner, however it is written.
    const home = await create('Home');
    expect(await assign('acme', home)).toEqual(DONE);
    expect((await list()).map(({ repos, owners }) => [repos, owners])).toEqual([
      [0, []],
      [2, [{ host, login: 'acme' }]],
    ]);
    expect(await assign('Acme', null)).toEqual(DONE);
    expect((await list()).flatMap(({ owners }) => owners)).toEqual([]);
    expect(await placed()).toEqual([
      ['widget-1', null],
      ['widget-2', null],
    ]);
  });

  test('a space counts a mine repository only while it is on the map', async () => {
    const { create, assign, list, overview, host, stores } = await start();
    const space = await create('Office');
    await assign('Acme', space);
    const repoId = `${host}/1`;
    stores.forge.choose(repoId, { follow: 'mine' });
    const check = async (count: number) => {
      expect((await overview(`?space=${space}`)).repos).toHaveLength(count);
      expect((await list())[0]?.repos).toBe(count);
    };
    await check(1);
    const item: StoredItem = {
      id: `${repoId}#1`,
      repoId,
      ref: 'r1',
      number: 1,
      type: 'issue',
      title: 'Report',
      author: { login: 'ann', bot: false },
      state: 'open',
      draft: false,
      createdAt: NOW,
      updatedAt: NOW,
      closedAt: null,
      assignedAt: null,
      reviewRequest: null,
      mentionedAt: null,
      mine: true,
      acts: [],
      pr: null,
    };
    stores.forge.saveItems([item]);
    await check(2);
    stores.marks.hide([item.id], NOW);
    await check(1);
    stores.marks.show([item.id]);
    stores.settings.patch({ rules: { botNames: ['ANN'] } });
    await check(1);
    stores.settings.patch({ rules: { botNames: [] } });
    stores.forge.saveItems([{ ...item, state: 'closed', closedAt: NOW }]);
    await check(1);
  });

  test('keep an owner that no source has, and one whose source is removed', async () => {
    const { create, assign, choose, list, send, add, collect, placed, host } = await start();
    const office = await create('Office');
    const home = await create('Home');
    expect(await assign('nobody', office, 'other.example:8443')).toEqual(DONE);
    await assign('acme', office);
    await choose(2, home);
    const before = await list();
    await send('DELETE', '/api/sources/1');
    expect((await list())[0]).toMatchObject({
      repos: 0,
      owners: expect.arrayContaining([
        { host, login: 'acme' },
        { host: 'other.example:8443', login: 'nobody' },
      ]),
    });
    await collect((await add({ owners: [{ login: 'Acme', mode: 'all' }] })).id);
    expect(await list()).toEqual(before);
    expect(await placed()).toEqual([
      ['widget-1', office],
      ['widget-2', home],
    ]);
  });

  // Addresses give hosts in lower case: otherwise the assignment would never apply.
  test('write the host of an owner as addresses do', async () => {
    const { create, assign, list } = await start();
    const office = await create('Office');
    expect(await assign('acme', office, 'Other.Example')).toEqual(DONE);
    expect((await list())[0]?.owners).toEqual([{ host: 'other.example', login: 'acme' }]);
  });

  test.each<unknown>([
    { host: 'forge.example', login: 'acme', spaceId: '9' },
    { host: 'forge.example', login: 'acme' },
    { host: 'forge.example', login: 'two words', spaceId: '1' },
    { host: 'forge.example', login: '-acme', spaceId: '1' },
    { host: '', login: 'acme', spaceId: '1' },
    { host: 'https://forge.example', login: 'acme', spaceId: '1' },
    { login: 'acme', spaceId: '1' },
  ])('the assignment %j is refused', async (body) => {
    const { send, create, list } = await start();
    await create('Office');
    expect(await send('PUT', '/api/spaces/owner', body)).toEqual(INVALID);
    expect((await list())[0]?.owners).toEqual([]);
  });

  test('a repository may have a space of its own, or none', async () => {
    const { create, assign, choose, placed, list } = await start();
    const office = await create('Office');
    const home = await create('Home');
    await assign('acme', office);
    expect((await choose(1, home)).body.choice).toEqual({
      follow: 'auto',
      pinned: false,
      space: home,
    });
    await choose(2, 'none');
    expect(await placed()).toEqual([
      ['widget-1', home],
      ['widget-2', null],
    ]);
    expect((await list()).map(({ repos }) => repos)).toEqual([0, 1]);
    await choose(1, 'auto');
    expect((await placed())[0]).toEqual(['widget-1', office]);
  });

  test.each<unknown>(['9', '01', '', 'Office', 1, null])(
    'a repository cannot go to the space %j',
    async (space) => {
      const { create, choose, db } = await start();
      await create('Office');
      expect(await choose(1, space)).toEqual(INVALID);
      expect(db.prepare('SELECT * FROM repo_choices').all()).toEqual([]);
    }
  );

  test('one that is removed leaves its repositories to their owner, and its filter', async () => {
    const { send, create, assign, choose, list, placed } = await start();
    const office = await create('Office');
    const home = await create('Home');
    await assign('acme', office);
    await assign('ann', home);
    await choose(1, home);
    expect(await send('DELETE', `/api/spaces/${home}`)).toEqual(DONE);
    expect(await placed()).toEqual([
      ['widget-1', office],
      ['widget-2', office],
    ]);
    const { body: repos } = await send<RepoSetting[]>('GET', '/api/repos');
    expect(repos.map(({ choice }) => choice.space)).toEqual(['auto', 'auto', 'auto']);
    expect((await list()).map(({ name }) => name)).toEqual(['Office']);
    for (const path of ['overview', 'inbox', 'subset/todo']) {
      expect(await send('GET', `/api/${path}?space=${home}`)).toEqual(INVALID);
    }
    expect(await send('DELETE', `/api/spaces/${home}`)).toEqual(NOT_FOUND);
    // Its number is not given again: an old bookmark must not filter on another space.
    expect(await create('Later')).not.toBe(home);
  });
});

describe('the demonstration', () => {
  const demo = () => startApi({ demo: '1', signedIn: false });

  test('has its spaces, with their owners and repositories', async () => {
    const { send } = await demo();
    const { body: spaces } = await send<SpaceSetting[]>('GET', '/api/spaces');
    expect(spaces.map(({ id, name }) => [id, name])).toEqual([
      ['personal', 'Personal'],
      ['work', 'Work'],
    ]);
    const { body: overview } = await send<Overview>('GET', '/api/overview?space=work');
    expect(spaces[1]?.repos).toBe(overview.repos.length);
    expect(spaces[1]?.owners.length).toBeGreaterThan(0);
    expect(spaces[0]?.owners.length).toBeGreaterThan(0);
    // An owner is in one space only.
    const owners = spaces.flatMap((space) => space.owners.map((one) => `${one.host}/${one.login}`));
    expect(new Set(owners).size).toBe(owners.length);
  });

  test.each<[string, string, unknown]>([
    ['POST', '/api/spaces', { name: 'Mine' }],
    ['PATCH', '/api/spaces/work', { name: 'Mine' }],
    ['PUT', '/api/spaces/order', { ids: ['work', 'personal'] }],
    ['PUT', '/api/spaces/owner', { host: 'github.com', login: 'acme', spaceId: null }],
    ['DELETE', '/api/spaces/work', {}],
  ])('refuses to %s %s', async (method, path, body) => {
    const { send } = await demo();
    expect(await send(method, path, body)).toEqual({ status: 403, body: { error: 'demo' } });
  });

  test.each([{ space: 'none' }, { follow: 'hidden', space: 'auto' }])(
    'refuses the choice %j',
    async (choice) => {
      const { send } = await demo();
      const { body: repos } = await send<RepoSetting[]>('GET', '/api/repos');
      const path = `/api/repos/${encodeURIComponent(repos[0]!.id)}`;
      expect(await send('PATCH', path, choice)).toEqual({ status: 403, body: { error: 'demo' } });
    }
  );
});
