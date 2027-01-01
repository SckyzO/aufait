import { describe, expect, test } from 'vitest';
import { createDemo } from '../../src/demo/dataset.ts';
import { createApp } from '../../src/server/app.ts';
import { openDatabase } from '../../src/server/db/database.ts';
import { createStores } from '../../src/server/db/stores.ts';
import { startDemo } from '../../src/server/demo.ts';
import { readEnv } from '../../src/server/env.ts';
import { createLogger } from '../../src/server/log.ts';
import {
  IDLE,
  type Inbox,
  type InboxResponse,
  type Overview,
  type BotsResponse,
  type ReposResponse,
  type SearchResults,
  type StockResponse,
  type Subset,
  type SubsetKey,
} from '../../src/shared/api.ts';
import type { Settings } from '../../src/shared/settings.ts';
import type { Mark, Snapshot } from '../../src/shared/model.ts';
import { bot, closed, D, type ItemFields, mine, mk, pull } from '../rules/build.ts';

const NOW = Date.UTC(2026, 0, 15, 12);
const MIN = 60_000;
const EMPTY: Snapshot = { repos: [], items: [], spaces: [], sources: [] };
const VIEWS = ['/api/overview', '/api/inbox', '/api/subset/todo'];

function start({ env = {} as Record<string, string>, data = EMPTY, signedIn = true } = {}) {
  const parsed = readEnv(env);
  const db = openDatabase(':memory:');
  const stores = createStores(db);
  if (signedIn) stores.sessions.valid = () => true;
  const written: string[] = [];
  const state = { now: NOW, data };
  const now = () => state.now;
  const app = createApp({
    env: parsed,
    stores,
    snapshot: parsed.demo === 'off' ? () => state.data : startDemo(parsed.demo, stores, now),
    now,
    log: createLogger('warn', (line) => written.push(line)),
    setupCode: null,
    remoteAddress: () => '192.0.2.1',
    webRoot: null,
    sources: null,
  });
  async function send<T>(method: string, path: string, body?: unknown, headers = {}) {
    const res = await app.request(path, {
      method,
      headers: { Cookie: 'aufait_session=abc', 'Content-Type': 'application/json', ...headers },
      ...(body !== undefined && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: (text === '' ? null : JSON.parse(text)) as T };
  }
  const get = <T>(path: string, headers = {}) => send<T>('GET', path, undefined, headers);
  const overview = async (query = '', headers = {}) =>
    (await get<Overview>(`/api/overview${query}`, headers)).body;
  const inbox = async () => (await get<InboxResponse>('/api/inbox')).body;
  return { db, stores, written, state, send, get, overview, inbox };
}

/** One repository per space, and one item in each: assigned to me, so in "todo". */
function twoSpaces(): Snapshot {
  const at = NOW - D;
  const [a, repoA] = mk({ assignedAt: at, createdAt: at }, { spaceId: 'home' });
  const id = 'forge.example:3000/2';
  const [b, repoB] = mk(
    { id: `${id}#7`, repoId: id, number: 7, assignedAt: at, createdAt: at },
    { id, name: 'gadget', spaceId: 'office' }
  );
  return {
    repos: [repoA, repoB],
    items: [a, b],
    spaces: [
      { id: 'home', name: 'Home' },
      { id: 'office', name: 'Office' },
    ],
    sources: [],
  };
}
const A = 'forge.example/1#1';
const B = 'forge.example:3000/2#7';
/** A page drawn after everything that happened: the server keeps its own dates. */
const LATEST = Number.MAX_SAFE_INTEGER;
const onScreen = (...ids: string[]) => ({
  items: ids.map((id) => ({ id, eventAt: LATEST })),
  shownAt: LATEST,
});

test('nothing is read or written without a session', async () => {
  const { stores, send } = start({ data: twoSpaces(), signedIn: false });
  const calls: [string, string, unknown?][] = [
    ...VIEWS.map((path): [string, string] => ['GET', path]),
    ['GET', '/api/subset/nonsense'],
    ['POST', '/api/marks', { ...onScreen(A), action: 'seen' }],
    ['POST', '/api/marks', { action: 'hide', ids: [A] }],
    ['PUT', '/api/marks', { marks: [{ itemId: A, snooze: null, seenAt: NOW, hiddenAt: null }] }],
  ];
  for (const call of calls) {
    expect(await send(...call)).toEqual({ status: 401, body: { error: 'unauthorized' } });
  }
  expect(stores.marks.all()).toEqual([]);
  expect(stores.visit.get()).toEqual({ reference: null, lastRequestAt: null });
});

describe('views', () => {
  test('without a source, everything is at zero', async () => {
    const { get, overview, inbox } = start();
    expect(await overview()).toEqual({
      demo: false,
      now: NOW,
      visitRef: null,
      spaces: [],
      sources: [],
      rules: { nudgeDays: 14, watchDays: 90, asleepDays: 180 },
      boxes: {
        todo: { count: 0, oldest: null },
        new: { count: 0 },
        nudge: { count: 0, waiting: 0 },
        ci_failed: { count: 0, first: null },
        bots: { count: 0, failed: 0 },
        tickets: { count: 0 },
      },
      charts: {
        todo: { parts: { reply: 0, review: 0, fix: 0, merge: 0 }, ages: expect.any(Array) },
        new: { parts: { replies: 0, opened: 0, closed: 0 }, days: expect.any(Array), unseen: 0 },
        nudge: { parts: { nudge: 0, recent: 0 }, ages: expect.any(Array) },
        ci_failed: { parts: { failed: 0, green: 0, other: 0 }, repos: [] },
        bots: { parts: { failed: 0, green: 0, other: 0 }, repos: [] },
        tickets: { parts: { issue: 0, pr: 0 }, open: expect.any(Array) },
      },
      todo: [],
      flow: Array.from({ length: 12 }, (_, i) => ({ weeksAgo: 11 - i, opened: 0, closed: 0 })),
      repos: [],
      idle: IDLE.map((bucket) => ({ bucket, count: 0 })),
      asleep: 0,
    });
    expect(await inbox()).toEqual({
      todo: [],
      waiting: [],
      new: [],
      snoozed: [],
      hidden: [],
      context: {
        demo: false,
        now: NOW,
        visitRef: null,
        sources: [],
        spaces: [],
        rules: { nudgeDays: 14, watchDays: 90, asleepDays: 180 },
      },
    });
    expect((await get('/api/subset/todo')).body).toEqual({
      key: 'todo',
      items: [],
      repos: [],
      bots: [],
      repo: null,
    });
  });

  test('a space keeps its own items, in every view', async () => {
    const { get, overview } = start({ data: twoSpaces() });
    expect((await overview()).boxes.todo.count).toBe(2);
    expect((await overview('?space=office')).todo.map(({ id }) => id)).toEqual([B]);
    expect((await get<Inbox>('/api/inbox?space=office')).body.todo.map(({ id }) => id)).toEqual([
      B,
    ]);
    const { body } = await get<Subset>('/api/subset/todo?space=office');
    expect(body.items.map(({ id }) => id)).toEqual([B]);
  });

  test('the period is the one of the settings, unless the address gives one', async () => {
    const { stores, overview } = start();
    stores.settings.patch({ general: { weeks: 26 } });
    expect((await overview()).flow).toHaveLength(26);
    expect((await overview('?weeks=4')).flow).toHaveLength(4);
  });

  // An unknown space must not pass for all of them.
  test.each(['space=nowhere', 'space=', 'space=Home', 'weeks=5', 'weeks=', 'weeks=4.0', 'weeks=x'])(
    '?%s is refused, and is not a visit',
    async (query) => {
      const { stores, get } = start({ data: twoSpaces() });
      for (const path of VIEWS) {
        const expected = { status: 400, body: { error: 'invalid_input' } };
        expect(await get(`${path}?${query}`)).toEqual(expected);
      }
      expect(stores.visit.get().lastRequestAt).toBeNull();
    }
  );
});

describe('subsets', () => {
  test.each([
    ...['todo', 'waiting', 'nudge', 'new', 'snoozed', 'ci_failed', 'bots', 'tickets', 'asleep'],
    ...IDLE.map((bucket) => `idle:${bucket}`),
    ...['bots_ready', 'bots_failed', 'bots_waiting'],
    'cell:gt_6m:forge.example:3000/2',
    'repo:nowhere/1',
    'opened:0',
    'closed:25',
    'opened:99999',
    'open:99999',
  ])('%s without anything in it is an empty list', async (key) => {
    const res = await start().get(`/api/subset/${encodeURIComponent(key)}`);
    const body = { key, items: [], repos: [], bots: [], repo: null };
    expect(res).toEqual({ status: 200, body });
  });

  test.each([
    ...['nonsense', 'TODO', 'todo:1', 'repo:', 'repo', 'idle:', 'idle:gt_9y', 'opened:', 'opened'],
    ...['opened:-1', 'opened:1.5', 'opened:01', 'opened:x', 'closed:1 ', 'toString', '__proto__'],
    ...['open', 'open:', 'open:01'],
    ...['cell', 'cell:', 'cell:lt_1w', 'cell:lt_1w:', 'cell::forge.example/1'],
    ...['cell:gt_9y:forge.example/1', 'bots_', 'bots_gone'],
  ])('"%s" is not found', async (key) => {
    const res = await start().get(`/api/subset/${encodeURIComponent(key)}`);
    expect(res).toEqual({ status: 404, body: { error: 'not_found' } });
  });

  // Some proxies decode %2F on the way.
  test.each([(id: string) => encodeURIComponent(`repo:${id}`), (id: string) => `repo:${id}`])(
    'the name of a repository contains a slash',
    async (address) => {
      const { get } = start({ data: twoSpaces() });
      const { body } = await get<Subset>(`/api/subset/${address('forge.example:3000/2')}`);
      expect(body.key).toBe('repo:forge.example:3000/2');
      expect(body.items.map(({ id }) => id)).toEqual([B]);
    }
  );
});

describe('the other pages', () => {
  const PAGES = ['/api/pages/repos', '/api/pages/stock', '/api/pages/bots'];

  test.each([
    { replyDays: 1, nudgeDays: 1, watchDays: 7, asleepDays: 7 },
    { replyDays: 90, nudgeDays: 365, watchDays: 730, asleepDays: 730 },
    { replyDays: 3, nudgeDays: 14, watchDays: 730, asleepDays: 7 },
  ])('the rows behind each figure with thresholds %o', async (rules) => {
    const data = twoSpaces();
    const red = { state: 'failure', at: NOW - D } as const;
    for (const repo of data.repos) {
      repo.name = 'Widget.js';
      repo.defaultCi = red;
    }
    data.repos[1]!.readable = false;
    data.items.forEach((item) => (item.involvesMe = true));
    function add(index: number, ...items: ItemFields[]) {
      const repoId = data.repos[index]!.id;
      items.forEach((fields, i) => {
        const number = 12 + i;
        data.items.push(mk({ repoId, id: `${repoId}#${number}`, number, ...fields })[0]);
      });
    }
    add(0, bot(), bot({ pr: pull({ ci: red }) }), closed(NOW - D), { createdAt: NOW - 7 * D });
    const old = { createdAt: NOW - 730 * D, updatedAt: NOW - 730 * D };
    add(1, bot({ pr: pull({ conflictSince: NOW }) }), old, {}, old);
    data.repos.push(
      { ...data.repos[0]!, id: 'forge.example/3', name: 'lib', spaceId: null, follow: 'mine' },
      { ...data.repos[1]!, id: 'forge.example/4', name: 'far', follow: 'elsewhere' }
    );
    const myPull = { ...mine, ...old, involvesMe: true, type: 'pr', pr: pull() } as const;
    add(2, { ...myPull, draft: true }, {}, bot());
    add(3, { ...myPull, pr: pull({ reviewPending: true }) });
    const { stores, get, overview } = start({ data });
    stores.settings.patch({ rules });
    stores.marks.snooze(new Map([[A, NOW]]), NOW + D);
    stores.marks.seen(['forge.example/4#12'], NOW - 2 * D);
    stores.marks.hide(['forge.example:3000/2#14'], NOW);
    const ids = (rows: { id: string }[]) => rows.map(({ id }) => id).sort();
    for (const space of ['', '&space=home', '&space=office']) {
      const query = `?weeks=4${space}`;
      const read = async <T>(path: string) => (await get<T>(`/api/${path}${query}`)).body;
      const subset = (key: SubsetKey) => read<Subset>(`subset/${encodeURIComponent(key)}`);
      const { boxes, charts, repos, flow, idle, asleep } = await overview(query);
      const page = await read<ReposResponse>('pages/repos');
      const stock = await read<StockResponse>('pages/stock');
      const bots = await read<BotsResponse>('pages/bots');
      const inbox = await read<Inbox>('inbox');
      for (const key of ['todo', 'new', 'nudge', 'bots', 'tickets'] as const) {
        expect((await subset(key)).items).toHaveLength(boxes[key].count);
      }
      for (const key of ['todo', 'new', 'waiting', 'snoozed', 'hidden'] as const) {
        expect((await subset(key)).items).toEqual(inbox[key]);
      }
      expect(inbox.waiting).toHaveLength(boxes.nudge.waiting);
      expect((await subset('ci_failed')).repos).toHaveLength(boxes.ci_failed.count);
      expect(page.repos).toEqual(repos);
      expect(page.urgent.toSorted()).toEqual(ids(repos.filter((r) => r.state !== 'calm')));
      for (const repo of [...repos, ...page.elsewhere]) {
        const result = await subset(`repo:${repo.id}`);
        expect(result.repo).toEqual(repo);
        expect(result.items).toHaveLength(repo.open);
        expect(result.bots).toHaveLength(repo.bots);
      }
      for (const { bucket, count } of idle) {
        const { items } = await subset(`idle:${bucket}`);
        expect(items).toHaveLength(count);
        for (const { repoId, counts } of stock.grid) {
          const cell = await subset(`cell:${bucket}:${repoId}`);
          expect(cell.items).toEqual(items.filter((row) => row.repoId === repoId));
          expect(cell.items).toHaveLength(counts[bucket]);
        }
      }
      for (const state of ['ready', 'waiting', 'failed'] as const) {
        const rows = bots.repos.flatMap((repo) => repo[state]);
        expect(ids((await subset(`bots_${state}`)).items)).toEqual(ids(rows));
        if (state === 'failed') expect(rows).toHaveLength(boxes.bots.failed);
      }
      expect(stock.asleep.count).toBe(asleep);
      expect((await subset('asleep')).items).toEqual(stock.asleep.first);
      expect(stock.flow).toEqual(flow);
      let open = boxes.tickets.count;
      for (const week of flow.toReversed()) {
        const { weeksAgo, opened, closed } = week;
        expect(stock.open.at(-1 - weeksAgo)).toEqual({ weeksAgo, count: open });
        expect(charts.tickets.open.at(-1 - 7 * weeksAgo)).toBe(open);
        expect((await subset(`open:${weeksAgo}`)).items).toHaveLength(open);
        expect((await subset(`opened:${weeksAgo}`)).items).toHaveLength(opened);
        expect((await subset(`closed:${weeksAgo}`)).items).toHaveLength(closed);
        open += closed - opened;
      }
    }
  });

  test('nothing is read without a session', async () => {
    const { stores, get } = start({ data: twoSpaces(), signedIn: false });
    for (const path of [...PAGES, '/api/search?q=gadget']) {
      expect(await get(path)).toEqual({ status: 401, body: { error: 'unauthorized' } });
    }
    expect(stores.visit.get().lastRequestAt).toBeNull();
  });

  test('each page gives its figures, and what the inbox says of them', async () => {
    const { get, inbox } = start({ data: twoSpaces() });
    const { context } = await inbox();

    const repos = await get<ReposResponse>('/api/pages/repos');
    expect(repos.status).toBe(200);
    expect(repos.body.context).toEqual(context);
    expect(repos.body.repos.map(({ name }) => name)).toContain('gadget');
    expect(repos.body.urgent).toHaveLength(2);
    expect(repos.body.elsewhere).toEqual([]);

    const stock = await get<StockResponse>('/api/pages/stock');
    expect(stock.body.context).toEqual(context);
    expect(stock.body.open).toHaveLength(12);
    expect(stock.body.open.at(-1)).toEqual({ weeksAgo: 0, count: 2 });
    expect(stock.body.grid).toHaveLength(2);

    const bots = await get<BotsResponse>('/api/pages/bots');
    expect(bots.body).toEqual({ repos: [], context });
  });

  test('a page keeps to its space and its period', async () => {
    const { get } = start({ data: twoSpaces() });
    const repos = await get<ReposResponse>('/api/pages/repos?space=office');
    expect(repos.body.repos.map(({ name }) => name)).toEqual(['gadget']);
    const stock = await get<StockResponse>('/api/pages/stock?space=office&weeks=4');
    expect(stock.body.open).toHaveLength(4);
    const found = await get<SearchResults>('/api/search?q=gadget&space=home');
    expect(found.body).toEqual({ repos: [], items: [] });
  });

  test('a page counts with the thresholds of the settings', async () => {
    const at = NOW - 30 * D;
    const [item, repo] = mk({ createdAt: at, updatedAt: at });
    const { stores, get } = start({ data: { ...EMPTY, repos: [repo], items: [item] } });
    const stock = async () => (await get<StockResponse>('/api/pages/stock')).body;
    const before = await stock();
    expect([before.context.rules.asleepDays, before.asleep.count]).toEqual([180, 0]);
    stores.settings.patch({ rules: { asleepDays: 14, nudgeDays: 7 } });
    const after = await stock();
    expect(after.context.rules).toMatchObject({ asleepDays: 14, nudgeDays: 7 });
    expect(after.asleep.count).toBe(1);
  });

  test.each([...PAGES, '/api/search?q=gadget'])(
    '%s is a visit, unless the page asks by itself or is refused',
    async (path) => {
      const { stores, get } = start({ data: twoSpaces() });
      const and = (query: string) => `${path}${path.includes('?') ? '&' : '?'}${query}`;
      for (const query of ['space=nowhere', 'weeks=5']) {
        expect(await get(and(query))).toEqual({ status: 400, body: { error: 'invalid_input' } });
      }
      await get(path, { 'X-Background': '1' });
      expect(stores.visit.get().lastRequestAt).toBeNull();
      await get(path);
      expect(stores.visit.get().lastRequestAt).toBe(NOW);
    }
  );

  test.each(['', '/', '/overview', '/inbox', '/repos/', '/repos/x', '/Repos', '/toString'])(
    'there is no /api/pages%s',
    async (rest) => {
      const res = await start().get(`/api/pages${rest}`);
      expect(res).toEqual({ status: 404, body: { error: 'not_found' } });
    }
  );

  test('the search finds tickets and repositories', async () => {
    const { get } = start({ data: twoSpaces() });
    const found = await get<SearchResults>('/api/search?q=gadget');
    expect(found.status).toBe(200);
    expect(found.body.repos.map(({ name }) => name)).toEqual(['gadget']);
    const numbered = await get<SearchResults>(`/api/search?q=${encodeURIComponent('#7')}`);
    expect(numbered.body.items.map(({ id }) => id)).toEqual([B]);
  });

  test('a pasted address is looked up on the sources, and says why something is not there', async () => {
    const app = start({ env: { DEMO: '1' } });
    const source = app.stores.sources.all()[0]!;
    const all = (await app.get<ReposResponse>('/api/pages/repos')).body.repos;
    const repo = all.find(({ sourceId, open }) => sourceId === source.id && open > 0)!;
    const path = repo.url.slice(source.publicUrl.length);
    const search = async (address: string) =>
      (await app.get<SearchResults>(`/api/search?q=${encodeURIComponent(address)}`)).body;
    const key = encodeURIComponent(`repo:${repo.id}`);
    const ticket = (await app.get<Subset>(`/api/subset/${key}`)).body.items[0]!;
    const address = `${source.publicUrl}${path}/issues/${ticket.number}`;

    const found = await search(address);
    expect(found.items.map(({ id }) => id)).toEqual([ticket.id]);
    const item = encodeURIComponent(`item:${ticket.id}`);
    expect((await app.get<Subset>(`/api/subset/${item}`)).body).toMatchObject({
      items: [{ id: ticket.id }],
      place: found.place,
    });

    await app.send('PATCH', `/api/repos/${encodeURIComponent(repo.id)}`, { follow: 'hidden' });
    expect((await search(address)).unfound).toEqual({
      why: 'hidden_repo',
      kind: source.kind,
      name: `${repo.owner}/${repo.name}#${ticket.number}`,
      url: address,
    });
  });

  test('an `item:` without an id is not found', async () => {
    const res = await start().get('/api/subset/item:');
    expect(res).toEqual({ status: 404, body: { error: 'not_found' } });
  });

  test('a short text, or one of 200 characters, is not refused', async () => {
    const { get } = start({ data: twoSpaces() });
    for (const q of ['', 'g', 'x'.repeat(200)]) {
      const res = await get(`/api/search?q=${q}`);
      expect(res).toEqual({ status: 200, body: { repos: [], items: [] } });
    }
  });

  test.each([
    ['without a text', ''],
    ['with two texts', '?q=gadget&q=widget'],
    ['with the same text twice', '?q=gadget&q=gadget'],
    ['with more than 200 characters', `?q=${'x'.repeat(201)}`],
  ])('the search is refused %s, and is not a visit', async (_, query) => {
    const { stores, get } = start({ data: twoSpaces() });
    const res = await get(`/api/search${query}`);
    expect(res).toEqual({ status: 400, body: { error: 'invalid_input' } });
    expect(stores.visit.get().lastRequestAt).toBeNull();
  });

  test('the text searched for is in no log, whatever fails', async () => {
    const data = twoSpaces();
    Object.defineProperty(data.items[0]!, 'title', {
      get() {
        throw new Error('the title cannot be read');
      },
    });
    const { stores, written, get } = start({ data });
    stores.visit.set = () => {
      throw new Error('disk full');
    };
    const res = await get('/api/search?q=hushhush');
    expect(res).toEqual({ status: 500, body: { error: 'internal' } });
    const log = written.join('\n');
    expect(log).toContain('visit_not_saved');
    expect(log).toContain('request_failed');
    expect(log).not.toContain('hushhush');
  });
});

test('a cell lists what one repository holds of one age', async () => {
  const { get } = start({ data: twoSpaces() });
  const key = 'cell:lt_1w:forge.example:3000/2';
  for (const address of [encodeURIComponent(key), key]) {
    const { status, body } = await get<Subset>(`/api/subset/${address}`);
    expect(status).toBe(200);
    expect(body.key).toBe(key);
    expect(body.items.map(({ id }) => id)).toEqual([B]);
  }
});

describe('the visit', () => {
  const background = { 'X-Background': '1' };

  test('a tab left open does not make it last', async () => {
    const { state, overview } = start();
    await overview();
    state.now += 10 * MIN;
    await overview();
    const last = state.now;
    for (let i = 0; i < 24; i += 1) {
      state.now += 5 * MIN;
      expect((await overview('', background)).visitRef).toBeNull();
    }
    state.now += 5 * MIN;
    expect((await overview()).visitRef).toBe(last);
    // Then it stays the same for the whole visit, automatic refreshes included.
    state.now += 5 * MIN;
    expect((await overview('', background)).visitRef).toBe(last);
    expect((await overview()).visitRef).toBe(last);
  });

  test.each(VIEWS)('%s counts, unless it is in the background', async (path) => {
    const { stores, get } = start();
    await get(path, background);
    expect(stores.visit.get().lastRequestAt).toBeNull();
    await get(path);
    expect(stores.visit.get().lastRequestAt).toBe(NOW);
  });

  test.each(VIEWS)('HEAD %s delivers no view and leaves the visit alone', async (path) => {
    const { stores, send, state, overview } = start();
    await overview();
    state.now += 20 * MIN;
    expect((await send('HEAD', path)).status).toBe(200);
    expect(stores.visit.get().lastRequestAt).toBe(NOW);
    state.now += 10 * MIN;
    expect((await overview()).visitRef).toBe(NOW);
  });

  // A page of a neighbouring site can load this address, without me reading anything.
  test.each<[string | undefined, boolean]>([
    ['same-origin', true],
    [undefined, true], // an old browser, or curl
    ['same-site', false],
    ['cross-site', false],
    ['none', false],
  ])('a request whose Sec-Fetch-Site is %s counts: %s', async (site, counts) => {
    for (const path of VIEWS) {
      const { stores, get } = start();
      const headers = site === undefined ? {} : { 'Sec-Fetch-Site': site };
      expect((await get(path, headers)).status).toBe(200);
      expect(stores.visit.get().lastRequestAt).toBe(counts ? NOW : null);
    }
  });

  test.each<[string, unknown]>([
    ['POST', { ...onScreen('a'), action: 'seen' }],
    ['POST', { ...onScreen('a'), action: 'snooze', until: null }],
    ['PUT', { marks: [] }],
    ['POST', { action: 'hide', ids: ['a'] }],
  ])('%s %o counts as an activity', async (method, body) => {
    const { stores, state, send } = start();
    stores.visit.set({ reference: null, lastRequestAt: NOW - 20 * MIN });
    expect((await send(method, '/api/marks', body)).status).toBeLessThan(300);
    state.now += 20 * MIN;
    await send('GET', '/api/overview');
    expect(stores.visit.get()).toEqual({ reference: null, lastRequestAt: NOW + 20 * MIN });
  });
});

// A full disk, or another process that holds the file.
describe('when nothing can be written', () => {
  function startReadOnly() {
    const app = start({ data: twoSpaces() });
    const visit = { reference: NOW - 2 * D, lastRequestAt: NOW - D };
    app.stores.visit.set(visit);
    app.stores.marks.snooze(new Map([[A, NOW - D]]), NOW);
    app.stores.marks.snooze(new Map([[B, NOW - D]]), NOW + D);
    const marks = app.stores.marks.all();
    app.db.exec('PRAGMA query_only = 1');
    const expectUnchanged = () => {
      expect(app.stores.visit.get()).toEqual(visit);
      expect(app.stores.marks.all()).toEqual(marks);
    };
    return { ...app, expectUnchanged };
  }

  test('a view answers with what is known, and the log says why', async () => {
    const { get, inbox, overview, written, expectUnchanged } = startReadOnly();
    expect((await overview()).visitRef).toBe(NOW - 2 * D);
    const { todo, snoozed } = await inbox();
    // The first snooze ends now: it shows, even if this cannot be saved.
    expect([todo, snoozed].map((rows) => rows.map(({ id }) => id))).toEqual([[A], [B]]);
    expect((await get('/api/subset/todo', { 'X-Background': '1' })).status).toBe(200);
    expectUnchanged();
    const entry = { level: 'warn', event: 'visit_not_saved', error: { name: 'Error' } };
    expect(written.map((line) => JSON.parse(line))).toMatchObject([entry, entry, entry]);
  });

  test.each<[string, unknown]>([
    ['POST', { ...onScreen(A), action: 'seen' }],
    ['POST', { ...onScreen(A), action: 'snooze', until: null }],
    ['PUT', { marks: [] }],
  ])('%s %o is an error', async (method, body) => {
    const { send, expectUnchanged } = startReadOnly();
    expect(await send(method, '/api/marks', body)).toEqual({
      status: 500,
      body: { error: 'internal' },
    });
    expectUnchanged();
  });
});

describe('marks', () => {
  const post = (app: ReturnType<typeof start>, body: unknown) =>
    app.send<{ previous: Mark[] }>('POST', '/api/marks', body);

  test('a full selection can be snoozed, undone and snoozed again after SQLITE_FULL', async () => {
    const data = twoSpaces();
    const item = data.items[0]!;
    data.items = Array.from({ length: 500 }, (_, i) => ({
      ...item,
      id: `${item.repoId}#${i + 1}`,
      number: i + 1,
    }));
    const app = start({ data });
    const ids = data.items.map(({ id }) => id);
    const change = { action: 'snooze', ...onScreen(...ids), until: null };
    const pages = app.db.prepare('PRAGMA page_count').get()!.page_count;
    app.db.exec(`PRAGMA max_page_count = ${pages}`);
    expect((await post(app, change)).status).toBe(500);
    expect(app.stores.marks.all()).toEqual([]);
    expect(app.stores.visit.get().lastRequestAt).toBeNull();
    app.db.exec('PRAGMA max_page_count = 1000');
    const { body } = await post(app, change);
    expect(body.previous).toHaveLength(ids.length);
    expect((await app.inbox()).snoozed).toHaveLength(ids.length);
    expect((await app.send('PUT', '/api/marks', { marks: body.previous })).status).toBe(204);
    expect((await app.inbox()).todo).toHaveLength(ids.length);
    const again = await post(app, { ...change, until: NOW + D });
    expect(again.body.previous).toEqual(body.previous);
    const { snoozed } = await app.inbox();
    expect(snoozed).toHaveLength(ids.length);
    expect(snoozed.every((row) => row.snoozedUntil === NOW + D)).toBe(true);
  });

  test.each([
    ['refresh', 'closure'],
    ['refresh', 'mention'],
    ['snooze', 'closure'],
    ['undo', 'closure'],
    ['undo', 'mention'],
  ])('%s observes a %s: the old snooze never hides the assignment again', async (action, end) => {
    const app = start({ data: twoSpaces() });
    const item = app.state.data.items[0]!;
    item.involvesMe = true;
    const seenAt = NOW - MIN;
    app.stores.marks.seen([A], seenAt);
    const change = { ...onScreen(A), action: 'snooze', until: NOW + D };
    await post(app, { ...change, ...onScreen(A, B) });
    const { body } = await post(app, { ...change, until: NOW + 2 * D });
    const at = NOW + MIN;
    app.state.now = at;
    if (end === 'closure') {
      item.state = 'closed';
      item.closedAt = item.updatedAt = at;
      item.lastHuman = { at, knownAt: at, byMe: false, kind: 'close' };
    } else {
      item.mentionedAt = item.updatedAt = at;
      item.lastHuman = { at, knownAt: at, byMe: false, kind: 'message' };
    }
    if (action === 'snooze') await post(app, change);
    else if (action === 'undo') await app.send('PUT', '/api/marks', { marks: body.previous });
    else {
      const res = await app.get<Inbox>('/api/inbox', { 'X-Background': '1' });
      expect(res.body.snoozed.map(({ id }) => id)).not.toContain(A);
    }
    // Reopened, or mention answered.
    item.state = 'open';
    item.closedAt = null;
    app.state.now += MIN;
    item.myLastAt = item.updatedAt = app.state.now;
    item.lastHuman = { at: app.state.now, knownAt: app.state.now, byMe: true, kind: 'message' };
    const inbox = await app.inbox();
    expect(inbox.todo.map(({ id }) => id)).toContain(A);
    expect(app.stores.marks.all()).toContainEqual({
      itemId: A,
      seenAt,
      snooze: null,
      hiddenAt: null,
    });
    expect(inbox.snoozed.map(({ id }) => id)).toEqual([B]);
  });

  test('a hidden ticket leaves the lists and the figures until I show it again', async () => {
    const app = start({ data: twoSpaces() });
    const lists = async () => {
      const { todo, hidden } = await app.inbox();
      return { todo: todo.map(({ id }) => id), hidden: hidden.map(({ id }) => id) };
    };
    const hidden = await post(app, { action: 'hide', ids: [A, 'forge.example/1#404'] });
    const nothing = { itemId: A, snooze: null, seenAt: null, hiddenAt: null };
    expect(hidden).toEqual({ status: 200, body: { previous: [nothing] } });
    expect(await lists()).toEqual({ todo: [B], hidden: [A] });
    expect((await app.overview()).boxes.tickets.count).toBe(1);
    expect((await app.get<Subset>('/api/subset/hidden')).body.items).toHaveLength(1);

    const shown = await post(app, { action: 'show', ids: [A] });
    expect(shown.body.previous).toEqual([{ ...nothing, hiddenAt: NOW }]);
    expect((await lists()).hidden).toEqual([]);

    // Undoing either of them brings back the state before it.
    await app.send('PUT', '/api/marks', { marks: shown.body.previous });
    expect(await lists()).toEqual({ todo: [B], hidden: [A] });
    await app.send('PUT', '/api/marks', { marks: hidden.body.previous });
    expect((await lists()).todo).toContain(A);
    expect(app.stores.marks.all()).toEqual([]);
  });

  describe('at the date of a snooze', () => {
    const until = NOW + D;

    /** News of yesterday, snoozed until tomorrow, and I come back the day after. */
    async function snoozedNews(fields: ItemFields = {}) {
      const [item, repo] = mk({ createdAt: NOW - D, ...fields });
      const app = start({ data: { ...EMPTY, repos: [repo], items: [item] } });
      app.stores.visit.set({ reference: NOW - 2 * D, lastRequestAt: NOW - MIN });
      await post(app, { ...onScreen(A), action: 'snooze', until });
      const lists = async () => {
        const { todo, waiting, new: news, snoozed } = await app.inbox();
        const back = (rows: Inbox['new']) => rows.map(({ returnedAt }) => returnedAt);
        return {
          todo: back(todo),
          waiting: back(waiting),
          new: back(news),
          snoozed: snoozed.length,
        };
      };
      expect(await lists()).toEqual({ ...NOWHERE, snoozed: 1 });
      app.state.now = until + MIN;
      return { ...app, item, lists };
    }
    const NOWHERE = { todo: [], waiting: [], new: [], snoozed: 0 };
    const BACK = { ...NOWHERE, new: [until] };

    test('it is back in the news for the whole visit, and gone at the next one', async () => {
      const { state, lists, overview, stores } = await snoozedNews();
      expect(await lists()).toEqual(BACK);
      expect((await overview()).boxes.new.count).toBe(1);
      state.now += 20 * MIN;
      expect(await lists()).toEqual(BACK);
      expect(stores.marks.all()).toMatchObject([{ snooze: { until } }]);
      state.now += 31 * MIN;
      expect(await lists()).toEqual(NOWHERE);
    });

    test.each([
      ['todo', { assignedAt: NOW - D }],
      ['waiting', { myLastAt: NOW - D / 2 }],
    ])('with a place of its own, it is back in %s', async (list, fields) => {
      const { lists } = await snoozedNews(fields);
      expect(await lists()).toEqual({ ...NOWHERE, [list]: [null] });
    });

    test.each([
      ['seen', {}, NOWHERE],
      ['snooze', { until: until + D }, { ...NOWHERE, snoozed: 1 }],
      ['snooze', { until: null }, { ...NOWHERE, snoozed: 1 }],
    ])('%s %o takes it out, and undoing puts it back', async (action, more, expected) => {
      const app = await snoozedNews();
      const before = await app.inbox();
      const marks = app.stores.marks.all();
      const { body } = await post(app, { ...onScreen(A), action, ...more });
      expect(await app.lists()).toEqual(expected);
      expect((await app.send('PUT', '/api/marks', { marks: body.previous })).status).toBe(204);
      expect(await app.inbox()).toEqual(before);
      expect(app.stores.marks.all()).toEqual(marks);
    });

    test('a mention after the date ends it for good', async () => {
      const { state, item, lists, stores } = await snoozedNews();
      expect(await lists()).toEqual(BACK);
      const at = state.now;
      item.mentionedAt = item.updatedAt = at;
      item.lastHuman = { at, knownAt: at, byMe: false, kind: 'message' };
      expect(await lists()).toEqual({ ...NOWHERE, todo: [null] });
      expect(stores.marks.all()).toEqual([]);
    });
  });

  describe('waking', () => {
    const SEEN = NOW - 2 * D;
    /** Snoozed after having been seen. News of before the visit: without a place of its own. */
    async function snoozed(until: number | null, fields: ItemFields = {}) {
      const [item, repo] = mk({ createdAt: NOW - 2.5 * D, ...fields });
      const app = start({ data: { ...EMPTY, repos: [repo], items: [item] } });
      app.stores.visit.set({ reference: NOW - D, lastRequestAt: NOW - MIN });
      app.stores.marks.seen([A], SEEN);
      await post(app, { ...onScreen(A), action: 'snooze', until });
      const marks = app.stores.marks.all();
      expect(marks).toMatchObject([{ snooze: { until }, seenAt: SEEN }]);
      app.state.now += MIN;
      return { ...app, item, marks, woken: app.state.now };
    }

    test.each([null, NOW + D])('until %s, it is back in the news, as a return', async (until) => {
      const app = await snoozed(until);
      const { status, body } = await post(app, { ids: [A], action: 'wake' });
      expect(status).toBe(200);
      expect(body.previous).toEqual(app.marks);
      const { new: news, snoozed: rest } = await app.inbox();
      expect(news).toMatchObject([{ id: A, returnedAt: app.woken, since: app.woken }]);
      expect(rest).toEqual([]);
      expect(app.stores.marks.all()).toMatchObject([
        { snooze: { until: app.woken }, seenAt: SEEN },
      ]);
    });

    test('with a list of its own, it is back there', async () => {
      const app = await snoozed(null, { assignedAt: NOW - D });
      await post(app, { ids: [A], action: 'wake' });
      const inbox = await app.inbox();
      expect(inbox.todo).toMatchObject([{ id: A, returnedAt: null }]);
      expect([...inbox.new, ...inbox.snoozed]).toEqual([]);
    });

    test.each([null, NOW + D])('until %s, undoing puts the very mark back', async (until) => {
      const app = await snoozed(until);
      const before = await app.inbox();
      const { body } = await post(app, { ids: [A], action: 'wake' });
      expect((await app.send('PUT', '/api/marks', { marks: body.previous })).status).toBe(204);
      expect(app.stores.marks.all()).toEqual(app.marks);
      expect(await app.inbox()).toEqual(before);
    });

    test('what is not snoozed any more is left alone', async () => {
      const closed = await snoozed(null);
      closed.item.state = 'closed';
      const over = await snoozed(NOW + D);
      over.state.now = NOW + 2 * D;
      const never = start({ data: twoSpaces() });
      for (const app of [closed, over, never]) {
        // The snooze that a closure ends is dropped by any request.
        await app.inbox();
        const marks = app.stores.marks.all();
        const { body } = await post(app, { ids: [A, B], action: 'wake' });
        expect(body.previous).toEqual([]);
        expect(app.stores.marks.all()).toEqual(marks);
      }
    });
  });

  test.each(['seen', 'snooze', 'undo'])('a failed %s cannot consume news', async (action) => {
    const data = twoSpaces();
    for (const item of data.items) item.assignedAt = null;
    const app = start({ data });
    const visit = { reference: NOW - 3 * D, lastRequestAt: NOW - 2 * D };
    app.stores.visit.set(visit);
    const ids = [A, B];
    const previous = action === 'undo' ? app.stores.marks.seen(ids, NOW - 2 * D) : [];
    const before = app.stores.marks.all();
    const operation = action === 'undo' ? 'DELETE' : 'INSERT';
    const row = action === 'undo' ? 'OLD' : 'NEW';
    app.db.exec(`CREATE TRIGGER fail BEFORE ${operation} ON marks WHEN ${row}.item_id = '${B}'
                 BEGIN SELECT RAISE(ROLLBACK, 'halfway'); END`);
    const result =
      action === 'undo'
        ? await app.send('PUT', '/api/marks', { marks: previous })
        : await post(app, { ...onScreen(...ids), action, until: null });
    expect(result.status).toBe(500);
    expect(app.stores.marks.all()).toEqual(before);
    expect(app.stores.visit.get()).toEqual(visit);
    app.state.now += 31 * MIN;
    expect((await app.inbox()).new).toHaveLength(2);
  });

  test('snoozing takes the items out of the list, and undoing puts them back', async () => {
    const app = start({ data: twoSpaces() });
    app.stores.marks.seen([A], NOW - 2 * D);
    const before = await app.inbox();
    const until = NOW + D;
    const { status, body } = await post(app, { ...onScreen(A, B, A), action: 'snooze', until });
    expect(status).toBe(200);
    expect(body).toEqual({
      previous: [
        { itemId: A, snooze: null, seenAt: NOW - 2 * D, hiddenAt: null },
        { itemId: B, snooze: null, seenAt: null, hiddenAt: null },
      ],
    });
    const after = await app.inbox();
    expect(after.todo).toEqual([]);
    expect(after.snoozed.map(({ id, snoozedUntil }) => [id, snoozedUntil])).toEqual([
      [A, until],
      [B, until],
    ]);
    // Never out of the stock.
    expect((await app.overview()).boxes.tickets.count).toBe(2);

    const undo = await app.send('PUT', '/api/marks', { marks: body.previous });
    expect(undo).toEqual({ status: 204, body: null });
    expect(await app.inbox()).toEqual(before);
    expect(app.stores.marks.all()).toEqual([
      { itemId: A, snooze: null, seenAt: NOW - 2 * D, hiddenAt: null },
    ]);
  });

  // Written at 11:58, snoozed at 12:00, collected at 12:03.
  test.each([null, NOW + D])(
    'until %s, a message older than the click wakes the item',
    async (until) => {
      const app = start({ data: twoSpaces() });
      const collect = (fields: ItemFields) => {
        const [item] = mk({ assignedAt: NOW - D, createdAt: NOW - D, ...fields });
        const [, ...others] = app.state.data.items;
        app.state.data = { ...app.state.data, items: [item, ...others] };
      };
      await post(app, { ...onScreen(A), action: 'snooze', until });
      app.state.now += 3 * MIN;
      expect((await app.inbox()).snoozed.map(({ id }) => id)).toEqual([A]);
      const at = NOW - 2 * MIN;
      collect({
        mentionedAt: at,
        lastHuman: { at, knownAt: app.state.now, byMe: false, kind: 'message' },
      });
      expect((await app.inbox()).snoozed).toEqual([]);
    }
  );

  test('seen takes an item out of the news', async () => {
    const at = NOW - MIN;
    const [item, repo] = mk({ createdAt: at });
    const app = start({ data: { ...EMPTY, repos: [repo], items: [item] } });
    app.stores.visit.set({ reference: NOW - D, lastRequestAt: NOW - MIN });
    expect((await app.inbox()).new.map(({ id }) => id)).toEqual([A]);
    const { body } = await post(app, { ...onScreen(A), action: 'seen' });
    expect(body).toEqual({ previous: [{ itemId: A, snooze: null, seenAt: null, hiddenAt: null }] });
    expect((await app.inbox()).new).toEqual([]);
  });

  test('an unknown item is left out, one way and the other', async () => {
    const app = start({ data: twoSpaces() });
    const ids = ['nowhere/1#1', A];
    for (const change of [{ action: 'seen' }, { action: 'snooze', until: null }]) {
      const { status, body } = await post(app, { ...onScreen(...ids), ...change });
      expect(status).toBe(200);
      expect(body.previous.map(({ itemId }) => itemId)).toEqual([A]);
    }
    const marks = ids.map((itemId) => ({ itemId, snooze: null, seenAt: NOW, hiddenAt: null }));
    expect((await app.send('PUT', '/api/marks', { marks })).status).toBe(204);
    expect(app.stores.marks.all()).toEqual([
      { itemId: A, snooze: null, seenAt: NOW, hiddenAt: null },
    ]);
  });

  // The deadline may pass between a change and its undoing.
  test('a snooze that is over can be put back', async () => {
    const app = start({ data: twoSpaces() });
    const marks = [
      { itemId: A, snooze: { at: NOW - D, until: NOW - MIN }, seenAt: null, hiddenAt: null },
    ];
    expect((await app.send('PUT', '/api/marks', { marks })).status).toBe(204);
    expect(app.stores.marks.all()).toEqual(marks);
  });

  const LONG = 'x'.repeat(300);
  const many = (count: number) => Array.from({ length: count }, (_, i) => `${i}`.padStart(300));
  const mark = { itemId: A, snooze: null, seenAt: NOW, hiddenAt: null };

  test.each<[string, string, unknown]>([
    ['the furthest date', 'POST', { ...onScreen(A), action: 'snooze', until: NOW + 366 * D }],
    ['the longest list', 'POST', { ...onScreen(...many(500)), action: 'seen' }],
    [
      'undoing the longest list',
      'PUT',
      {
        marks: many(500).map((itemId) => ({
          itemId,
          snooze: { at: NOW, until: NOW },
          seenAt: NOW,
          hiddenAt: NOW,
        })),
      },
    ],
  ])('%s is accepted', async (_, method, body) => {
    const { send } = start({ data: twoSpaces() });
    expect((await send(method, '/api/marks', body)).status).toBeLessThan(300);
  });

  test.each<[string, unknown]>([
    ['POST', { ...onScreen(A), action: 'snooze', until: NOW }],
    ['POST', { ...onScreen(A), action: 'snooze', until: NOW - D }],
    ['POST', { ...onScreen(A), action: 'snooze', until: NOW + 366 * D + 1 }],
    ['POST', { ...onScreen(A), action: 'snooze', until: NOW + 0.5 }],
    ['POST', { ...onScreen(A), action: 'snooze', until: '2026-02-01' }],
    ['POST', { ...onScreen(A), action: 'snooze' }],
    ['POST', { ...onScreen(A), action: 'forget' }],
    ['POST', onScreen(A)],
    ['POST', { ids: [A], action: 'seen' }],
    ['POST', { ids: [A], action: 'snooze', until: null }],
    ['POST', { ...onScreen(), action: 'seen' }],
    ['POST', { ids: [], action: 'wake' }],
    ['POST', { ids: Array.from({ length: 501 }, () => A), action: 'wake' }],
    ['POST', { ids: A, action: 'wake' }],
    ['POST', { ...onScreen(`${LONG}x`), action: 'seen' }],
    ['POST', { ...onScreen(...Array.from({ length: 501 }, () => A)), action: 'seen' }],
    ['POST', { items: [{ id: 1, eventAt: 0 }], shownAt: 0, action: 'seen' }],
    ['POST', { items: [{ id: A }], shownAt: 0, action: 'seen' }],
    ['POST', { items: [{ id: A, eventAt: -1 }], shownAt: 0, action: 'seen' }],
    ['POST', { items: [{ id: A, eventAt: 1.5 }], shownAt: 0, action: 'seen' }],
    ['POST', { items: [{ id: A, eventAt: 0 }], action: 'seen' }],
    ['POST', '{'],
    ['POST', 'null'],
    ['PUT', {}],
    ['PUT', { marks: [A] }],
    ['PUT', { marks: Array.from({ length: 501 }, () => mark) }],
    ['PUT', { marks: [mark, { itemId: A, snooze: null }] }],
    ['PUT', { marks: [{ ...mark, seenAt: 1.5 }] }],
    ['PUT', { marks: [{ ...mark, seenAt: -1 }] }],
    ['PUT', { marks: [{ ...mark, snooze: { at: null, until: null } }] }],
    ['PUT', { marks: [{ ...mark, itemId: `${LONG}x` }] }],
  ])('%s %j is refused, and changes nothing', async (method, body) => {
    const { stores, send } = start({ data: twoSpaces() });
    const res = await send(method, '/api/marks', body);
    expect(res).toEqual({ status: 400, body: { error: 'invalid_input' } });
    expect(stores.marks.all()).toEqual([]);
    expect(stores.visit.get().lastRequestAt).toBeNull();
  });
});

describe('the demonstration', () => {
  const demo = (DEMO = '1') => start({ env: { DEMO }, signedIn: false });

  test('needs no password, and has none to ask for', async () => {
    const { get, send, overview } = demo();
    const { body } = await get('/api/session');
    expect(body).toEqual({ state: 'open', demo: true, mode: 'demo' });
    for (const path of ['/api/setup', '/api/login', '/api/logout']) {
      expect((await send('POST', path, {})).status).toBe(404);
    }
    expect((await overview()).demo).toBe(true);
  });

  test('has the news of a day, and its own snoozes', async () => {
    const { overview, inbox } = demo();
    const { visitRef, boxes } = await overview();
    expect(visitRef).toBe(createDemo(NOW, 'normal').visit.reference);
    expect(boxes.new.count).toBeGreaterThan(0);
    expect((await inbox()).snoozed.length).toBeGreaterThan(0);
  });

  test('the inbox carries its own clock, visit and source health', async () => {
    const { state, get, overview } = demo('late');
    await overview();
    state.now += 31 * MIN;
    const { body } = await get<InboxResponse>('/api/inbox');
    expect(body.new).toHaveLength(0);
    expect(body.context).toMatchObject({ now: state.now, visitRef: NOW, demo: true });
    expect(body.context.sources).toEqual((await overview()).sources);
  });

  test('the drawer opens the news counted before a new visit starts', async () => {
    const { state, get, overview, inbox } = demo();
    const expected = (await inbox()).new;
    state.now += 31 * MIN;
    const shown = await overview('', { 'X-Background': '1' });
    expect(shown.boxes.new.count).toBeGreaterThan(0);
    const { body } = await get<Subset>(`/api/subset/new?now=${shown.now}&visit=${shown.visitRef}`);
    expect(body.items.map((row) => row.id)).toEqual(expected.map((row) => row.id));
    expect((await overview()).visitRef).toBe(NOW);
  });

  test('the drawer keeps the rows counted before a snooze ends', async () => {
    const { state, get, overview } = demo();
    state.now += 3 * D - MIN;
    const shown = await overview();
    state.now += MIN;
    const { body } = await get<Subset>(`/api/subset/todo?now=${shown.now}&visit=${shown.visitRef}`);
    expect(body.items).toHaveLength(shown.boxes.todo.count);
    expect((await overview()).boxes.todo.count).toBe(shown.boxes.todo.count + 1);
  });

  test('without a visit before this one, the drawer opens only what a snooze gave back', async () => {
    const { get, overview } = demo();
    const { now } = await overview();
    const { body } = await get<Subset>(`/api/subset/new?now=${now}`);
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.returnedAt).not.toBeNull();
  });

  test.each(['now=', 'now=soon', 'now=-1', 'now=1.5', 'now=1&visit=x', 'now=9999999999999999'])(
    'the drawer refuses %s',
    async (query) => expect((await demo().get(`/api/subset/todo?${query}`)).status).toBe(400)
  );

  test('a failing source keeps the date of its last success across days', async () => {
    const { state, overview } = demo('late');
    const before = (await overview()).sources;
    state.now += 3 * D;
    const after = (await overview()).sources;
    expect(after.find((s) => s.late)?.lastSuccessAt).toBe(NOW - 11 * D);
    expect(after.find((s) => !s.late)?.lastSuccessAt).toBe(
      before.find((s) => !s.late)!.lastSuccessAt! + 3 * D
    );
  });

  test.each([
    ['1', 0],
    ['empty', 0],
    ['late', 1],
  ])('DEMO=%s has %i late source, now and for as long as it runs', async (variant, late) => {
    const { state, overview } = demo(variant);
    const count = async () => (await overview()).sources.filter((source) => source.late).length;
    expect(await count()).toBe(late);
    for (const later of [3 * 60 * MIN, 20 * D]) {
      state.now = NOW + later;
      expect(await count()).toBe(late);
    }
  });

  test('keeps the look of the boxes, as any other look', async () => {
    const { get, send } = demo();
    expect((await send('PATCH', '/api/settings', { overview: { boxes: 'bars' } })).status).toBe(
      200
    );
    expect((await get<Settings>('/api/settings')).body.overview).toEqual({
      boxes: 'bars',
      hidden: [],
    });
  });

  test('what I snooze stays so, and can be undone', async () => {
    const { state, send, inbox } = demo();
    const before = await inbox();
    // A merge ends a snooze: what is closed can only be marked as seen.
    const open = before.new.filter(({ state }) => state === 'open');
    const ids = [...before.todo, ...before.waiting, ...open].map(({ id }) => id);
    expect(ids.length).toBeGreaterThan(20);
    const res = await send<{ previous: Mark[] }>('POST', '/api/marks', {
      ...onScreen(...ids),
      action: 'snooze',
      until: null,
    });
    expect(res.status).toBe(200);
    state.now += 3 * 60 * MIN;
    const after = await inbox();
    expect(after).toMatchObject({ todo: [], waiting: [] });
    expect(after.snoozed.map(({ id }) => id)).toEqual(expect.arrayContaining(ids));
    await send('PUT', '/api/marks', { marks: res.body.previous });
    const { todo, waiting } = await inbox();
    expect({ todo, waiting }).toEqual({ todo: before.todo, waiting: before.waiting });
  });
});

describe('a page that is out of date', () => {
  /** Yesterday's issue of a stranger: news since my last visit, and nothing asked of me yet. */
  async function drawn() {
    const [item, repo] = mk({ involvesMe: true });
    const app = start({ data: { ...EMPTY, repos: [repo], items: [item] } });
    app.stores.visit.set({ reference: NOW - 2 * D, lastRequestAt: NOW - MIN });
    const { context, new: news } = await app.inbox();
    const [row] = news;
    const post = (body: object) =>
      app.send<{ previous: Mark[] }>('POST', '/api/marks', {
        items: [{ id: row!.id, eventAt: row!.eventAt }],
        shownAt: context.now,
        ...body,
      });
    /** What the collection learns once the page is on screen. */
    function collect(fields: ItemFields) {
      const at = NOW + 5 * MIN;
      Object.assign(item, {
        updatedAt: at,
        lastHuman: { at, knownAt: at, byMe: false, kind: 'message' },
        ...fields,
      });
      app.state.now = NOW + 10 * MIN;
    }
    return { ...app, item, row: row!, context, post, collect };
  }

  test('a mention collected after the page was drawn wakes the snooze made from that page', async () => {
    const app = await drawn();
    app.collect({ mentionedAt: NOW + 5 * MIN });
    expect((await app.post({ action: 'snooze', until: null })).status).toBe(200);
    expect((await app.inbox()).todo.map(({ id }) => id)).toContain(A);
  });

  test('what arrived after the page was drawn stays new', async () => {
    const app = await drawn();
    app.collect({});
    expect((await app.post({ action: 'seen' })).status).toBe(200);
    expect((await app.inbox()).new.map(({ id }) => id)).toEqual([A]);
    expect(app.stores.marks.all()).toMatchObject([{ seenAt: app.context.now }]);
  });

  test('the client cannot date an event later than the server knows', async () => {
    const app = await drawn();
    const items = [{ id: A, eventAt: 9e15 }];
    await app.post({ action: 'snooze', until: null, items, shownAt: 9e15 });
    expect(app.stores.marks.all()).toMatchObject([{ snooze: { at: app.row.eventAt } }]);
  });

  test('nor see what has not happened yet', async () => {
    const app = await drawn();
    await app.post({ action: 'seen', shownAt: 9e15 });
    expect(app.stores.marks.all()).toMatchObject([{ seenAt: NOW }]);
  });

  test('an older page does not bring back what a newer one has seen', async () => {
    const app = await drawn();
    app.collect({});
    await app.post({ action: 'seen', shownAt: app.state.now });
    await app.post({ action: 'seen' });
    expect((await app.inbox()).new).toEqual([]);
  });
});

describe('the rules I chose', () => {
  const choose = async (app: ReturnType<typeof start>, rules: Partial<Settings['rules']>) =>
    expect((await app.send('PATCH', '/api/settings', { rules })).status).toBe(200);
  const ids = (rows: { id: string }[]) => rows.map(({ id }) => id);

  /** A fresh instance that holds these items, in a repository I follow in full and administer. */
  function holding(...fields: ItemFields[]) {
    const [, repo] = mk();
    const items = fields.map(
      (one, i) => mk({ id: `${repo.id}#${i + 1}`, number: i + 1, ...one })[0]
    );
    return start({ data: { ...EMPTY, repos: [repo], items } });
  }

  test('a delay before answering moves an item at the next reading', async () => {
    const app = holding({ createdAt: NOW - 2 * D });
    expect((await app.inbox()).todo).toEqual([]);
    await choose(app, { replyDays: 2 });
    expect(ids((await app.inbox()).todo)).toEqual([A]);
  });

  test('a shorter wait asks to nudge sooner, and the views say after how long', async () => {
    const app = holding({
      createdAt: NOW - 8 * D,
      myLastAt: NOW - 8 * D,
      lastHuman: { at: NOW - 8 * D, byMe: true, kind: 'message' },
    });
    expect((await app.overview()).boxes.nudge).toEqual({ count: 0, waiting: 1 });
    await choose(app, { nudgeDays: 7, watchDays: 30, asleepDays: 60 });
    const expected = { nudgeDays: 7, watchDays: 30, asleepDays: 60 };
    const overview = await app.overview();
    expect(overview.boxes.nudge).toEqual({ count: 1, waiting: 1 });
    expect(overview.rules).toEqual(expected);
    expect((await app.inbox()).context.rules).toEqual(expected);
  });

  test('a review asked of my team is mine only if I say so', async () => {
    const app = holding({ type: 'pr', reviewRequest: { by: 'team', at: NOW - D }, pr: pull() });
    expect((await app.inbox()).todo).toEqual([]);
    await choose(app, { teamReviews: true });
    expect(ids((await app.inbox()).todo)).toEqual([A]);
  });

  test('what I named a robot is out of the lists, until I take its name back', async () => {
    const app = holding({ assignedAt: NOW - D });
    await choose(app, { botNames: ['Stranger'] });
    expect((await app.inbox()).todo).toEqual([]);
    expect((await app.get<Subset>('/api/subset/todo')).body.items).toEqual([]);
    await choose(app, { botNames: [] });
    expect(ids((await app.inbox()).todo)).toEqual([A]);
  });

  // A wake-up is final, so it has to follow the rules I chose, not the default ones.
  describe('and the snoozes', () => {
    /** A review asked of my team after I snoozed: it counts only if team requests are mine. */
    const app = () =>
      holding({
        type: 'pr',
        createdAt: NOW - 2 * D,
        reviewRequest: { by: 'team', at: NOW - D },
        pr: pull(),
      });
    const before = {
      itemId: A,
      snooze: { at: NOW - 2 * D, until: NOW + 10 * D },
      seenAt: null,
      hiddenAt: null,
    };

    test('a new rule wakes one for good, at the next reading', async () => {
      const one = holding({
        type: 'pr',
        createdAt: NOW - 2 * D,
        pr: pull({ ci: { state: 'none', at: null } }),
      });
      await one.send('POST', '/api/marks', { action: 'snooze', ...onScreen(A), until: NOW + D });
      one.state.now += MIN;
      one.state.data.items[0]!.reviewRequest = { by: 'team', at: one.state.now };
      expect(ids((await one.inbox()).snoozed)).toEqual([A]);
      await choose(one, { teamReviews: true });
      const page = (await one.get<ReposResponse>('/api/pages/repos')).body;
      expect(page.repos).toMatchObject([{ state: 'todo' }]);
      await choose(one, { teamReviews: false });
      expect((await one.inbox()).snoozed).toEqual([]);
      expect(one.stores.marks.all()).toEqual([]);
    });

    test('one that is put back is judged by the rules of now', async () => {
      const one = app();
      await choose(one, { teamReviews: true });
      expect((await one.send('PUT', '/api/marks', { marks: [before] })).status).toBe(204);
      expect(one.stores.marks.all()).toEqual([]);
    });
  });
});
