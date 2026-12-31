import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { createBudgets } from '../../src/server/collect/budget.ts';
import { createCollector } from '../../src/server/collect/scheduler.ts';
import type { StoredItem } from '../../src/server/db/forge-data.ts';
import type { ForgeRepo } from '../../src/server/forges/connector.ts';
import { connectors } from '../../src/server/forges/registry.ts';
import { createLogger } from '../../src/server/log.ts';
import type { InboxResponse, Overview } from '../../src/shared/api.ts';
import { type ExportFile, exportText, MAX_IMPORT_BYTES } from '../../src/shared/export.ts';
import { OVERVIEW_BLOCKS } from '../../src/shared/settings.ts';
import type { RepoSetting } from '../../src/shared/sources.ts';
import type { SpaceSetting } from '../../src/shared/spaces.ts';
import { comment, item, NOW, repo, TOKEN, user } from '../fake-forge/world.ts';
import { type Api, EXPIRES, NEXT, startApi } from './api-harness.ts';

const HEARTBEAT = 'https://beat.example.com/ping/not-for-the-file';
const HASH = 'scrypt$not-for-the-file';

async function send(api: Api, method: string, path: string, body?: unknown, headers = {}) {
  return api.send<Record<string, unknown>>(method, path, body, headers);
}
const exported = async (api: Api): Promise<ExportFile> =>
  (await api.send<ExportFile>('GET', '/api/data/export')).body;
/** The bytes of the file, not what they mean. */
const text = async (api: Api): Promise<string> => {
  const res = await api.app.request('/api/data/export', {
    headers: { Cookie: 'aufait_session=abc' },
  });
  return res.text();
};
const importing = (api: Api, file: unknown) => send(api, 'POST', '/api/data/import', file);

/** All that the database holds, to tell that not one value of it moved. */
function dump(api: Api): unknown {
  const tables = api.db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
    .all() as { name: string }[];
  return tables.map(({ name }) => [name, api.db.prepare(`SELECT * FROM "${name}"`).all()]);
}

/** One source read once, two spaces, some choices and some settings. */
async function start() {
  const api = await startApi();
  await api.add();
  await api.collect('1');
  const create = async (name: string) =>
    (await api.send<SpaceSetting>('POST', '/api/spaces', { name })).body.id;
  const work = await create('Work');
  const home = await create('Home');
  api.stores.spaces.setOwner({ host: api.host, login: 'acme' }, work);
  api.stores.spaces.setOwner({ host: 'other.example', login: 'Nobody' }, home);
  api.stores.forge.choose(`${api.host}/1`, { follow: 'hidden' });
  api.stores.forge.choose(`${api.host}/2`, { pinned: true, space: home });
  api.stores.forge.choose('gone.example/9', { follow: 'full', space: 'none' });
  // Back to all the defaults: there is nothing to say of it.
  api.stores.forge.choose(`${api.host}/3`, { pinned: true });
  api.stores.forge.choose(`${api.host}/3`, { pinned: false });
  api.stores.settings.patch({
    general: { weeks: 26 },
    overview: { hidden: ['map', 'flow'] },
    rules: { nudgeDays: 30, botNames: ['robot', 'Helper'] },
    repos: { forks: true },
    alerts: { lateMinutes: 45, heartbeatUrl: HEARTBEAT },
  });
  return { ...api, work, home };
}

/** A file that changes nothing that is expected to stay, to damage one part at a time. */
const file = (fields: object = {}) => ({
  app: 'aufait',
  version: 1,
  settings: {},
  spaces: [],
  repos: [],
  ...fields,
});
const space = (name: string, ...logins: string[]) => ({
  name,
  owners: logins.map((login) => ({ host: 'forge.example', login })),
});
const choice = (id: string, fields: object = {}) => ({
  ...{ id, follow: 'auto', pinned: false, space: 'auto' },
  ...fields,
});

describe('the export', () => {
  test('gives the settings, the spaces and my choices, as a file to keep', async () => {
    const api = await start();
    const res = await api.app.request('/api/data/export', {
      headers: { Cookie: 'aufait_session=abc' },
    });
    expect(res.status).toBe(200);
    const day = new Date(NOW).toISOString().slice(0, 10);
    expect(res.headers.get('Content-Disposition')).toBe(
      `attachment; filename="aufait-${day}.json"`
    );
    expect(res.headers.get('Content-Type')).toContain('application/json');
    const body = (await res.json()) as ExportFile;
    const { heartbeatUrl, ...alerts } = api.stores.settings.get().alerts;
    expect(heartbeatUrl).toBe(HEARTBEAT);
    expect(body).toEqual({
      app: 'aufait',
      version: 1,
      settings: { ...api.stores.settings.get(), alerts },
      spaces: [
        { name: 'Work', owners: [{ host: api.host, login: 'acme' }] },
        { name: 'Home', owners: [{ host: 'other.example', login: 'Nobody' }] },
      ],
      repos: [
        choice(`${api.host}/1`, { follow: 'hidden' }),
        choice(`${api.host}/2`, { pinned: true, space: { name: 'Home' } }),
        choice('gone.example/9', { follow: 'full', space: 'none' }),
      ].sort((a, b) => (a.id < b.id ? -1 : 1)),
    });
  });

  test('holds no token, no password and no heartbeat address', async () => {
    const api = await start();
    const before = await text(api);
    api.stores.auth.setHash(HASH);
    api.stores.sources.setNextToken('1', api.vault.seal(NEXT, 'context'));
    const body = await text(api);
    expect(body).toBe(before);
    expect(JSON.parse(body)).toMatchObject({ app: 'aufait' });
    const { token, nextToken } = api.stored('1');
    const sealed = [token, nextToken!].flatMap((bytes) => [
      Buffer.from(bytes).toString('base64'),
      Buffer.from(bytes).toString('hex'),
      Array.from(bytes).slice(0, 8).join(','),
    ]);
    const compact = JSON.stringify(JSON.parse(body));
    for (const bytes of [token, nextToken!]) {
      expect(compact).not.toContain(JSON.stringify(bytes));
    }
    for (const secret of [TOKEN, NEXT, HASH, HEARTBEAT, 'heartbeat', ...sealed]) {
      expect(compact).not.toContain(secret);
    }
  });
});

describe('the import', () => {
  test('refuses invalid UTF-8 instead of changing the name of a space', async () => {
    const api = await start();
    const before = dump(api);
    const body = Buffer.from(JSON.stringify(file({ spaces: [space('École')] })), 'latin1');
    const res = await api.app.request('/api/data/import', {
      method: 'POST',
      headers: { Cookie: 'aufait_session=abc', 'Content-Type': 'application/json' },
      body,
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_input' });
    expect(dump(api)).toEqual(before);
  });

  test('reads its own export when indentation alone would put it over the limit', async () => {
    const old = await startApi();
    const repos = Array.from({ length: 10000 }, (_, n) =>
      choice(`github.com/${100000000 + n}`, { follow: 'hidden' })
    );
    expect((await importing(old, file({ repos }))).status).toBe(200);
    const api = await startApi();
    expect(await importing(api, await text(old))).toEqual({
      status: 200,
      body: { ignored: 0, waiting: repos.length },
    });
    expect((await exported(api)).repos).toEqual(repos);
  });

  test.each([false, true])('reads edited UTF-8 at the bounds (upper: %s)', async (upper) => {
    const old = await start();
    const settings = {
      general: upper
        ? { language: 'en', weeks: 26, home: 'bots' }
        : { language: 'auto', weeks: 4, home: 'overview' },
      appearance: {
        theme: upper ? 'deep-blue' : 'system',
        accent: upper ? 'green' : 'blue',
        density: upper ? 'comfortable' : 'compact',
        textSize: upper ? 'xl' : 'sm',
        motion: upper ? 'reduced' : 'full',
        sidebar: upper ? 'collapsed' : 'open',
      },
      overview: { boxes: upper ? 'rings' : 'charts', hidden: upper ? OVERVIEW_BLOCKS : [] },
      rules: {
        nudgeDays: upper ? 365 : 1,
        replyDays: upper ? 90 : 1,
        watchDays: upper ? 730 : 7,
        asleepDays: upper ? 730 : 7,
        teamReviews: upper,
        botNames: upper ? Array.from({ length: 50 }, (_, n) => String(n).padEnd(100, 'x')) : [],
      },
      repos: { forks: upper, archived: upper, newRepos: upper },
      alerts: { lateMinutes: upper ? 10080 : 15 },
    };
    expect((await send(old, 'PATCH', '/api/settings', settings)).status).toBe(200);
    const saved = await exported(old);
    expect(saved.settings).toEqual(settings);
    const api = await startApi();
    const edited = '\uFEFF' + JSON.stringify(saved, null, '\t').replaceAll('\n', '\r\n');
    expect(await importing(api, edited)).toEqual({ status: 200, body: { waiting: 3, ignored: 0 } });
    expect(await exported(api)).toEqual(saved);
  });

  test('of an export, after all has changed, gives the same file again', async () => {
    const api = await start();
    const before = await text(api);
    api.stores.settings.patch({
      general: { weeks: 4, home: 'bots' },
      appearance: { theme: 'dark' },
      overview: { hidden: ['tickets'] },
      rules: { nudgeDays: 2, botNames: [] },
      repos: { forks: false, archived: true },
    });
    api.stores.spaces.remove(api.work);
    api.stores.spaces.rename(api.home, 'Elsewhere');
    api.stores.spaces.add('New');
    api.stores.forge.choose(`${api.host}/1`, { follow: 'auto' });
    api.stores.forge.choose(`${api.host}/3`, { follow: 'mine' });

    expect(await importing(api, before)).toEqual({ status: 200, body: { ignored: 0, waiting: 1 } });
    expect(await text(api)).toBe(before);
  });

  test('keeps the sources, the password, the reports and the heartbeat address', async () => {
    const api = await filled();
    expect(api.stores.marks.all().some((mark) => mark.snooze)).toBe(true);
    expect(api.stores.marks.all().some((mark) => mark.hiddenAt !== null)).toBe(true);
    const kept = () => [
      api.stores.sources.all(),
      api.stores.auth.hash(),
      api.stores.marks.all(),
      api.stores.cycles.of('1'),
      api.stores.cycles.of('2'),
      api.stores.forge.items(),
    ];
    const before = kept();
    expect(await importing(api, file())).toMatchObject({ status: 200 });
    expect(kept()).toEqual(before);
    expect(api.stores.settings.get().alerts.heartbeatUrl).toBe(HEARTBEAT);
    // What the file does not say goes back to its default.
    expect(api.stores.settings.get().general.weeks).toBe(12);
    expect(api.stores.settings.get().alerts.lateMinutes).toBe(120);
    expect(api.stores.spaces.all()).toEqual([]);
    expect((await exported(api)).repos).toEqual([]);
  });

  test('counts the settings it does not take, and takes the others', async () => {
    const api = await start();
    const answer = await importing(
      api,
      file({
        settings: {
          general: { weeks: 4, home: 'nowhere', colour: 'blue' },
          rules: { nudgeDays: 0, botNames: [' bot '] },
          alerts: { heartbeatUrl: 'https://other.example.com/ping' },
          later: { a: 1, b: 2 },
          constructor: { name: 'x' },
          ['__proto__']: { colour: 'red' },
          appearance: { ['__proto__']: true },
        },
      })
    );
    // home, both colours, nudgeDays, heartbeatUrl, a, b, name and __proto__.
    expect(answer).toEqual({ status: 200, body: { ignored: 9, waiting: 0 } });
    const { general, rules, alerts } = api.stores.settings.get();
    expect(general).toEqual({ language: 'auto', weeks: 4, home: 'overview' });
    expect(rules).toMatchObject({ nudgeDays: 14, botNames: ['bot'] });
    expect(alerts.heartbeatUrl).toBe(HEARTBEAT);
  });

  test('into a new instance, before its source, loses nothing', async () => {
    const old = await start();
    const saved = await text(old);
    const api = await startApi();
    expect(await importing(api, saved)).toEqual({ status: 200, body: { ignored: 0, waiting: 3 } });
    expect(await text(api)).toBe(saved);

    // The same forge, so that its repositories have the same identifiers.
    old.world.repos[1]!.name = 'renamed-widget';
    await api.add({ baseUrl: old.forge.url });
    await api.collect('1');
    const { body: repos } = await api.send<RepoSetting[]>('GET', '/api/repos');
    const found = new Map(repos.map((repo) => [repo.id, repo]));
    expect(found.get(`${old.host}/1`)).toMatchObject({
      follow: null,
      choice: { follow: 'hidden' },
    });
    expect(found.get(`${old.host}/2`)?.choice.pinned).toBe(true);
    const { body: spaces } = await api.send<SpaceSetting[]>('GET', '/api/spaces');
    const home = spaces.find(({ name }) => name === 'Home')!.id;
    const { body: overview } = await api.send<Overview>('GET', '/api/overview');
    expect(overview.repos.map(({ name, spaceId }) => [name, spaceId])).toEqual([
      ['renamed-widget', home],
    ]);
  });

  test('tells a space called « none » or « auto » from the words of the choice', async () => {
    const api = await start();
    api.stores.spaces.rename(api.work, 'none');
    api.stores.spaces.rename(api.home, 'auto');
    api.stores.forge.choose(`${api.host}/1`, { follow: 'auto', space: api.work });
    api.stores.forge.choose(`${api.host}/2`, { space: api.home });
    api.stores.forge.choose(`${api.host}/3`, { space: 'none' });
    const before = await text(api);
    api.stores.spaces.remove(api.work);
    api.stores.spaces.remove(api.home);
    api.stores.forge.choose(`${api.host}/3`, { space: 'auto' });

    expect(await importing(api, before)).toMatchObject({ status: 200 });
    expect(await text(api)).toBe(before);
    const ids = new Map(api.stores.spaces.all().map(({ id, name }) => [name, id]));
    const placed = new Map(api.stores.forge.repos().map((repo) => [repo.id, repo.choice.space]));
    expect([1, 2, 3].map((n) => placed.get(`${api.host}/${n}`))).toEqual([
      ids.get('none'),
      ids.get('auto'),
      'none',
    ]);
  });

  test('asks for a collection of each source', async () => {
    const api = await start();
    await api.add({ name: 'Home', owners: [{ login: 'ann', mode: 'all' }] });
    await importing(api, file());
    expect(api.collector.requested).toEqual(['1', '2']);
  });

  test('two imports and a stale tab never mix spaces or reuse an old id', async () => {
    const api = await start();
    const id = `${api.host}/1`;
    const saved = (name: string, weeks: number) =>
      file({
        settings: { general: { weeks } },
        spaces: [space(name)],
        repos: [choice(id, { follow: 'full', space: { name } })],
      });
    const first = saved('A', 4);
    const second = saved('B', 26);
    const version = api.stores.forge.version();
    expect(api.snapshot().repos.some((r) => r.id === id)).toBe(false);
    const answers = await Promise.all([importing(api, first), importing(api, second)]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    expect(api.stores.forge.version()).toBeGreaterThan(version);
    const snapshot = api.snapshot();
    const spaceId = snapshot.spaces[0]!.id;
    expect(snapshot.repos.find((r) => r.id === id)?.spaceId).toBe(spaceId);
    const edit = await send(api, 'PATCH', `/api/spaces/${api.home}`, { name: 'Old' });
    expect(edit.status).toBe(404);
    expect((await send(api, 'GET', `/api/overview?space=${api.home}`)).status).toBe(400);
    expect((await send(api, 'GET', `/api/overview?space=${spaceId}`)).status).toBe(200);
    expect(await exported(api)).toMatchObject(snapshot.spaces[0]!.name === 'A' ? first : second);
  });

  test('a failed read of the sources cannot report failure after committing', async () => {
    const api = await start();
    const before = dump(api);
    const snapshot = api.snapshot();
    vi.spyOn(api.stores.sources, 'all').mockImplementationOnce(() => {
      throw new Error('disk I/O error');
    });
    expect(await importing(api, file())).toEqual({ status: 500, body: { error: 'internal' } });
    expect(dump(api)).toEqual(before);
    expect(api.snapshot()).toEqual(snapshot);
    expect(api.collector.requested).toEqual([]);
  });

  test.each<[string, unknown]>([
    ['not JSON', '{"app":"aufait",'],
    ['not an object', '[1]'],
    ['null', 'null'],
    ['not of aufait', file({ app: 'other' })],
    ['without its name', { version: 1, settings: {}, spaces: [], repos: [] }],
    ['without a version', { app: 'aufait', settings: {}, spaces: [], repos: [] }],
    ['without settings', { app: 'aufait', version: 1, spaces: [], repos: [] }],
    ['with something more', file({ tokens: [] })],
    ['with settings that are a list', file({ settings: [] })],
    ['with a section that is a number', file({ settings: { general: 1 } })],
    ['with a malformed section', file({ settings: { ['__proto__']: null } })],
    ['with a truncated character in a name', file({ spaces: [space('A\ud800')] })],
    [
      'with ids that become identical in SQLite',
      file({ repos: [choice('a/\ud800'), choice('a/\ud801')] }),
    ],
    [
      'with a truncated character in a host',
      file({ spaces: [{ name: 'A', owners: [{ host: 'a\ud800', login: 'a' }] }] }),
    ],
    [
      'with a host too long once lowercased',
      file({ spaces: [{ name: 'A', owners: [{ host: 'İ'.repeat(131), login: 'a' }] }] }),
    ],
    ['with a space without owners', file({ spaces: [{ name: 'A' }] })],
    ['with a space without a name', file({ spaces: [space('  ')] })],
    ['with a name that is too long', file({ spaces: [space('x'.repeat(31))] })],
    [
      'with a login that is not one',
      file({ spaces: [{ name: 'A', owners: [{ host: 'forge.example', login: '-x' }] }] }),
    ],
    ['with nine spaces', file({ spaces: Array.from({ length: 9 }, (_, n) => space(`S${n}`)) })],
    ['with two spaces of one name', file({ spaces: [space('École'), space(' e\u0301COLE ')] })],
    ['with an owner in two spaces', file({ spaces: [space('A', 'acme'), space('B', 'ACME')] })],
    ['with an owner twice in a space', file({ spaces: [space('A', 'acme', 'acme')] })],
    [
      'with a choice of an unknown space',
      file({ repos: [choice('a/1', { space: { name: 'Gone' } })] }),
    ],
    ['with a space given as a text', file({ repos: [choice('a/1', { space: 'Gone' })] })],
    ['with a follow that is not one', file({ repos: [choice('a/1', { follow: 'all' })] })],
    ['with a choice that lacks a part', file({ repos: [{ id: 'a/1', follow: 'auto' }] })],
    ['with a repository twice', file({ repos: [choice('a/1'), choice('a/1')] })],
  ])('refuses a file %s, and writes nothing', async (_, body) => {
    const api = await start();
    const before = dump(api);
    const snapshot = api.snapshot();
    const version = api.stores.forge.version();
    expect(await importing(api, body)).toEqual({
      status: 400,
      body: { error: 'invalid_input' },
    });
    expect(dump(api)).toEqual(before);
    expect(api.snapshot()).toEqual(snapshot);
    expect(api.stores.forge.version()).toBe(version);
    expect(api.collector.requested).toEqual([]);
  });

  test.each([0, 2, '1'])('says that a file of version %j is of another one', async (version) => {
    const api = await start();
    const before = dump(api);
    // Whatever it holds: its form is not ours to judge.
    expect(await importing(api, { app: 'aufait', version, anything: true })).toEqual({
      status: 400,
      body: { error: 'other_version' },
    });
    expect(dump(api)).toEqual(before);
  });

  test.each([
    ['settings', 'BEFORE INSERT ON settings'],
    ['spaces', 'BEFORE INSERT ON spaces'],
    ['owners', 'BEFORE INSERT ON space_owners'],
    ['choices', 'BEFORE INSERT ON repo_choices'],
  ])('writes nothing when writing the %s fails', async (_, when) => {
    const api = await start();
    const saved = file({
      settings: { general: { weeks: 4 } },
      spaces: [space('A', 'acme')],
      repos: [choice('a/1', { pinned: true })],
    });
    const before = dump(api);
    const snapshot = api.snapshot();
    const version = api.stores.forge.version();
    api.db.exec(`CREATE TRIGGER full ${when} BEGIN SELECT RAISE(ABORT, 'full'); END`);
    expect(await importing(api, saved)).toEqual({ status: 500, body: { error: 'internal' } });
    api.db.exec('DROP TRIGGER full');
    expect(dump(api)).toEqual(before);
    expect(api.snapshot()).toEqual(snapshot);
    expect(api.stores.forge.version()).toBe(version);
    expect(api.collector.requested).toEqual([]);
  });

  /** A file of exactly this many bytes. */
  const sized = (bytes: number) => JSON.stringify(file()).padEnd(bytes, ' ');
  const SMALL = 256 * 1024; // what every other address takes

  test('takes a file of 1 MB, and not a byte more', async () => {
    const api = await start();
    expect(MAX_IMPORT_BYTES).toBe(1024 * 1024);
    const before = dump(api);
    expect(await importing(api, sized(MAX_IMPORT_BYTES + 1))).toEqual({
      status: 413,
      body: { error: 'invalid_input' },
    });
    expect(dump(api)).toEqual(before);
    expect(api.collector.requested).toEqual([]);
    expect(await importing(api, sized(MAX_IMPORT_BYTES))).toMatchObject({ status: 200 });
    expect(api.stores.spaces.all()).toEqual([]);
  });

  test('reads no more than elsewhere without a session', async () => {
    const api = await startApi({ signedIn: false });
    expect((await importing(api, sized(SMALL))).status).toBe(401);
    expect((await importing(api, sized(SMALL + 1))).status).toBe(413);
  });

  test('takes no more than elsewhere at another address', async () => {
    const api = await startApi();
    for (const [method, path] of [
      ['PATCH', '/api/settings'],
      ['POST', '/api/data/import/'],
      ['PUT', '/api/data/import'],
    ] as const) {
      expect((await send(api, method, path, sized(SMALL + 1))).status, path).toBe(413);
    }
  });
});

const forgeRepo = (forgeId: string): ForgeRepo => ({
  ...{ forgeId, name: `gadget-${forgeId}`, owner: { login: 'ann', kind: 'user' as const } },
  ...{ archived: false, fork: false, createdAt: NOW, canAdmin: false, canMerge: false },
  branch: null,
});
const storedItem = (repoId: string): StoredItem => ({
  ...{ id: `${repoId}#1`, repoId, ref: `ref of ${repoId}`, number: 1, type: 'issue' },
  ...{ title: 'Report', author: { login: 'bob', bot: false }, state: 'open', draft: false },
  ...{ createdAt: NOW, updatedAt: NOW, closedAt: null, assignedAt: null },
  ...{ reviewRequest: null, mentionedAt: null, mine: true, acts: [], pr: null },
});

/** Two sources, with something of all that a collection and I leave in the database. */
async function filled() {
  const api = await start();
  await api.add({ name: 'Home', owners: [{ login: 'ann', mode: 'all' }] });
  api.stores.forge.saveRepos('2', [forgeRepo('22')]);
  const items = [storedItem(`${api.host}/2`), storedItem(`${api.host}/22`)];
  api.stores.forge.saveItems(items);
  api.stores.marks.hide([items[0]!.id], NOW);
  api.stores.marks.snooze(new Map([[items[1]!.id, NOW]]), null);
  for (const id of ['1', '2']) {
    api.stores.cycles.add(id, {
      ...{ startedAt: 1, endedAt: 2, problem: null, repos: 1, items: 1 },
      ...{ graphql: 1, rest: 1, searches: 1 },
    });
    api.stores.sources.saveRun(id, {
      ...{ me: 'ann', rights: 'read_only', expiresAt: EXPIRES },
      ...{ lastTryAt: NOW, lastSuccessAt: NOW, readUntil: NOW },
      ...{ problem: 'rate_limited', resumeAt: NOW + 1 },
    });
  }
  api.stores.visit.set({ reference: NOW, lastRequestAt: NOW });
  api.stores.auth.setHash(HASH);
  api.stores.sessions.add('a session', NOW + 1, NOW);
  return api;
}

const erase = (api: Api) => send(api, 'DELETE', '/api/data');
const DONE = { status: 204, body: null };

describe('erasing what was collected', () => {
  test('erases it, and keeps what I chose and what opens the door', async () => {
    const api = await filled();
    const kept = () => [
      api.stores.settings.get(),
      api.stores.spaces.all(),
      api.stores.forge.choices(),
      api.stores.auth.hash(),
      api.stores.visit.get(),
      api.db.prepare('SELECT * FROM sessions').all(),
    ];
    const before = kept();
    const sources = api.stores.sources.all();
    const shown = async () =>
      (await api.send<Overview>('GET', '/api/overview', undefined, { 'X-Background': '1' })).body
        .repos;
    expect(await shown()).not.toEqual([]);

    expect(await erase(api)).toEqual(DONE);
    expect(api.stores.forge.repos()).toEqual([]);
    expect(api.stores.forge.items()).toEqual([]);
    expect(api.stores.marks.all()).toEqual([]);
    expect(api.stores.cycles.of('1')).toEqual([]);
    expect(api.stores.cycles.of('2')).toEqual([]);
    expect(kept()).toEqual(before);
    // As a source that was never read. What the forge said of a wait still holds.
    const never = { lastTryAt: null, lastSuccessAt: null, readUntil: null };
    expect(api.stores.sources.all()).toEqual(sources.map((source) => ({ ...source, ...never })));
    // Nor is it served from memory.
    expect(await shown()).toEqual([]);
  });

  test('erases each source as soon as it has stopped, before the next one', async () => {
    const api = await filled();
    const seen: unknown[] = [];
    const left = () =>
      ['1', '2'].map((id) => api.stores.forge.repos().filter((r) => r.sourceId === id).length);
    api.collector.stop = async (id?: string) => {
      seen.push(['stop', id, left()]);
      await Promise.resolve();
      // The collection that was running writes until it ends.
      api.stores.forge.saveRepos(id!, [forgeRepo(`late-${id}`)]);
    };
    api.collector.request = (id) => void seen.push(['request', id, left()]);
    await erase(api);
    expect(seen).toEqual([
      ['stop', '1', [3, 1]],
      ['request', '1', [0, 1]],
      ['stop', '2', [0, 1]],
      ['request', '2', [0, 0]],
    ]);
  });

  // Two minutes on: the searches of the first collections are given back to the account, which has
  // 25 a minute, and no source is due yet.
  const LATER = NOW + 120_000;

  /** The collector of the server in place of the one that only notes what is asked. */
  function collecting(api: Api): { later(): void } {
    let clock = NOW;
    const now = () => clock;
    const collector = createCollector({
      stores: api.stores,
      snapshot: api.snapshot,
      vault: api.vault,
      connectors,
      budgets: createBudgets(now),
      now,
      log: createLogger('error', () => {}),
    });
    Object.assign(api.collector, collector);
    // The allowance of the forge is counted by the same clock.
    api.world.now = now;
    onTestFinished(() => collector.stop());
    return { later: () => void (clock = LATER) };
  }

  const DAY = 86_400_000;
  /** A forge with something in each repository, one of them of nobody that I follow. */
  async function forge() {
    const api = await startApi();
    api.world.repos.push(repo(4, { owner: 'zed' }));
    api.world.items.push(
      item(1, 1, 'issue'),
      item(2, 1, 'pr'),
      item(3, 1, 'issue'),
      // Closed days ago: a search only gives it to who asks from before then.
      item(4, 1, 'issue', {
        assignees: ['ann'],
        state: 'CLOSED',
        closedAt: NOW - 5 * DAY,
        updatedAt: NOW - 5 * DAY,
      })
    );
    return { ...api, ...collecting(api) };
  }
  const addBoth = async (api: Api) => {
    await api.add();
    await api.add({ name: 'Home', owners: [{ login: 'ann', mode: 'all' }] });
  };
  /** Once each of these sources has finished one collection, and no more. */
  const finished = (api: Api, ...ids: string[]) =>
    vi.waitFor(
      () => expect(ids.map((id) => api.stores.cycles.of(id).length)).toEqual(ids.map(() => 1)),
      { timeout: 4000 }
    );
  const stored = (api: Api) => ({
    repos: api.stores.forge.repos().map(({ id }) => id),
    items: api.stores.forge.items().map(({ id }) => id),
  });

  test('keeps choices across hosts, a transfer and a disappearance', async () => {
    const old = await start();
    const api = await forge();
    old.world.now = api.world.now;
    const patch = (id: string, name: string) => send(old, 'PATCH', `/api/spaces/${id}`, { name });
    await patch(old.work, '  École  ');
    await patch(old.home, '🏠');
    await send(old, 'PUT', '/api/spaces/order', { ids: [old.home, old.work] });
    await send(old, 'PUT', '/api/spaces/owner', {
      host: api.host,
      login: 'ACME',
      spaceId: old.home,
    });
    const [gone] = old.world.repos.splice(0, 1);
    await old.collect('1');
    const saved = await exported(old);
    expect(saved.spaces.map(({ name }) => name)).toEqual(['🏠', 'École']);
    expect(await importing(api, saved)).toEqual({ status: 200, body: { ignored: 0, waiting: 3 } });
    expect(await exported(api)).toEqual(saved);

    old.world.repos.push(gone!, repo(5));
    Object.assign(old.world.repos[0]!, { name: 'moved', owner: 'ann', ownerType: 'User' });
    old.world.items.push(item(1, 1, 'issue', { assignees: ['ann'] }));
    await api.add({
      baseUrl: old.forge.url,
      owners: [...api.ADD.owners, { login: 'ann', mode: 'all' }],
    });
    await api.add();
    await finished(api, '1', '2');
    expect(await exported(api)).toEqual(saved);
    const { spaces, repos } = api.snapshot();
    const placed = new Map(repos.map((r) => [r.id, r]));
    expect(placed.get(`${old.host}/2`)).toMatchObject({
      name: 'moved',
      pinned: true,
      spaceId: spaces[0]!.id,
    });
    expect(placed.get(`${old.host}/5`)?.spaceId).toBe(spaces[1]!.id);
    expect(placed.get(`${api.host}/1`)?.spaceId).toBe(spaces[0]!.id);
    expect(placed.has(`${old.host}/1`)).toBe(false);
    expect(stored(api).items).not.toContain(`${old.host}/1#1`);

    api.later();
    expect(await erase(api)).toEqual(DONE);
    await finished(api, '1', '2');
    expect(stored(api).items).not.toContain(`${old.host}/1#1`);
    expect(await exported(api)).toEqual(saved);
  });

  test('an imported hide also applies outside the owners of the source', async () => {
    const api = await forge();
    const id = `${api.host}/4`;
    await importing(api, file({ repos: [choice(id, { follow: 'hidden' })] }));
    await api.add();
    await finished(api, '1');
    expect(stored(api).items).not.toContain(`${id}#1`);
  });

  test('an import while the forge answers hides the repository from the current read', async () => {
    const api = await forge();
    const id = `${api.host}/1`;
    const saved = file({ repos: [choice(id, { follow: 'hidden' })] });
    let imported: ReturnType<typeof importing> | undefined;
    api.world.fault = ({ operation }, { name }) => {
      if (operation === 'RepositoryIssues' && name === 'widget-1') {
        imported ??= importing(api, saved);
      }
      return null;
    };
    await api.add();
    await vi.waitFor(() => expect(api.stores.cycles.of('1')).toHaveLength(2), { timeout: 4000 });
    expect(await imported).toEqual({ status: 200, body: { ignored: 0, waiting: 0 } });
    expect(api.snapshot().repos.map((r) => r.id)).not.toContain(id);
    expect(stored(api).items).not.toContain(`${id}#1`);
  });

  test.each(['Checks', 'branch'])('ignores late CI after a hide during %s', async (phase) => {
    const api = await forge();
    const id = `${api.host}/1`;
    const pull = item(1, 2, 'pr', { assignees: ['ann'] });
    api.world.items.push(pull);
    let imported: ReturnType<typeof importing> | undefined;
    api.world.fault = ({ path, operation }) => {
      const match = phase === 'Checks' ? operation === phase : path.includes('/widget-1/actions/');
      if (match && !imported) {
        api.world.repos[0]!.statuses.push({ sha: pull.head, state: 'failure' });
        imported = importing(api, file({ repos: [choice(id, { follow: 'hidden' })] }));
      }
      return null;
    };
    await api.add();
    await vi.waitFor(() => expect(api.stores.cycles.of('1')).toHaveLength(2), { timeout: 4000 });
    expect((await imported)?.status).toBe(200);
    const saved = api.stores.forge.items().find((i) => i.id === `${id}#2`);
    expect(saved?.pr?.ci.state).toBe('none');
    expect(api.stores.forge.repos().find((r) => r.id === id)?.defaultCi).toBeNull();
  });

  test('a late confirmation cannot remove the snooze of a newly hidden repository', async () => {
    const api = await forge();
    api.world.items[0]!.assignees = ['ann'];
    await api.add();
    await finished(api, '1');
    const id = `${api.host}/1`;
    api.stores.marks.snooze(new Map([[`${id}#1`, NOW]]), null);
    const before = api.stores.marks.all();
    api.world.items.shift();
    let imported: ReturnType<typeof importing> | undefined;
    api.world.fault = ({ operation }) => {
      if (operation === 'Access') {
        imported ??= importing(api, file({ repos: [choice(id, { follow: 'hidden' })] }));
      }
      return null;
    };
    api.later();
    api.collector.request('1');
    await vi.waitFor(() => expect(api.stores.cycles.of('1')).toHaveLength(3), { timeout: 4000 });
    expect((await imported)?.status).toBe(200);
    expect(api.stores.marks.all()).toEqual(before);
  });

  test('reads it all again, and not only what is new since', async () => {
    const api = await forge();
    await addBoth(api);
    await finished(api, '1', '2');
    const before = stored(api);
    // Only a search brings this one.
    expect(before.items).toContain(`${api.host}/4#1`);

    api.later();
    expect(await erase(api)).toEqual(DONE);
    await finished(api, '1', '2');
    expect(stored(api)).toEqual(before);
  });

  test.each(['/user', '/user/repos', '/search/', 'Items', 'Checks', 'RepositoryIssues'])(
    'erases during %s and only stores the new reading',
    async (phase) => {
      const api = await startApi();
      await api.add();
      const { later } = collecting(api);
      api.world.items.push(item(1, 1, 'pr', { assignees: ['ann'] }));
      let held = false;
      api.world.fault = ({ path, operation }) => {
        if (operation !== phase && !path.includes(phase)) return null;
        held = true;
        return 'slow';
      };
      api.collector.request('1');
      await vi.waitFor(() => expect(held).toBe(true), { timeout: 4000 });
      api.world.fault = () => null;
      api.world.items = [item(2, 2, 'issue')];
      later();
      expect(await erase(api)).toEqual(DONE);
      await finished(api, '1');
      expect(stored(api).items).toEqual([`${api.host}/2#2`]);
      expect(api.stores.cycles.of('1')).toMatchObject([{ startedAt: LATER, problem: null }]);
      expect(api.stored('1').lastSuccessAt).toBe(LATER);
    }
  );

  test('serves empty pages until the new collection, then only the new figures', async () => {
    const api = await forge();
    await api.add();
    await finished(api, '1');
    const get = async (path: string) => {
      const reply = await api.send('GET', `/api/${path}`);
      expect(reply.status, path).toBe(200);
      return reply.body;
    };
    expect(await get('overview')).toMatchObject({ boxes: { tickets: { count: 2 } } });
    expect(await get('search?q=Something')).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ id: `${api.host}/1#1` })]),
    });
    api.world.items = [item(1, 9, 'issue', { title: 'Replacement' })];
    api.later();
    expect(await erase(api)).toEqual(DONE);
    // The request that starts the next reading has not reached the forge yet.
    expect(await get('overview')).toMatchObject({
      boxes: { tickets: { count: 0 }, new: { count: 0 }, todo: { count: 0 } },
      repos: [],
      sources: [{ lastSuccessAt: null, progress: { done: 0, total: 0 } }],
    });
    expect(await get('inbox')).toMatchObject({
      todo: [],
      waiting: [],
      new: [],
      snoozed: [],
      hidden: [],
    });
    expect(await get('search?q=Something')).toEqual({ items: [], repos: [] });
    expect(await get('repos')).toEqual([]);
    expect(await get('pages/repos')).toMatchObject({ repos: [], elsewhere: [], urgent: [] });
    expect(await get('cycles?source=1')).toEqual([]);
    await finished(api, '1');
    const id = `${api.host}/1#9`;
    expect(await get('overview')).toMatchObject({ boxes: { tickets: { count: 1 } } });
    expect(await get('inbox')).toMatchObject({ todo: [{ id }], new: [], snoozed: [] });
    expect(await get('search?q=Something')).toEqual({ items: [], repos: [] });
    expect(await get('search?q=Replacement')).toMatchObject({ items: [{ id }] });
    expect(await get('repos')).toHaveLength(2);
    expect(await get('pages/repos')).toMatchObject({ repos: [{ open: 1 }, { open: 0 }] });
    expect(await get('cycles?source=1')).toMatchObject([{ startedAt: LATER, problem: null }]);
  });

  test('a recent ticket already seen does not return as news or snoozed', async () => {
    const api = await forge();
    const recent = item(1, 2, 'issue', { createdAt: NOW - 60_000 });
    api.world.items.push(recent);
    await api.add();
    await finished(api, '1');
    const id = `${api.host}/1#2`;
    api.stores.visit.set({ reference: NOW - DAY, lastRequestAt: NOW });
    api.stores.marks.seen([id], NOW);
    api.stores.marks.snooze(new Map([[`${api.host}/1#1`, NOW]]), null);
    const inbox = async () => (await api.send<InboxResponse>('GET', '/api/inbox')).body;
    expect((await inbox()).snoozed).toHaveLength(1);
    expect((await inbox()).new).toEqual([]);

    api.later();
    expect(await erase(api)).toEqual(DONE);
    await finished(api, '1');
    expect(stored(api).items).toContain(id);
    expect(await inbox()).toMatchObject({ new: [], snoozed: [], hidden: [] });
    expect((await api.send<Overview>('GET', '/api/overview')).body.boxes.new.count).toBe(0);
    recent.events.push(comment(LATER, user('eve')));
    recent.updatedAt = LATER;
    await send(api, 'POST', '/api/sources/1/collect');
    await vi.waitFor(() => expect(api.stores.cycles.of('1')).toHaveLength(2), { timeout: 4000 });
    expect((await inbox()).new.map((row) => row.id)).toEqual([id]);
  });

  test('stops the collections that run, and both first ones then reach their end', async () => {
    const api = await forge();
    let holding = true;
    let held = 0;
    api.world.fault = ({ path }) => {
      if (!holding || !path.includes('/actions/')) return null;
      held++;
      return 'slow';
    };
    await addBoth(api);
    // Both are half way: their repositories and items are stored, and they wait for the forge.
    await vi.waitFor(() => expect(held).toBe(2), { timeout: 4000 });
    expect(stored(api).items).not.toEqual([]);

    holding = false;
    api.later();
    expect(await erase(api)).toEqual(DONE);
    await finished(api, '1', '2');
    expect(stored(api).items).toHaveLength(4);
    for (const { lastSuccessAt, problem } of api.stores.sources.all()) {
      expect([lastSuccessAt, problem]).toEqual([LATER, null]);
    }
  });

  test('two erases leave no read running from before the last erase', async () => {
    const api = await forge();
    await api.add();
    await finished(api, '1');
    const before = stored(api);
    api.later();
    expect(await Promise.all([erase(api), erase(api)])).toEqual([DONE, DONE]);
    expect(api.stored('1').lastTryAt).toBe(LATER);
    await finished(api, '1');
    expect(api.stored('1')).toMatchObject({ lastTryAt: LATER, lastSuccessAt: LATER });
    expect(stored(api)).toEqual(before);
    expect(api.stores.cycles.of('1')).toHaveLength(1);
  });

  test('does not request a source removed while the erase was waiting', async () => {
    const api = await start();
    const removed = send(api, 'DELETE', '/api/sources/1');
    expect(await Promise.all([removed, erase(api)])).toEqual([DONE, DONE]);
    expect(api.stores.sources.all()).toEqual([]);
    expect(api.collector.requested).toEqual([]);
  });

  test('a concurrent resume and addition both get a complete reading', async () => {
    const api = await forge();
    await api.add();
    await finished(api, '1');
    await send(api, 'PATCH', '/api/sources/1', { paused: true });
    api.later();
    const [erased, resumed, added] = await Promise.all([
      erase(api),
      send(api, 'PATCH', '/api/sources/1', { paused: false }),
      api.add({ name: 'Home', owners: [{ login: 'ann', mode: 'all' }] }),
    ]);
    expect(erased).toEqual(DONE);
    expect(resumed.status).toBe(200);
    expect(added.id).toBe('2');
    await finished(api, '1', '2');
    expect(stored(api).items).toHaveLength(4);
    expect(api.stores.sources.all().map((s) => s.lastSuccessAt)).toEqual([LATER, LATER]);
  });

  test('leaves a paused source unread until it is resumed', async () => {
    const api = await forge();
    await addBoth(api);
    await finished(api, '1', '2');
    await send(api, 'PATCH', '/api/sources/2', { paused: true });

    api.later();
    await erase(api);
    await finished(api, '1');
    expect(api.stores.cycles.of('2')).toEqual([]);
    expect(api.stores.sources.all()[1]?.lastSuccessAt).toBeNull();
    expect(stored(api).repos).not.toContain(`${api.host}/3`);
    await send(api, 'PATCH', '/api/sources/2', { paused: false });
    await finished(api, '1', '2');
    expect(api.stored('2').lastSuccessAt).toBe(LATER);
    expect(stored(api).items).toContain(`${api.host}/3#1`);
  });
});

describe('the demonstration', () => {
  test('refuses before reading the file or checking its type', async () => {
    const api = await startApi({ demo: '1', signedIn: false });
    const refused = { status: 403, body: { error: 'demo' } };
    expect(await importing(api, JSON.stringify(file()).padEnd(MAX_IMPORT_BYTES))).toEqual(refused);
    const response = await api.app.request('/api/data/other', { method: 'DELETE' });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual(refused.body);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  test.each<[string, string, unknown]>([
    ['GET', '/api/data/export', undefined],
    ['POST', '/api/data/import', file()],
    ['DELETE', '/api/data', {}],
  ])('refuses to %s %s', async (method, path, body) => {
    const api = await startApi({ demo: '1', signedIn: false });
    expect(await send(api, method, path, body)).toEqual({ status: 403, body: { error: 'demo' } });
  });
});

test('the file is indented as long as it fits in what an import takes, counted in bytes', () => {
  const file = (id: string): ExportFile => ({
    ...{ app: 'aufait', version: 1, settings: {} as ExportFile['settings'], spaces: [] },
    repos: [{ id, follow: 'auto', pinned: false, space: 'auto' }],
  });
  const indented = (id: string) => JSON.stringify(file(id), null, 2);
  // Two bytes for each of these letters: in letters, the file is about half of what it weighs.
  const room = MAX_IMPORT_BYTES - Buffer.byteLength(indented(''));
  const id = 'é'.repeat(Math.floor(room / 2)) + 'a'.repeat(room % 2);
  expect(Buffer.byteLength(indented(id))).toBe(MAX_IMPORT_BYTES);
  expect(exportText(file(id))).toBe(indented(id));
  expect(exportText(file(`${id}a`))).toBe(JSON.stringify(file(`${id}a`)));
});
