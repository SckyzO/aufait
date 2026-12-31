import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, onTestFinished, test } from 'vitest';
import { DAY } from '../../../src/rules/reasons.ts';
import { buildView } from '../../../src/rules/view.ts';
import { createBudgets, type Budgets } from '../../../src/server/collect/budget.ts';
import { runCycle } from '../../../src/server/collect/cycle.ts';
import { createSnapshot } from '../../../src/server/collect/snapshot.ts';
import { type Db, openDatabase } from '../../../src/server/db/database.ts';
import { hostOf, tokenContext, type SourceOwner } from '../../../src/server/db/sources.ts';
import { createStores, type Stores } from '../../../src/server/db/stores.ts';
import { connectors } from '../../../src/server/forges/registry.ts';
import { createLogger } from '../../../src/server/log.ts';
import { createVault, type Vault } from '../../../src/server/secrets.ts';
import type { Snapshot } from '../../../src/shared/model.ts';
import { startFakeForge, type FakeForge } from '../../fake-forge/server.ts';
import {
  assigned,
  closed,
  comment,
  commit,
  item,
  mentioned,
  NOW,
  reopened,
  repo,
  requested,
  review,
  run,
  TOKEN,
  token,
  user,
  world,
  type World,
  type WorldItem,
} from '../../fake-forge/world.ts';
import { viewOf } from '../../rules/build.ts';
import { V0_2_0 } from '../released.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NEXT_TOKEN = 'next-token-of-ann';
const ANN = user('ann');
const BOB = user('bob');

let given: World;
let forge: FakeForge;
let db: Db;
let stores: Stores;
let snapshot: () => Snapshot;
let vault: Vault;
let budgets: Budgets;
let clock: number;
let logged: string[];

beforeEach(async () => {
  clock = NOW;
  logged = [];
  given = world({ now: () => clock });
  forge = await startFakeForge(given);
  const opened = openDatabase(':memory:');
  onTestFinished(() => opened.close());
  db = opened;
  restart();
  vault = createVault('a long secret, for the tests only', '/nowhere', log());
});
afterEach(async () => {
  await forge.close();
  expect(logged.join('\n')).not.toMatch(new RegExp(`${TOKEN}|${NEXT_TOKEN}`));
});

const log = () => createLogger('debug', (line) => void logged.push(line));

/** All that the process keeps in memory starts again, and the database stays. */
function restart() {
  stores = createStores(db);
  snapshot = createSnapshot(stores, () => clock);
  budgets = createBudgets(() => clock);
}

/** What is stored, moved to a database as 0.2.0 made it, then opened as an update does. */
function upgradeFrom020() {
  const dir = mkdtempSync(join(tmpdir(), 'aufait-'));
  const path = join(dir, 'aufait.db');
  openDatabase(path, V0_2_0).close();
  db.exec(`ATTACH '${path}' AS old;
    INSERT INTO old.sources SELECT * FROM sources;
    INSERT INTO old.owners SELECT * FROM owners;
    INSERT INTO old.repos SELECT id, source_id, listed, read_at, readable, default_ci, data FROM repos;
    INSERT INTO old.items SELECT * FROM items;
    DETACH old`);
  db = openDatabase(path);
  const upgraded = db;
  onTestFinished(() => {
    upgraded.close();
    rmSync(dir, { recursive: true });
  });
  restart();
}

const owner = (login: string, fields: Partial<SourceOwner> = {}): SourceOwner => ({
  login,
  kind: 'org',
  mode: 'all',
  ...fields,
});
function addSource(owners = [owner('acme')], as = TOKEN): string {
  const baseUrl = forge.url;
  const added = stores.sources.add({
    kind: 'github',
    name: 'Work',
    baseUrl,
    publicUrl: baseUrl,
    everyMinutes: 10,
    warnDays: 30,
    addedAt: NOW - 30 * DAY,
    owners,
    sealToken: (id) => vault.seal(as, tokenContext({ id, baseUrl })),
  });
  return added.id;
}
const source = (id = '1') => stores.sources.all().find((one) => one.id === id)!;
function replaceToken(as: string, id = '1') {
  given.tokens[NEXT_TOKEN] ??= token();
  stores.sources.setNextToken(id, vault.seal(as, tokenContext(source(id))));
}

/** One cycle, ten minutes after the last one. */
async function collect(id = '1', signal = new AbortController().signal) {
  clock += 10 * MINUTE;
  forge.requests.length = 0;
  await runCycle(id, {
    stores,
    snapshot,
    vault,
    connectors,
    budgets,
    now: () => clock,
    log: log(),
    signal,
  });
}

const id = (repo: number, number?: number) =>
  `${hostOf(forge.url)}/${repo}${number === undefined ? '' : `#${number}`}`;
const storedRepos = () => stores.forge.repos().map((one) => one.id);
const storedItems = () => stores.forge.items().map((one) => one.id);
const repoOf = (n: number) => stores.forge.repos().find((one) => one.id === id(n))!;
const itemOf = (n: number, number: number) =>
  stores.forge.items().find((one) => one.id === id(n, number))!;
const snooze = (itemId: string, until: number | null = NOW + 300 * DAY) =>
  stores.marks.snooze(new Map([[itemId, clock]]), until);
const snoozed = () =>
  stores.marks
    .all()
    .filter((m) => m.snooze !== null)
    .map((m) => m.itemId);

const inWorld = (n: number, number: number): WorldItem =>
  given.items.find((one) => one.repo === n && one.number === number)!;
/** As on the forge: something said on an item is a change of it. */
function happens(n: number, number: number, ...events: WorldItem['events']) {
  const target = inWorld(n, number);
  target.events.push(...events);
  target.updatedAt = clock;
}
const removeRepo = (n: number) => {
  given.repos = given.repos.filter((one) => one.id !== n);
  given.items = given.items.filter((one) => one.repo !== n);
};
const calls = (words: string) =>
  forge.requests.filter((r) => r.operation === words || r.path.includes(words)).length;
/** The complete readings, as `name` of the repository: one call of pull requests for each. */
function readings() {
  const names: string[] = [];
  const before = given.fault;
  given.fault = (request, variables) => {
    const first = request.operation === 'RepositoryIssues' && variables.after === null;
    if (first && (variables.states as string[]).includes('OPEN'))
      names.push(String(variables.name));
    return before(request, variables);
  };
  return names;
}

/** Closed by somebody else after a word of mine: nothing to do about it, so only "new" may show it. */
const justOver = (n: number, number: number): WorldItem =>
  item(n, number, 'issue', {
    createdAt: clock - DAY,
    updatedAt: clock - MINUTE,
    state: 'CLOSED',
    closedAt: clock - MINUTE,
    events: [comment(clock - 2 * MINUTE, ANN), closed(clock - MINUTE, BOB)],
  });

const inbox = (visitRef: number | null) =>
  buildView({
    snapshot: snapshot(),
    marks: stores.marks.all(),
    visitRef,
    options: { ...stores.settings.get().rules, now: clock },
    spaceId: null,
    weeks: 12,
    lateMinutes: 120,
    demo: false,
  }).inbox();
/** "New" for someone whose last visit ended then. */
const news = (visitRef: number) => inbox(visitRef).new.map((row) => row.id);
const todo = () => inbox(null).todo.map((row) => row.id);

describe('the first collection', () => {
  beforeEach(() => {
    given.repos = [repo(1), repo(2, { fork: true })];
    given.items = [
      item(1, 1, 'issue', { createdAt: NOW - DAY, events: [comment(NOW - HOUR, BOB)] }),
      item(1, 2, 'pr', { state: 'MERGED', closedAt: NOW - 3 * DAY }),
      item(1, 3, 'issue', { state: 'CLOSED', closedAt: NOW - 28 * 7 * DAY }),
      item(2, 1, 'issue', { assignees: ['ann'] }),
      item(2, 2, 'issue'),
    ];
  });

  test('stores all that is followed, and what involves me elsewhere', async () => {
    addSource();
    await collect();
    expect(storedItems()).toEqual([id(1, 1), id(1, 2), id(2, 1)]);
    expect(itemOf(2, 1).mine).toBe(true);
    expect(source()).toMatchObject({
      me: 'ann',
      rights: 'unverifiable',
      expiresAt: Date.UTC(2026, 11, 31),
      lastTryAt: clock,
      lastSuccessAt: clock,
      readUntil: clock,
      problem: null,
      resumeAt: null,
    });
    expect(snapshot().sources[0]?.progress).toBeNull();
  });

  test('is no news, and what is said next is', async () => {
    addSource();
    const visit = clock;
    await collect();
    expect(news(visit)).toEqual([]);
    happens(1, 1, comment(clock, user('eve')));
    await collect();
    expect(news(visit)).toEqual([id(1, 1)]);
  });

  test('two items that say the same thing twice are not read again', async () => {
    addSource();
    await collect();
    await collect();
    expect(calls('Items')).toBe(0);
    expect(calls('RepositoryIssues')).toBe(0);
  });
});

describe('what was learnt, and when', () => {
  test('a slow forge still finds an issue opened and closed between two searches', async () => {
    given.now = () => clock - HOUR;
    given.repos = [repo(1)];
    addSource([owner('acme', { mode: 'involved' })]);
    await collect();
    const at = given.now() + MINUTE;
    given.items = [
      item(1, 1, 'issue', {
        author: ANN,
        createdAt: given.now(),
        updatedAt: at,
        closedAt: at,
        state: 'CLOSED',
        events: [closed(at, BOB)],
      }),
    ];
    const visit = clock + 2 * MINUTE;
    await collect();
    expect(news(visit)).toEqual([id(1, 1)]);
  });

  test('on a slow forge an undated CI observation cannot silence the next mention', async () => {
    given.now = () => clock - HOUR;
    given.repos = [repo(1)];
    given.items = [item(1, 1, 'pr')];
    addSource();
    await collect();
    const at = itemOf(1, 1).pr!.ci.at!;
    stores.marks.snooze(new Map([[id(1, 1), at]]), clock + DAY);
    const next = given.now() + MINUTE;
    const pull = inWorld(1, 1);
    pull.events.push(comment(next, BOB), mentioned(next, ANN));
    pull.updatedAt = next;
    await collect();
    expect(snoozed()).toEqual([]);
  });

  test('a closure learnt after a visit is news even without full readings', async () => {
    given.repos = [repo(1)];
    addSource([owner('acme', { mode: 'involved' })]);
    await collect();
    const at = clock + MINUTE;
    given.items = [
      item(1, 1, 'issue', {
        author: ANN,
        createdAt: clock,
        updatedAt: at,
        state: 'CLOSED',
        closedAt: at,
        events: [closed(at, BOB)],
      }),
    ];
    await collect();
    expect(news(at + MINUTE)).toEqual([id(1, 1)]);
  });

  test('a fast forge cannot date the first reading after a later visit', async () => {
    given.repos = [repo(1)];
    given.items = [item(1, 1, 'issue', { createdAt: NOW + 12 * MINUTE })];
    addSource();
    await collect();
    expect(news(clock + MINUTE)).toEqual([]);
  });

  test('a page shown during the reading had not the act: seeing it leaves the act new', async () => {
    given.repos = [repo(1)];
    given.items = [item(1, 1, 'issue', { createdAt: NOW - DAY })];
    addSource();
    await collect();
    const visit = clock;
    happens(1, 1, comment(clock + MINUTE, BOB));
    let shownAt = 0;
    given.fault = ({ operation }) => {
      if (operation === 'Items') {
        clock += 1000;
        shownAt = clock;
        clock += 1000;
      }
      return null;
    };
    await collect();
    stores.marks.seen([id(1, 1)], shownAt);
    expect(shownAt).toBeGreaterThan(0);
    expect(news(visit)).toEqual([id(1, 1)]);
  });

  test('a new item of a repository read before is news as of when it is learnt', async () => {
    given.repos = [repo(1)];
    addSource();
    await collect();
    given.items = [item(1, 1, 'issue', { createdAt: clock })];
    await collect();
    expect(itemOf(1, 1).acts[0]).toMatchObject({ at: clock - 10 * MINUTE, knownAt: clock });
  });

  test('a newly accessible repository includes my earlier closures in the charts', async () => {
    given.repos = [repo(1), repo(2, { permission: null })];
    given.items = [justOver(2, 1)];
    addSource([owner('acme', { mode: 'involved' })]);
    clock += 7 * DAY;
    await collect();
    expect(storedItems()).toEqual([]);
    const visit = clock;
    given.repos[1]!.permission = 'ADMIN';
    await collect();
    expect(storedItems()).toEqual([id(2, 1)]);
    const view = viewOf(snapshot(), { options: { ...stores.settings.get().rules, now: clock } });
    expect(view.select('closed:1').items).toMatchObject([{ id: id(2, 1) }]);
    expect(view.repos().repos).toEqual([]);
    expect(news(visit)).toEqual([]);
  });

  test('the history of an owner added later is not news, my own items there included', async () => {
    given.repos = [repo(1), repo(2, { owner: 'globex' })];
    given.items = [
      item(2, 1, 'issue', { createdAt: NOW - DAY, events: [comment(NOW - HOUR, BOB)] }),
      item(2, 2, 'issue', {
        author: BOB,
        state: 'CLOSED',
        closedAt: NOW - HOUR,
        updatedAt: NOW - HOUR,
        events: [comment(NOW - 2 * DAY, ANN), closed(NOW - HOUR, BOB)],
      }),
    ];
    addSource();
    stores.sources.saveRun('1', { readUntil: NOW - DAY }); // only what is recent is asked for
    given.repos[1]!.permission = null;
    given.repos[1]!.private = true;
    await collect();
    expect(storedItems()).toEqual([]);

    given.repos[1]!.permission = 'ADMIN';
    stores.sources.update('1', { owners: [owner('acme'), owner('globex')] });
    stores.sources.saveRun('1', { readUntil: NOW - DAY });
    await collect();
    expect(storedItems()).toEqual([id(2, 1), id(2, 2)]);
    expect(itemOf(2, 2).mine).toBe(true);
    expect(news(NOW)).toEqual([]);
  });

  test('followed in full, a repository is history until read in full, whatever was searched', async () => {
    given.repos = [repo(1), repo(2, { owner: 'globex', permission: null })];
    given.items = [item(2, 1, 'issue', { createdAt: NOW - DAY })];
    addSource();
    await collect();
    given.repos[1]!.permission = 'ADMIN';
    stores.sources.update('1', { owners: [owner('acme'), owner('globex')] });
    const visit = clock;
    given.fault = ({ operation }, { name }) =>
      operation === 'RepositoryIssues' && name === 'widget-2' ? 'down' : null;
    await collect();
    expect(repoOf(2).readAt).toBeNull();
    given.fault = () => null;
    await collect();
    expect(storedItems()).toEqual([id(2, 1)]);
    expect(news(visit)).toEqual([]);
  });

  test('what happens in a repository still to be read in full is news all the same', async () => {
    given.repos = [repo(1), repo(2)];
    addSource();
    given.fault = ({ operation }, { name }) =>
      operation === 'RepositoryIssues' && name === 'widget-2' ? 'down' : null;
    await collect();
    const visit = clock;
    stores.visit.set({ reference: visit, lastRequestAt: visit });
    given.items = [item(2, 1, 'issue', { createdAt: visit + MINUTE })];
    await collect();
    expect(repoOf(2).readAt).toBeNull();
    expect(news(visit)).toEqual([id(2, 1)]);
  });

  test('a database of 0.2.0 turns nothing it had read back into history', async () => {
    given.repos = [repo(1)];
    given.items = [justOver(1, 1)];
    addSource([owner('acme', { mode: 'involved' })]);
    await collect();
    const visit = clock;
    upgradeFrom020();
    // Over before my visit and only found now: learnt now, so it is news.
    given.items.push(justOver(1, 2));
    await collect();
    expect(news(visit)).toEqual([id(1, 2)]);
  });

  test('in a repository now followed in full, what is said on an item I had is news', async () => {
    given.repos = [repo(1)];
    given.items = [item(1, 1, 'issue', { events: [comment(NOW - DAY, ANN)] }), item(1, 2, 'issue')];
    addSource([owner('acme', { mode: 'involved' })]);
    await collect();
    expect(storedItems()).toEqual([id(1, 1)]);
    const said = clock;
    happens(1, 1, closed(said, BOB));
    Object.assign(inWorld(1, 1), { state: 'CLOSED', closedAt: said });
    clock += 5 * MINUTE;
    const visit = clock;
    stores.forge.choose(id(1), { follow: 'full' });
    await collect();
    expect(storedItems()).toEqual([id(1, 1), id(1, 2)]);
    expect(news(visit)).toEqual([id(1, 1)]);
  });

  test('the history of a repository that the first collection could not read is not news', async () => {
    given.repos = [repo(1), repo(2)];
    given.items = [1, 2].map((n) => item(n, 1, 'issue', { createdAt: NOW - DAY }));
    addSource();
    given.fault = ({ operation }, { name }) =>
      operation === 'RepositoryIssues' && name === 'widget-2' ? 'down' : null;
    const visit = clock;
    await collect();
    expect(source().lastSuccessAt).toBe(clock);
    given.fault = () => null;
    await collect();
    expect(repoOf(2)).toMatchObject({ readable: true, readAt: clock });
    expect(news(visit)).toEqual([]);
  });
});

describe('what the token no longer reads', () => {
  beforeEach(async () => {
    given.repos = [repo(1), repo(2), repo(3)];
    given.items = [1, 2, 3].flatMap((n) => [
      item(n, 1, 'issue', { assignees: ['ann'] }),
      item(n, 2, 'pr'),
    ]);
    addSource();
    await collect();
    for (const n of [1, 2, 3]) snooze(id(n, 1));
  });

  test('an empty list without an error erases nothing, and the source says so', async () => {
    const before = { repos: stores.forge.repos(), items: stores.forge.items() };
    const { lastSuccessAt, readUntil } = source();
    given.tokens[TOKEN] = token({ state: 'pending' });
    await collect();
    await collect();
    await collect();
    expect({ repos: stores.forge.repos(), items: stores.forge.items() }).toEqual(before);
    expect(snoozed()).toHaveLength(3);
    expect(source()).toMatchObject({ problem: 'no_access', lastSuccessAt, readUntil });
  });

  test('a repository that is gone is unreadable first, then erased with its snoozes', async () => {
    removeRepo(2);
    await collect();
    expect(storedRepos()).toEqual([id(1), id(2), id(3)]);
    expect(repoOf(2).readable).toBe(false);
    expect(snoozed()).toHaveLength(3);
    expect(source()).toMatchObject({ problem: null, lastSuccessAt: clock });

    await collect();
    expect(storedRepos()).toEqual([id(1), id(3)]);
    expect(storedItems()).toEqual([id(1, 1), id(1, 2), id(3, 1), id(3, 2)]);
    expect(snoozed()).toEqual([id(1, 1), id(3, 1)]);
  });

  test('a repository that a page has hidden once comes back with all it had', async () => {
    const [hidden] = given.repos.splice(1, 1);
    await collect();
    given.repos.push(hidden!);
    await collect();
    expect(repoOf(2).readable).toBe(true);
    expect(storedItems()).toHaveLength(6);
    expect(snoozed()).toHaveLength(3);
  });

  test('a failed reading does not count as a missing listing', async () => {
    clock += 25 * HOUR;
    given.fault = ({ operation }) => (operation === 'RepositoryIssues' ? 'down' : null);
    await collect();
    expect(repoOf(1).readable).toBe(false);
    given.fault = () => null;
    const hidden = given.repos.shift()!;
    await collect();
    given.repos.push(hidden);
    await collect();
    expect(snoozed()).toContain(id(1, 1));
  });

  test('one that is followed for my items only is readable again as soon as it is listed', async () => {
    stores.forge.choose(id(2), { follow: 'mine' });
    const [hidden] = given.repos.splice(1, 1);
    await collect();
    expect(repoOf(2).readable).toBe(false);
    given.repos.push(hidden!);
    await collect();
    expect(repoOf(2).readable).toBe(true);
  });

  test('a closure during a temporary loss of one repository is caught on return', async () => {
    stores.forge.choose(id(2), { follow: 'mine' });
    const at = clock + MINUTE;
    given.items.push(
      item(2, 3, 'issue', {
        author: ANN,
        createdAt: clock,
        updatedAt: at,
        closedAt: at,
        state: 'CLOSED',
        events: [closed(at, BOB)],
      })
    );
    given.repos[1]!.permission = null;
    clock += HOUR;
    await collect();
    const visit = clock;
    given.repos[1]!.permission = 'ADMIN';
    await collect();
    expect(news(visit)).toContain(id(2, 3));
  });
});

describe('the owners of a source', () => {
  test('one that is lost keeps all it had, and the others go on', async () => {
    given.repos = [repo(1), repo(2, { owner: 'globex' })];
    given.items = [item(1, 1, 'issue'), item(2, 1, 'issue', { assignees: ['ann'] })];
    addSource([owner('acme'), owner('globex')]);
    await collect();
    snooze(id(2, 1));
    const { lastSuccessAt, readUntil } = source();

    given.tokens[TOKEN] = token({ owners: ['acme'] });
    happens(1, 1, comment(clock, BOB));
    await collect();
    await collect();
    expect(itemOf(1, 1).acts.map((act) => act.kind)).toEqual(['message']);
    expect(repoOf(2).readable).toBe(true);
    expect(storedItems()).toEqual([id(1, 1), id(2, 1)]);
    expect(snoozed()).toEqual([id(2, 1)]);
    expect(source()).toMatchObject({ problem: 'no_access', lastSuccessAt, readUntil });

    given.tokens[TOKEN] = token();
    await collect();
    expect(source()).toMatchObject({ problem: null, lastSuccessAt: clock, readUntil: clock });
  });

  test('one that is lost keeps the repository that was already missing', async () => {
    given.repos = [repo(1), repo(2), repo(3, { owner: 'globex' })];
    addSource([owner('acme'), owner('globex')]);
    await collect();
    given.repos = given.repos.filter((one) => one.id !== 2);
    await collect();
    expect(repoOf(2).readable).toBe(false);
    given.tokens[TOKEN] = token({ owners: ['globex'] });
    await collect();
    expect(storedRepos()).toEqual([id(1), id(2), id(3)]);
  });

  test('one that I remove is not lost: its repositories leave, and the source is well', async () => {
    given.repos = [repo(1), repo(2, { owner: 'globex' })];
    given.items = [item(1, 1, 'issue'), item(2, 1, 'issue')];
    addSource([owner('acme'), owner('globex')]);
    await collect();
    stores.sources.update('1', { owners: [owner('acme')] });
    await collect();
    expect(storedRepos()).toEqual([id(1), id(2)]);
    expect(source()).toMatchObject({ problem: null, lastSuccessAt: clock, readUntil: clock });
    await collect();
    expect(storedRepos()).toEqual([id(1)]);
    expect(storedItems()).toEqual([id(1, 1)]);
    expect(source()).toMatchObject({ problem: null, lastSuccessAt: clock, readUntil: clock });
  });

  test('one that never had a repository keeps the source from succeeding', async () => {
    given.repos = [repo(1)];
    addSource([owner('acme'), owner('globex')]);
    await collect();
    expect(storedRepos()).toEqual([id(1)]);
    expect(source()).toMatchObject({ problem: 'no_access', lastSuccessAt: null, readUntil: null });
  });

  test('what is private elsewhere is not erased with a token that lost an owner', async () => {
    given.repos = [repo(1), repo(2, { owner: 'globex' })];
    given.items = [item(2, 1, 'issue', { assignees: ['ann'] })];
    addSource();
    await collect();
    expect(repoOf(2)).toMatchObject({ listed: false });
    given.tokens[TOKEN] = token({ state: 'pending' });
    await collect();
    expect(storedItems()).toEqual([id(2, 1)]);
  });

  test('the kind of an owner is the one the forge gives', async () => {
    given.repos = [repo(1), repo(2, { owner: 'bob', ownerType: 'User' })];
    addSource([owner('Acme', { kind: 'user', mode: 'involved' }), owner('bob')]);
    await collect();
    expect(source().owners).toEqual([
      { login: 'Acme', kind: 'org', mode: 'involved' },
      { login: 'bob', kind: 'user', mode: 'all' },
    ]);
  });

  test('repositories of nobody I follow are not stored', async () => {
    given.repos = [repo(1), repo(2, { owner: 'globex' })];
    given.items = [item(2, 1, 'issue')];
    addSource();
    await collect();
    expect(storedRepos()).toEqual([id(1)]);
  });
});

describe('one repository that fails', () => {
  beforeEach(() => {
    given.repos = [repo(1), repo(2)];
    given.items = [item(1, 200, 'issue'), item(2, 200, 'issue')];
  });
  const allDue = () => (clock += 25 * HOUR);

  test('reopening between the open and closed pages keeps the issue and its marks', async () => {
    addSource();
    await collect();
    const issue = inWorld(1, 200);
    stores.marks.seen([id(1, 200)], clock);
    allDue();
    given.fault = ({ operation }, { states }) => {
      if (operation === 'RepositoryIssues') {
        const open = (states as string[]).includes('OPEN');
        issue.state = open ? 'CLOSED' : 'OPEN';
        issue.closedAt = open ? clock : null;
        happens(1, 200, open ? closed(clock, BOB) : reopened(clock, BOB));
      }
      return null;
    };
    await collect();
    expect(itemOf(1, 200)?.state).toBe('open');
    expect(stores.marks.all()).toHaveLength(1);
  });

  test('closing on page one cannot erase the first issue of page two', async () => {
    given.items = Array.from({ length: 51 }, (_, i) => item(1, i + 1, 'issue'));
    addSource();
    await collect();
    snooze(id(1, 51));
    allDue();
    given.fault = ({ operation }, { after }) => {
      if (operation === 'RepositoryIssues' && after) {
        Object.assign(inWorld(1, 1), { state: 'CLOSED', closedAt: clock, updatedAt: clock });
      }
      return null;
    };
    await collect();
    expect(storedItems()).toHaveLength(51);
    expect(snoozed()).toEqual([id(1, 51)]);
  });

  test('at its second page, it keeps all its items, and the others are read', async () => {
    given.items = [1, 2].flatMap((n) =>
      Array.from({ length: 60 }, (_, i) => item(n, i + 1, 'issue'))
    );
    addSource();
    await collect();
    const readAt = repoOf(1).readAt;
    given.items = given.items.filter(({ number }) => number !== 5);
    allDue();
    given.fault = ({ operation }, { name, after }) =>
      operation === 'RepositoryIssues' && name === 'widget-1' && after !== null ? 'down' : null;
    await collect();
    await collect();
    expect(repoOf(1)).toMatchObject({ readable: false, readAt });
    expect(repoOf(2)).toMatchObject({ readable: true });
    expect(storedItems()).toContain(id(1, 5));
    expect(storedItems()).not.toContain(id(2, 5));
    expect(storedItems()).toHaveLength(119);
    expect(source()).toMatchObject({ problem: null, lastSuccessAt: clock });

    given.fault = () => null;
    await collect();
    expect(repoOf(1).readable).toBe(true);
    expect(storedItems()).not.toContain(id(1, 5));
  });

  test('a refusal is about that repository, and the source is well', async () => {
    given.items[0]!.refused = ['item'];
    addSource();
    await collect();
    expect(repoOf(1).readable).toBe(false);
    expect(storedItems()).toEqual([id(2, 200)]);
    expect(source()).toMatchObject({ problem: null, lastSuccessAt: clock });
    expect(snapshot().sources[0]?.unreadableRepos).toBe(1);
  });

  test('when its branch cannot be read, it is not read further, and the source is well', async () => {
    given.repos[0]!.runs = [run('head-of-1', 'failure')];
    given.fault = ({ path }) => (path.includes('widget-1/actions/runs') ? 'down' : null);
    addSource();
    const read = readings();
    await collect();
    expect(read).toEqual(['widget-2']);
    expect(repoOf(1)).toMatchObject({ readable: false, defaultCi: null });
    expect(source()).toMatchObject({ problem: null, lastSuccessAt: clock });
  });

  test('a token refused halfway stops the readings, and what was read stays', async () => {
    given.fault = ({ operation }, { name }) => {
      if (operation === 'RepositoryPullRequests' && name === 'widget-1') {
        given.tokens[TOKEN] = token({ state: 'expired' });
      }
      return null;
    };
    addSource();
    const read = readings();
    await collect();
    expect(read).toEqual(['widget-1']);
    expect(repoOf(1)).toMatchObject({ readable: true, readAt: null });
    expect(source()).toMatchObject({
      problem: 'unauthorized',
      lastSuccessAt: null,
      readUntil: clock,
    });
  });
});

describe('a repository that moves', () => {
  test('renamed, then transferred to another owner of the source, it stays the same', async () => {
    given.repos = [repo(1), repo(2), repo(3, { owner: 'globex' })];
    given.items = [item(2, 1, 'issue', { assignees: ['ann'] })];
    addSource([owner('acme'), owner('globex')]);
    await collect();
    snooze(id(2, 1));
    Object.assign(given.repos[1]!, { name: 'gadget', formerNames: ['acme/widget-2'] });
    await collect();
    expect(repoOf(2).name).toBe('gadget');
    given.repos[1]!.owner = 'globex';
    await collect();
    expect(repoOf(2)).toMatchObject({ owner: { login: 'globex' }, readable: true });
    expect(storedRepos()).toHaveLength(3);
    expect(storedItems()).toEqual([id(2, 1)]);
    expect(snoozed()).toEqual([id(2, 1)]);
  });

  test('transferred to the owner of another source, it goes there with its snoozes', async () => {
    given.repos = [repo(1), repo(2), repo(3, { owner: 'globex' })];
    given.items = [item(2, 1, 'issue', { assignees: ['ann'] })];
    addSource();
    addSource([owner('globex')]);
    await collect('1');
    await collect('2');
    snooze(id(2, 1));
    given.repos[1]!.owner = 'globex';
    await collect('1');
    await collect('2');
    await collect('1');
    await collect('1');
    expect(repoOf(2)).toMatchObject({ sourceId: '2', readable: true });
    expect(snoozed()).toEqual([id(2, 1)]);
  });
});

test('two sources of one account count each repository once, and share one budget', async () => {
  given.repos = [
    repo(1),
    repo(2, { owner: 'globex' }),
    repo(9, { private: false, permission: null, owner: 'eve' }),
  ];
  given.items = [1, 2, 9].map((n) => item(n, 1, 'issue', { assignees: ['ann'] }));
  addSource();
  addSource([owner('globex')]);
  for (const one of ['1', '2', '1', '2']) await collect(one);
  expect(stores.forge.repos().map((one) => [one.id, one.sourceId])).toEqual([
    [id(1), '1'],
    [id(2), '2'],
    [id(9), '1'],
  ]);
  expect(storedItems()).toEqual([id(1, 1), id(2, 1), id(9, 1)]);

  const used = () => budgets.of(hostOf(forge.url), 'ann').used();
  const before = used();
  await collect('1');
  const first = forge.requests.filter((r) => r.operation).length;
  await collect('2');
  const second = forge.requests.filter((r) => r.operation).length;
  expect(first).toBeGreaterThan(0);
  expect(used().graphql.used).toBe(before.graphql.used + first + second);
  // Only the very first call of each did not know whose token it was.
  expect(budgets.of(hostOf(forge.url), '').used().rest.used).toBe(2);
});

test('a source leaves to the other one what is in its repositories', async () => {
  given.repos = [repo(1), repo(2, { owner: 'globex' })];
  addSource();
  addSource([owner('globex')]);
  await collect('1');
  await collect('2');
  given.items = [item(1, 1, 'issue', { assignees: ['ann'], createdAt: clock })];
  await collect('2');
  expect(storedItems()).toEqual([]);
  await collect('1');
  expect(storedItems()).toEqual([id(1, 1)]);
});

test('a repository taken by another source while it is read is left to it', async () => {
  given.repos = [repo(1), repo(2)];
  given.items = [item(2, 1, 'issue')];
  addSource();
  addSource([owner('globex')]);
  given.fault = ({ operation }, { name }) => {
    if (operation === 'RepositoryPullRequests' && name === 'widget-2') {
      stores.forge.saveRepos('2', [repoOf(2)]);
    }
    return null;
  };
  await collect('1');
  expect(repoOf(1).readAt).toBe(clock);
  expect(repoOf(2)).toMatchObject({ sourceId: '2', readAt: null });
  expect(storedItems()).toEqual([]);
});

test('a late check cannot overwrite the new source after a transfer', async () => {
  given.repos = [repo(1, { private: false })];
  given.items = [item(1, 1, 'pr')];
  addSource();
  addSource([owner('globex')]);
  await collect();
  given.fault = ({ operation }) => {
    if (operation === 'Checks') {
      stores.forge.saveRepos('2', [{ ...repoOf(1), owner: owner('globex') }]);
      stores.forge.saveChecks([
        { id: id(1, 1), head: 'new', ci: { state: 'failure', at: clock }, conflictSince: null },
      ]);
    }
    return null;
  };
  await collect();
  expect(itemOf(1, 1).pr?.head).toBe('new');
});

test.each(['down', null] as const)('late branch result: %s', async (fault) => {
  given.repos = [repo(1, { private: false })];
  addSource();
  addSource([owner('globex')]);
  given.fault = ({ path }) => {
    if (!path.includes('/actions/runs')) return null;
    stores.forge.saveRepos('2', [{ ...repoOf(1), owner: owner('globex') }]);
    stores.forge.saveBranchCi(id(1), { state: 'failure', at: clock });
    return fault;
  };
  await collect();
  expect(repoOf(1)).toMatchObject({ readable: true, defaultCi: { state: 'failure' } });
});

test.each(['Branches', 'Items'])('a source removed during %s stays removed', async (step) => {
  given.repos = [repo(1)];
  given.items = [item(1, 1, 'issue', { author: ANN })];
  addSource();
  given.fault = ({ operation }) => {
    if (operation === step) stores.sources.remove('1');
    return null;
  };
  await collect();
  expect(storedRepos()).toEqual([]);
});

test('narrowing the scope drops waits on other people’s pull requests', async () => {
  given.repos = [repo(1)];
  const ask = requested(NOW - HOUR, ANN, user('eve'));
  given.items = [
    item(1, 1, 'pr', { reviewers: [user('eve')], events: [ask] }),
    item(1, 2, 'issue', { assignees: ['ann'] }),
  ];
  addSource();
  await collect();
  expect(inbox(null).waiting.map((row) => row.id)).toEqual([id(1, 1)]);
  stores.forge.choose(id(1), { follow: 'mine' });
  expect(inbox(null).waiting).toEqual([]);
  expect(todo()).toEqual([id(1, 2)]);
});

test('what others say in a repository I do not follow is not stored', async () => {
  given.repos = [repo(1, { createdAt: NOW - DAY }), repo(2)];
  addSource([owner('acme', { mode: 'involved' })]);
  await collect();
  given.items = [1, 2].map((n) => item(n, 1, 'issue', { createdAt: clock }));
  await collect();
  expect(storedItems()).toEqual([id(1, 1)]);
});

describe('the next token', () => {
  beforeEach(async () => {
    given.repos = [repo(1), repo(2), repo(3)];
    given.items = [item(1, 1, 'issue', { assignees: ['ann'] })];
    addSource();
    await collect();
    snooze(id(1, 1));
    given.tokens[NEXT_TOKEN] = token({ state: 'pending', expiresAt: '2027-06-01 00:00:00 UTC' });
    replaceToken(NEXT_TOKEN);
  });
  const inPlace = () => vault.open(source().token, tokenContext(source()));

  test('waits as long as it reads less, then takes the place without losing anything', async () => {
    await collect();
    expect(inPlace()).toBe(TOKEN);
    expect(source()).toMatchObject({ nextMissing: 3, problem: null, lastSuccessAt: clock });

    given.tokens[NEXT_TOKEN]!.state = 'valid';
    await collect();
    expect(inPlace()).toBe(NEXT_TOKEN);
    expect(source()).toMatchObject({
      nextToken: null,
      nextMissing: null,
      problem: null,
      expiresAt: Date.UTC(2027, 5, 1),
    });
    expect(storedRepos()).toHaveLength(3);
    expect(snoozed()).toEqual([id(1, 1)]);
  });

  test('the one in place expires first: the data stay, until the next one is approved', async () => {
    given.tokens[TOKEN] = token({ state: 'expired' });
    await collect();
    expect(source()).toMatchObject({ problem: 'unauthorized', nextMissing: 3 });
    expect(storedRepos()).toHaveLength(3);
    given.tokens[NEXT_TOKEN]!.state = 'valid';
    await collect();
    expect(source()).toMatchObject({ problem: null, lastSuccessAt: clock });
    expect(snoozed()).toEqual([id(1, 1)]);
  });

  test('takes the place of one that can no longer be opened', async () => {
    given.tokens[NEXT_TOKEN]!.state = 'valid';
    const { nextToken } = source();
    stores.sources.setToken('1', new Uint8Array(40));
    stores.sources.setNextToken('1', nextToken);
    await collect();
    expect(inPlace()).toBe(NEXT_TOKEN);
    expect(source().problem).toBeNull();
  });

  test('of another account, it never takes the place', async () => {
    given.tokens[NEXT_TOKEN] = token({ login: 'eve' });
    await collect();
    expect(inPlace()).toBe(TOKEN);
    expect(source()).toMatchObject({ me: 'ann', problem: null, lastSuccessAt: clock });
    expect(source().nextToken).not.toBeNull();
  });

  test.each(['expired', 'unreadable'])('that is %s does not stop the cycle', async (how) => {
    if (how === 'expired') given.tokens[NEXT_TOKEN] = token({ state: 'expired' });
    else stores.sources.setNextToken('1', new Uint8Array(40));
    await collect();
    expect(inPlace()).toBe(TOKEN);
    expect(source()).toMatchObject({ problem: null, lastSuccessAt: clock });
    expect(source().nextToken).not.toBeNull();
  });

  test('that reads nothing at all waits, even if nothing I follow is missing', async () => {
    for (const n of [1, 2, 3]) stores.forge.choose(id(n), { follow: 'hidden' });
    await collect();
    expect(inPlace()).toBe(TOKEN);
  });

  test('replaced while it was tried, it gives its place to nobody', async () => {
    given.tokens[NEXT_TOKEN]!.state = 'valid';
    given.tokens['another-token'] = token({ state: 'pending' });
    given.fault = ({ path }) => {
      if (path.includes('/user/repos')) {
        given.fault = () => null;
        replaceToken('another-token');
      }
      return null;
    };
    await collect();
    expect(inPlace()).toBe(TOKEN);
    expect(source().nextToken).not.toBeNull();
  });
});

test('a token that cannot be opened is said to be so, and nothing else moves', async () => {
  given.repos = [repo(1)];
  given.items = [item(1, 1, 'issue')];
  addSource();
  await collect();
  const { lastSuccessAt, readUntil } = source();
  stores.sources.setToken('1', new Uint8Array(40));
  await collect();
  expect(forge.requests).toEqual([]);
  expect(source()).toMatchObject({ problem: 'token_unreadable', lastSuccessAt, readUntil });
  expect(storedItems()).toEqual([id(1, 1)]);
});

test('what changed is asked for since the last time all of it was known, and a little before', async () => {
  given.repos = [repo(1), repo(2, { owner: 'globex' })];
  addSource([owner('acme'), owner('globex')]);
  /** Since when each question was asked. */
  const since = () => {
    const asked = forge.requests.flatMap(({ path }) => {
      const words = new URL(path, forge.url).searchParams.get('q') ?? '';
      const [, about, from] = /(involves:@me|org:\w+) updated:>=(\S+)/.exec(words) ?? [];
      return about && from ? [[about, Date.parse(from)]] : [];
    });
    return Object.fromEntries(asked);
  };
  await collect();
  const first = clock;
  expect(since()).toEqual({ 'involves:@me': first - 27 * 7 * DAY });

  await collect();
  const from = first - 15 * MINUTE;
  expect(since()).toEqual({ 'involves:@me': from, 'org:acme': from, 'org:globex': from });
  await collect();
  expect(since()['org:acme']).toBe(from + 10 * MINUTE);

  // An owner is lost for three days: the date of the last success stays, and the others are not
  // asked for three days each time.
  const last = clock;
  given.tokens[TOKEN] = token({ owners: ['acme'] });
  clock += 3 * DAY;
  await collect();
  const readAgain = clock;
  await collect();
  expect(since()).toEqual({
    'involves:@me': last - 15 * MINUTE,
    'org:acme': readAgain - 15 * MINUTE,
  });
});

describe('one item', () => {
  beforeEach(async () => {
    given.repos = [repo(1), repo(9, { owner: 'eve', private: false, permission: null })];
    given.items = [
      item(1, 1, 'issue', { assignees: ['ann'] }),
      item(1, 2, 'issue'),
      item(9, 1, 'issue', { assignees: ['ann'] }),
    ];
    addSource();
    await collect();
  });

  test('changed by somebody else, it is the only one read', async () => {
    happens(1, 2, comment(clock, BOB));
    const asked: unknown[] = [];
    given.fault = ({ operation }, { ids }) => {
      if (operation === 'Items') asked.push(ids);
      return null;
    };
    await collect();
    expect(asked).toEqual([['I_1_2']]);
    expect(itemOf(1, 2).acts.at(-1)?.kind).toBe('message');
  });

  test('a conversion between searches keeps the new node at the same number', async () => {
    const issue = inWorld(1, 1);
    snooze(id(1, 1));
    happens(1, 1, comment(clock, BOB));
    given.fault = ({ path }) => {
      const q = new URL(path, forge.url).searchParams.get('q');
      if (q === 'is:open is:pull-request involves:@me') issue.type = 'pr';
      return null;
    };
    await collect();
    expect(itemOf(1, 1)?.type).toBe('pr');
    expect(snoozed()).toContain(id(1, 1));
  });

  test('closed and opened again between two readings, its snooze is over', async () => {
    snooze(id(1, 1));
    snooze(id(1, 2));
    clock += MINUTE;
    happens(1, 1, closed(clock, BOB), reopened(clock + 1000, BOB));
    happens(1, 2, comment(clock, BOB));
    await collect();
    expect(itemOf(1, 1).state).toBe('open');
    expect(snoozed()).toEqual([id(1, 2)]);
  });

  test('closed and opened again long ago, its snooze holds', async () => {
    happens(1, 2, closed(clock - HOUR, BOB), reopened(clock - HOUR + 1000, BOB));
    await collect();
    snooze(id(1, 2));
    happens(1, 2, comment(clock + 1000, BOB));
    await collect();
    expect(snoozed()).toEqual([id(1, 2)]);
  });

  test('closed, its snooze is over', async () => {
    snooze(id(1, 1));
    happens(1, 1, closed(clock, ANN));
    Object.assign(inWorld(1, 1), { state: 'CLOSED', closedAt: clock });
    await collect();
    expect(snoozed()).toEqual([]);
  });

  test('a repository is outside as long as something involves me there', async () => {
    expect(repoOf(9)).toMatchObject({ listed: false, sourceId: '1' });
    given.items.pop();
    await collect();
    expect(storedRepos()).toEqual([id(1)]);
  });

  test('a public project made private keeps its items until access returns', async () => {
    snooze(id(9, 1));
    given.repos[1]!.private = true;
    await collect();
    expect(storedItems()).toContain(id(9, 1));
    expect(repoOf(9).readable).toBe(false);
    given.repos[1]!.private = false;
    await collect();
    expect(repoOf(9).readable).toBe(true);
    expect(snoozed()).toContain(id(9, 1));
  });

  test('access lost after listing does not delete a private issue', async () => {
    given.repos.push(repo(2));
    given.fault = ({ operation }) => {
      if (operation === 'Branches') given.repos[0]!.permission = null;
      return null;
    };
    await collect();
    expect(storedItems()).toContain(id(1, 1));
    expect(repoOf(1).readable).toBe(false);
  });

  test('gone, it is erased; refused to the token, it is left as it is', async () => {
    given.items.push(item(1, 3, 'issue', { assignees: ['ann'] }));
    await collect();
    snooze(id(1, 1));
    snooze(id(1, 3));
    given.items = given.items.filter((one) => one.number !== 1 || one.repo !== 1);
    Object.assign(inWorld(1, 3), { assignees: [], refused: ['item'], updatedAt: clock });
    const before = itemOf(1, 3);
    await collect();
    expect(storedItems()).not.toContain(id(1, 1));
    expect(itemOf(1, 3)).toEqual(before);
    expect(snoozed()).toEqual([id(1, 3)]);
    expect(source()).toMatchObject({ problem: null, lastSuccessAt: clock });
  });

  test('that no longer involves me is read once more, and not at each cycle', async () => {
    inWorld(1, 1).assignees = [];
    await collect();
    expect(calls('Items')).toBe(1);
    expect(itemOf(1, 1)).toMatchObject({ mine: false, assignedAt: null });
    await collect();
    expect(calls('Items')).toBe(0);
  });

  test('that involves me without having changed is known to', async () => {
    // Created during the cycle: found by the complete reading, after what involves me was asked.
    given.repos.push(repo(2));
    given.fault = ({ operation }) => {
      if (operation === 'RepositoryIssues') {
        given.fault = () => null;
        given.items.push(item(2, 1, 'issue', { author: ANN, createdAt: clock }));
      }
      return null;
    };
    await collect();
    expect(itemOf(2, 1).mine).toBe(false);
    await collect();
    expect(calls('Items')).toBe(0);
    expect(itemOf(2, 1).mine).toBe(true);
  });

  test('a mention indexed after a same-second edit is read and retried after refusal', async () => {
    const issue = inWorld(1, 2);
    issue.updatedAt = clock + 10 * MINUTE;
    await collect();
    issue.events.push(comment(clock, BOB), mentioned(clock, ANN));
    issue.refused = ['item'];
    await collect();
    expect(itemOf(1, 2).mine).toBe(false);
    issue.refused = [];
    await collect();
    expect(itemOf(1, 2).mentionedAt).toBe(issue.updatedAt);
  });

  test('an issue mentioned in the second of its last read is not just flagged mine', async () => {
    const issue = inWorld(1, 2);
    issue.updatedAt = clock + 10 * MINUTE;
    await collect();
    issue.events.push(comment(clock, BOB), mentioned(clock, ANN));
    await collect();
    expect(itemOf(1, 2).mentionedAt).toBe(issue.updatedAt);
  });
});

describe('what is long to read', () => {
  /** What each reading of items asks for, in order. */
  function batches(before: (n: number) => ReturnType<World['fault']> | void = () => {}) {
    const asked: string[][] = [];
    given.fault = ({ operation }, { ids }) => {
      if (operation !== 'Items') return null;
      asked.push(ids as string[]);
      return before(asked.length) ?? null;
    };
    return asked;
  }
  /** Mine and open, in a repository of which nothing else is read. The first one is the newest. */
  const issues = (count: number) =>
    Array.from({ length: count }, (_, n) =>
      item(1, n + 1, 'issue', {
        assignees: ['ann'],
        createdAt: NOW - DAY - n * MINUTE,
        events: [comment(NOW - HOUR, BOB)],
      })
    );
  /** Closed by somebody else after a word of mine: it would be news, had I been there before. */
  const over = (one: WorldItem): WorldItem => ({
    ...one,
    state: 'CLOSED',
    closedAt: NOW - HOUR,
    updatedAt: NOW - HOUR,
    events: [comment(NOW - 2 * HOUR, ANN), closed(NOW - HOUR, BOB)],
  });
  const involved = () => addSource([owner('acme', { mode: 'involved' })]);

  test('two thousand items show from the first answer on, what is open first', async () => {
    given.repos = [repo(1), repo(2)];
    given.items = Array.from({ length: 2000 }, (_, n) =>
      item((n % 2) + 1, n + 1, 'issue', {
        assignees: ['ann'],
        createdAt: NOW - DAY - n * MINUTE,
        ...(n % 4 === 0 && { state: 'CLOSED', closedAt: NOW - HOUR }),
      })
    );
    involved();
    const before: string[] = [];
    let shown: string[] = [];
    given.fault = ({ operation, path }) => {
      clock += 3000; // or the searches of a minute would be spent
      if (shown.length === 0) shown = snapshot().items.map(({ state }) => state);
      if (shown.length === 0) before.push(operation ?? path);
      return null;
    };
    await collect();
    expect(before.filter((name) => name === 'Items')).toHaveLength(1);
    expect(shown).toEqual(Array.from({ length: 25 }, () => 'open'));
    expect(calls('Items')).toBe(80);
    expect(storedItems()).toHaveLength(2000);
  });

  test('a first collection is no news at any moment of it', async () => {
    given.repos = [repo(1), repo(2), repo(9, { owner: 'eve', private: false, permission: null })];
    given.items = issues(90).map((one, n) => over({ ...one, repo: [1, 2, 9][n % 3]! }));
    addSource([owner('acme')]);
    stores.forge.choose(id(2), { follow: 'mine' });
    const visit = clock;
    const seen: number[] = [];
    given.fault = () => {
      expect(news(visit)).toEqual([]);
      seen.push(stores.forge.items().length);
      return null;
    };
    await collect();
    expect(new Set(seen)).toEqual(new Set([0, 25, 50, 75, 90]));
    expect(news(visit)).toEqual([]);
  });

  test.each(['stopped', 'down'] as const)(
    'a first collection that is %s halfway goes on where it was',
    async (how) => {
      given.repos = [repo(1)];
      given.items = issues(60).map((one, n) => (n < 30 ? one : over(one)));
      involved();
      const visit = clock;
      const reason = new Error('stopping');
      const controller = new AbortController();
      const first = batches((n) => {
        if (n < 2) return null;
        if (how === 'down') return 'down';
        controller.abort(reason);
        return 'slow';
      });
      const cycle = collect('1', controller.signal);
      if (how === 'stopped') await expect(cycle).rejects.toBe(reason);
      else await cycle;
      expect(storedItems()).toHaveLength(25);
      expect(source()).toMatchObject({ readUntil: null, lastSuccessAt: null });
      expect(news(visit)).toEqual([]);

      const [changed] = first[0]!;
      const next = batches();
      given.items.find(({ number }) => `I_1_${number}` === changed)!.updatedAt = clock;
      await collect();
      const read = new Set(first[0]);
      expect(next.flat().filter((ref) => read.has(ref))).toEqual([changed]);
      expect(next.flat()).toHaveLength(36);
      expect(storedItems()).toHaveLength(60);
      expect(source()).toMatchObject({ readUntil: clock, lastSuccessAt: clock });
      expect(news(visit)).toEqual([]);
    }
  );

  describe('the first reading of an owner added to a source that is read', () => {
    const involved = (login: string) => owner(login, { mode: 'involved' });

    /** acme is read, then globex is added, where 60 issues were already over. */
    async function ownerAdded() {
      given.repos = [repo(1), repo(2, { owner: 'globex', permission: null })];
      addSource([involved('acme')]);
      await collect();
      given.items = Array.from({ length: 60 }, (_, n) => justOver(2, n + 1));
      given.repos[1]!.permission = 'ADMIN';
      stores.sources.update('1', { owners: [involved('acme'), involved('globex')] });
      return clock; // my last visit: all that these issues say is older
    }

    test.each(['down', 'stopped'] as const)(
      'that is %s halfway tells no news, of what it had not read either',
      async (how) => {
        const visit = await ownerAdded();
        const reason = new Error('stopping');
        const controller = new AbortController();
        batches((n) => {
          if (n < 2) return null;
          if (how === 'down') return 'down';
          controller.abort(reason);
          return 'slow';
        });
        const cycle = collect('1', controller.signal);
        if (how === 'stopped') await expect(cycle).rejects.toBe(reason);
        else await cycle;
        expect(storedItems()).toHaveLength(25);
        if (how === 'stopped') restart();
        given.fault = () => null;
        await collect();
        expect(storedItems()).toHaveLength(60);
        expect(news(visit)).toEqual([]);
      }
    );

    test('halfway, what is said next on an item already read is news', async () => {
      const visit = await ownerAdded();
      const asked = batches((n) => (n < 2 ? null : 'down'));
      await collect();
      const read = Number(asked[0]![0]!.split('_')[2]);
      given.fault = () => null;
      happens(2, read, comment(clock, user('eve')));
      await collect();
      expect(news(visit)).toEqual([id(2, read)]);
    });
  });

  test('a failure halfway erases nothing, not even what an answer said was gone', async () => {
    given.repos = [repo(1)];
    given.items = issues(60);
    involved();
    await collect();
    const { readUntil } = source();
    for (const { number } of given.items) happens(1, number, comment(clock, BOB));
    // Gone since the search found them, one in each of two answers.
    const gone = new Set<number>();
    const remove = (ids: string[]) => {
      gone.add(Number(ids[0]!.split('_')[2]));
      given.items = given.items.filter(({ number }) => !gone.has(number));
    };
    // It lasts: a page that fails once is read again in halves.
    const asked = batches((n) => {
      if (n >= 3) return 'down';
      remove(asked[n - 1]!);
      return null;
    });
    await collect();
    expect(gone.size).toBe(2);
    expect(storedItems()).toHaveLength(60);
    expect(source()).toMatchObject({ problem: 'forge_error', readUntil });

    given.fault = () => null;
    await collect();
    expect(storedItems()).toHaveLength(58);
    expect(calls('Access')).toBe(1);
  });

  test('a page too heavy in the middle of a batch loses no item, and reads none twice', async () => {
    given.repos = [repo(1)];
    given.items = issues(60);
    involved();
    // Only the answer that holds these two together is too heavy.
    const asked = batches((n) =>
      asked[n - 1]!.includes('I_1_30') && asked[n - 1]!.includes('I_1_43') ? 'down' : null
    );
    await collect();
    expect(asked.map((refs) => refs.length)).toEqual([25, 25, 12, 12, 1, 10]);
    // But for the answer that failed, each one once, in the same order.
    expect(asked.toSpliced(1, 1).flat()).toEqual(issues(60).map(({ number }) => `I_1_${number}`));
    expect(storedItems()).toHaveLength(60);
    expect(source()).toMatchObject({ problem: null, readUntil: clock });
  });

  test('a conversion found under both references keeps its snooze, however far apart', async () => {
    given.repos = [repo(1)];
    given.items = issues(60);
    involved();
    await collect();
    snooze(id(1, 1));
    for (const { number } of given.items) happens(1, number, comment(clock - 20 * MINUTE, BOB));
    let last = 0;
    given.fault = ({ operation, path }, { ids }) => {
      const q = new URL(path, forge.url).searchParams.get('q');
      if (q === 'is:open is:pull-request involves:@me') inWorld(1, 1).type = 'pr';
      if (operation === 'Items') {
        last++;
        const refs = ids as string[];
        if (refs.includes('I_1_1')) expect(last).toBe(1);
        if (refs.includes('PR_1_1')) expect(last).toBe(3);
      }
      return null;
    };
    await collect();
    expect(last).toBe(3);
    expect(itemOf(1, 1).type).toBe('pr');
    expect(snoozed()).toEqual([id(1, 1)]);
  });
});

test('a hidden repository is not read, and keeps its items and their snoozes', async () => {
  given.repos = [repo(1), repo(2)];
  given.items = [
    item(1, 1, 'issue', { assignees: ['ann'] }),
    item(1, 2, 'pr', { assignees: ['ann'] }),
  ];
  addSource();
  await collect();
  snooze(id(1, 1));
  stores.forge.choose(id(1), { follow: 'hidden' });
  const before = stores.forge.items();
  happens(1, 1, comment(clock, BOB));
  inWorld(1, 2).assignees = [];
  given.repos[0]!.runs = [run('head-of-1', 'failure')];
  clock += 25 * HOUR;
  const read = readings();
  await collect();
  expect(read).toEqual(['widget-2']);
  for (const words of ['Items', 'Checks', 'widget-1']) expect(calls(words)).toBe(0);
  expect(stores.forge.items()).toEqual(before);
  expect(snoozed()).toEqual([id(1, 1)]);
});

test('a repository shown again is read in full at the next cycle', async () => {
  given.repos = [repo(1), repo(2)];
  given.items = [item(1, 1, 'issue', { createdAt: NOW - DAY })];
  addSource();
  await collect();
  stores.forge.choose(id(1), { follow: 'hidden' });
  given.items.push(item(1, 2, 'issue', { createdAt: clock }));
  happens(1, 1, comment(clock, BOB));
  await collect();
  const visit = clock;
  clock += HOUR;
  stores.forge.choose(id(1), { follow: 'auto' });
  // Until then, what it had is shown as it was, and not as a first collection.
  expect(snapshot().items.map((one) => one.id)).toEqual([id(1, 1)]);
  expect(snapshot().sources[0]?.progress).toBeNull();

  const read = readings();
  await collect();
  expect(read).toEqual(['widget-1']);
  expect(storedItems()).toEqual([id(1, 1), id(1, 2)]);
  // What was said on an item I had is news, as always. The history of the other is not.
  expect(news(visit)).toEqual([id(1, 1)]);

  happens(1, 2, comment(clock, BOB));
  await collect();
  expect(read).toEqual(['widget-1']);
  expect(news(visit).sort()).toEqual([id(1, 1), id(1, 2)]);
});

describe('the state of a pull request', () => {
  beforeEach(async () => {
    given.repos = [repo(1)];
    given.items = [item(1, 1, 'pr')];
    addSource();
    await collect();
  });
  const pr = () => itemOf(1, 1).pr!;

  test('a force push after search cannot pair a new head with old commits and approvals', async () => {
    const pull = inWorld(1, 1);
    happens(1, 1, commit(clock, 'bob'), review(clock, ANN, 'APPROVED'));
    await collect();
    given.fault = ({ operation }) => {
      if (operation === 'Checks') {
        pull.head = 'rewritten';
        pull.events = [review(clock - 10 * MINUTE, ANN, 'DISMISSED')];
        happens(1, 1, commit(clock, 'eve'));
      }
      return null;
    };
    await collect();
    expect(pr()).toMatchObject({ head: 'rewritten', approvedAt: null });
    expect(itemOf(1, 1).acts.at(-1)?.by.login).toBe('eve');
  });

  test('changes requested in private wait for me until I push, which is read once', async () => {
    inWorld(1, 1).author = ANN;
    happens(1, 1, commit(clock - HOUR, 'ann'), review(clock, BOB, 'CHANGES_REQUESTED'));
    await collect();
    expect(todo()).toEqual([id(1, 1)]);
    happens(1, 1, commit(clock + MINUTE, 'ann'));
    await collect();
    expect(todo()).toEqual([]);
    expect(calls('/pulls/1/commits')).toBe(1);
    await collect();
    expect(calls('/pulls/1/commits')).toBe(0);
  });

  test('the first conflict on a rewritten head gets its own date after UNKNOWN', async () => {
    const pull = inWorld(1, 1);
    pull.mergeable = 'CONFLICTING';
    await collect();
    snooze(id(1, 1));
    Object.assign(pull, { head: 'rewritten', mergeable: 'UNKNOWN', updatedAt: clock });
    await collect();
    pull.mergeable = 'CONFLICTING';
    await collect();
    expect(pr().conflictSince).toBe(clock);
  });

  test('joining and leaving a requested team changes no timestamp on the pull', async () => {
    const pull = inWorld(1, 1);
    pull.reviewers = [null];
    happens(1, 1, comment(clock, ANN), requested(clock, BOB, null));
    await collect();
    pull.myTeam = true;
    await collect();
    expect(itemOf(1, 1).reviewRequest?.by).toBe('team');
    pull.myTeam = false;
    await collect();
    expect(itemOf(1, 1).reviewRequest).toBeNull();
  });

  test('a direct request in the same second is found while I am still involved', async () => {
    const pull = inWorld(1, 1);
    pull.updatedAt = clock + 10 * MINUTE;
    pull.events.push(comment(clock, ANN));
    given.fault = ({ operation }) => {
      if (operation === 'Checks') {
        pull.reviewers = [ANN];
        pull.events.push(requested(pull.updatedAt, BOB, ANN));
      }
      return null;
    };
    await collect();
    given.fault = () => null;
    await collect();
    expect(itemOf(1, 1).reviewRequest?.by).toBe('me');
  });

  test('a request withdrawn after search is not a team request', async () => {
    const pull = inWorld(1, 1);
    pull.reviewers = [ANN];
    happens(1, 1, requested(clock, BOB, ANN));
    given.fault = ({ path }) => {
      if (path.includes('user-review-requested')) pull.reviewers = [];
      return null;
    };
    await collect();
    expect(itemOf(1, 1).reviewRequest).toBeNull();
  });

  test('is dated from when it was first seen, for a commit', async () => {
    given.repos[0]!.runs = [run('head-1-1', 'failure')];
    await collect();
    const seen = clock;
    expect(pr().ci).toEqual({ state: 'failure', at: seen });
    await collect();
    expect(pr().ci).toEqual({ state: 'failure', at: seen });

    given.repos[0]!.runs.push(run('other', 'failure'));
    inWorld(1, 1).head = 'other';
    await collect();
    expect(pr()).toMatchObject({ head: 'other', ci: { state: 'failure', at: clock } });
  });

  test('is not dated later than what the cycle has not seen yet', async () => {
    given.repos[0]!.runs = [run('head-1-1', 'failure')];
    given.fault = ({ operation }) => {
      if (operation === 'Checks') clock += MINUTE;
      return null;
    };
    const start = clock + 10 * MINUTE;
    await collect();
    expect(clock).toBeGreaterThan(start);
    expect(pr().ci.at).toBe(start);
  });

  test('a conflict too, and the forge saying nothing yet changes nothing', async () => {
    inWorld(1, 1).mergeable = 'CONFLICTING';
    await collect();
    const seen = clock;
    expect(pr().conflictSince).toBe(seen);
    for (const mergeable of ['CONFLICTING', 'UNKNOWN'] as const) {
      inWorld(1, 1).mergeable = mergeable;
      await collect();
      expect(pr().conflictSince).toBe(seen);
    }
    inWorld(1, 1).mergeable = 'MERGEABLE';
    await collect();
    expect(pr().conflictSince).toBeNull();
  });

  test('a complete reading keeps these dates', async () => {
    given.repos[0]!.runs = [run('head-1-1', 'failure')];
    inWorld(1, 1).mergeable = 'CONFLICTING';
    await collect();
    const before = pr();
    clock += 25 * HOUR;
    const read = readings();
    await collect();
    expect(read).toEqual(['widget-1']);
    expect(pr()).toEqual(before);
  });
});

describe('the state of the default branch', () => {
  beforeEach(() => {
    given.tokens[TOKEN] = token({ contents: true });
  });
  const ci = () => {
    const { state, at } = repoOf(1).defaultCi!;
    return { state, at };
  };
  beforeEach(() => {
    given.repos = [repo(1)];
    addSource();
  });

  test('a refused branch is unknown, not an empty repository', async () => {
    given.repos[0]!.refused = ['repository'];
    await collect();
    expect(snapshot().repos[0]?.defaultCi.state).toBe('unknown');
  });

  test('an interrupted change of branch cannot show the previous green result', async () => {
    const project = given.repos[0]!;
    project.runs = [run('head-of-1', 'success')];
    await collect();
    project.branch!.head = 'next';
    given.fault = ({ path }) => (path.includes('/search/') ? 'down' : null);
    await collect();
    expect(snapshot().repos[0]?.defaultCi.state).toBe('unknown');
  });

  test('a green commit with Actions refused is unknown and checked again', async () => {
    const project = given.repos[0]!;
    project.runs = [run('head-of-1', 'success'), run('old', 'failure', { workflow: 2 })];
    project.actions = 'refused';
    await collect();
    expect(ci().state).toBe('unknown');
    project.actions = 'readable';
    await collect();
    expect(ci().state).toBe('failure');
  });

  describe('with Actions refused everywhere', () => {
    const states = () => new Set(snapshot().repos.map(({ defaultCi }) => defaultCi.state));
    const asked = () =>
      forge.requests.flatMap(({ path }) => /([^/]+)\/actions\/runs/.exec(path)?.[1] ?? []);
    beforeEach(async () => {
      given.repos = Array.from({ length: 60 }, (_, n) => repo(n + 1));
      for (const one of given.repos) {
        one.runs = [run(one.branch!.head, 'success')];
        one.actions = 'refused';
      }
      await collect();
      expect(asked()).toHaveLength(60);
      expect(states()).toEqual(new Set(['unknown']));
    });

    test('an hour costs one call for each cycle, and not for each repository', async () => {
      const rest: number[] = [];
      for (let n = 0; n < 6; n++) {
        await collect();
        expect(asked()).toHaveLength(1);
        // Searches have an allowance of their own.
        const counted = forge.requests.filter((r) => !r.operation && !r.path.includes('/search/'));
        rest.push(counted.length);
      }
      expect(rest).toEqual([3, 3, 3, 3, 3, 3]); // who I am, the repositories, and this one
    });

    test('all are right at the first cycle after the permission is given', async () => {
      await collect();
      for (const one of given.repos) one.actions = 'readable';
      await collect();
      expect(states()).toEqual(new Set(['success']));
    });

    test('one that stays refused delays the others until their daily reading', async () => {
      for (const one of given.repos.slice(1)) one.actions = 'readable';
      await collect();
      expect(states()).toEqual(new Set(['unknown']));
      clock += DAY;
      for (let n = 0; n < 144; n++) await collect();
      const unknown = snapshot().repos.filter(({ defaultCi }) => defaultCi.state === 'unknown');
      expect(unknown.map((one) => one.id)).toEqual([id(1)]);
    });

    test('a branch that has changed is read at once all the same', async () => {
      const [, second, third, fourth] = given.repos;
      second!.branch!.head = 'next';
      third!.branch!.name = 'trunk';
      fourth!.runs = [run(fourth!.branch!.head, null)];
      await collect();
      expect(asked()).toEqual(['widget-1', 'widget-2', 'widget-3', 'widget-4']);
      await collect(); // still running: its result cannot be read either
      expect(asked()).toHaveLength(1);
    });

    test('an owner that refuses does not speak for another', async () => {
      const other = repo(61, { owner: 'globex' });
      other.runs = [run(other.branch!.head, 'success')];
      other.actions = 'refused';
      given.repos.push(other);
      stores.sources.update('1', { owners: [owner('acme'), owner('globex')] });
      await collect();
      other.actions = 'readable';
      await collect();
      expect(asked()).toHaveLength(2);
      expect(repoOf(61).defaultCi?.state).toBe('success');
    });
  });

  test('a rerun on an older commit is reconciled at the daily reading', async () => {
    const project = given.repos[0]!;
    project.runs = [run('head-of-1', 'success'), run('old', 'failure', { workflow: 2 })];
    await collect();
    expect(ci().state).toBe('failure');
    project.runs[1]!.conclusion = 'success';
    clock += 25 * HOUR;
    await collect();
    expect(ci().state).toBe('success');
  });

  test('is asked for again only when something has changed, or is running', async () => {
    given.repos[0]!.runs = [run('head-of-1', 'success')];
    await collect();
    expect(ci()).toEqual({ state: 'success', at: null });
    await collect();
    expect(calls('actions/runs')).toBe(0);
    given.repos[0]!.runs.push(run('head-of-1', null, { workflow: 2, at: clock }));
    await collect();
    await collect();
    expect(calls('actions/runs')).toBe(1);
  });

  test('a failure that the forge does not date has the date it was first seen, for a commit', async () => {
    given.repos[0]!.failedChecks = ['head-of-1', 'next'];
    await collect();
    const seen = clock;
    expect(ci()).toEqual({ state: 'failure', at: seen });
    given.repos[0]!.runs = [run('head-of-1', null)];
    given.repos[0]!.failedChecks = ['next'];
    await collect();
    given.repos[0]!.runs = [];
    given.repos[0]!.failedChecks = ['head-of-1', 'next'];
    await collect();
    expect(ci().at).toBe(clock);
    given.repos[0]!.branch!.head = 'next';
    await collect();
    expect(ci()).toEqual({ state: 'failure', at: clock });
  });

  test('is not asked for in a repository followed for my items only', async () => {
    stores.sources.update('1', { owners: [owner('acme', { mode: 'involved' })] });
    given.items = [item(1, 1, 'issue', { assignees: ['ann'] })];
    given.repos[0]!.runs = [run('head-of-1', 'failure')];
    await collect();
    expect(calls('actions/runs')).toBe(0);
    expect(calls('RepositoryIssues')).toBe(0);
    expect(calls('org%3Aacme')).toBe(0);
  });
});

describe('the default branch of a private repository', () => {
  const ci = (n: number) => snapshot().repos.find((one) => one.id === id(n))!.defaultCi;
  const counted = () =>
    forge.requests.filter((r) => !r.operation && !r.path.includes('/search/') && r.status !== 304)
      .length;

  test('a failure there is shown, and so is its repair, which no list announces', async () => {
    given.repos = [repo(1), repo(2, { branch: null }), repo(3)];
    given.repos[0]!.runs = [run('head-of-1', 'failure')];
    addSource();
    await collect();
    expect(ci(1)).toEqual({ state: 'failure', at: NOW - DAY });
    expect(ci(2)).toEqual({ state: 'none', at: null });
    expect(ci(3)).toEqual({ state: 'none', at: null });
    given.repos[0]!.runs.push(run('head-of-1', 'success', { at: clock }));
    await collect();
    expect(ci(1)).toEqual({ state: 'success', at: null });
  });

  test('costs nothing as long as nothing changes there', async () => {
    given.repos = [1, 2, 3].map((n) => repo(n, { runs: [run(`head-of-${n}`, 'success')] }));
    addSource();
    await collect();
    await collect();
    expect(calls('actions/runs')).toBe(3);
    expect(counted()).toBe(2); // who I am, and the repositories
    expect(ci(3).state).toBe('success');
  });

  test('a failure without a date has the one when it was first seen, for a commit', async () => {
    const statuses = ['head-of-1', 'next'].map((sha) => ({ sha, state: 'failure' as const }));
    given.repos = [repo(1, { statuses })];
    addSource();
    await collect();
    const seen = clock;
    await collect();
    expect(ci(1)).toEqual({ state: 'failure', at: seen });
    given.repos[0]!.branch!.head = 'next';
    await collect();
    expect(ci(1)).toEqual({ state: 'failure', at: clock });
  });

  /** Four calls to know the branch of each: its runs, its workflows, the quiet one, its statuses. */
  const costly = (count: number) =>
    Array.from({ length: count }, (_, i) => {
      const busy = Array.from({ length: 101 }, (_, k) =>
        run(`old-${k}`, 'success', { at: NOW - (k + 1) * HOUR })
      );
      return repo(i + 1, {
        runs: [...busy, run('older', 'success', { workflow: 2, at: NOW - 100 * DAY })],
      });
    });
  const known = () => stores.forge.repos().filter(({ defaultCi }) => defaultCi !== null).length;
  const branchCalls = () =>
    forge.requests.filter((r) => /actions|commits/.test(r.path) && r.status !== 304).length;

  test('those never read are read at once, and what changes next waits for its turn', async () => {
    given.repos = costly(32);
    addSource();
    await collect();
    expect(known()).toBe(32);
    expect(branchCalls()).toBe(128);
    await collect();
    expect(branchCalls()).toBe(0);
    for (const one of given.repos) one.runs.push(run('new', 'success', { at: clock }));
    await collect();
    // A sixth of half the hour, and the end of the repository that reaches it.
    expect(branchCalls()).toBeGreaterThanOrEqual(80);
    expect(branchCalls()).toBeLessThan(88);
  });

  test('too many of them stop at half the hour, and the source is well', async () => {
    given.repos = costly(400);
    addSource();
    const rest = () => budgets.of(hostOf(forge.url), 'ann').used().rest.used;
    await collect();
    expect(source().problem).toBeNull();
    expect(rest()).toBeGreaterThanOrEqual(500);
    expect(rest()).toBeLessThan(504);
    const first = known();
    expect(first).toBeGreaterThan(120);
    for (let n = 0; n < 5; n++) {
      await collect();
      expect(source().problem).toBeNull();
      expect(branchCalls()).toBeLessThan(88);
      expect(rest()).toBeLessThan(910);
    }
    expect(known()).toBeGreaterThan(first);
  });

  test('sixty that all change at each cycle leave room for the rest of the hour', async () => {
    given.repos = Array.from({ length: 100 }, (_, i) => {
      const n = i + 1;
      const busy = Array.from({ length: 101 }, (_, k) =>
        run(`old-${k}`, 'success', { at: NOW - (k + 1) * HOUR })
      );
      const quiet = run('older', 'success', { workflow: 2, at: NOW - 100 * DAY });
      return repo(n, { private: n <= 60, runs: n <= 60 ? [...busy, quiet] : [] });
    });
    addSource();
    let rest = 0;
    let oldest = 0;
    for (let n = 0; n < 12; n++) {
      for (const one of given.repos.slice(0, 60)) {
        one.runs.push(run(one.branch!.head, 'success', { at: clock }));
      }
      await collect();
      expect(source().problem).toBeNull();
      if (n < 6) continue;
      rest += counted();
      // Until the next cycle, ten minutes from now.
      const asked = given.repos.slice(0, 60).map((one) => repoOf(one.id).defaultCi!.askedAt!);
      oldest = Math.max(oldest, clock + 10 * MINUTE - Math.min(...asked));
    }
    expect(rest).toBeLessThan(600);
    expect(oldest).toBeLessThanOrEqual(30 * MINUTE);
  });
});

test('private branches wait rather than spend the end of the hour', async () => {
  given.repos = [repo(1, { runs: [run('head-of-1', 'success')] })];
  addSource();
  const budget = budgets.of(hostOf(forge.url), 'ann');
  for (let n = 0; n < 950; n++) await budget.take('rest', 1);
  await collect();
  expect(source().problem).toBeNull();
  expect(snapshot().repos[0]?.defaultCi.state).toBe('unknown');
  clock += HOUR;
  await collect();
  expect(snapshot().repos[0]?.defaultCi.state).toBe('success');
});

test('what the version before could not read of private repositories is read, and is no news', async () => {
  given.repos = [repo(1), repo(2)];
  given.items = [
    item(1, 1, 'issue'),
    item(1, 2, 'issue', { assignees: ['ann'] }),
    item(2, 1, 'issue', { assignees: ['ann'] }),
  ];
  addSource();
  await collect();
  // It took the branch for missing, dropped the items, and never came back to what had changed.
  happens(1, 1, comment(clock, BOB));
  clock += 2 * HOUR;
  stores.forge.forgetItems([id(1, 2), id(2, 1)]);
  stores.forge.saveRepos(
    '1',
    stores.forge.repos().map((one) => ({ ...one, branch: null }))
  );
  stores.forge.setReadable(id(2), false);
  stores.sources.saveRun('1', { readUntil: clock });
  const visit = clock;

  await collect();
  expect(storedItems()).toEqual([id(1, 1), id(1, 2), id(2, 1)]);
  expect(itemOf(1, 1).acts.at(-1)?.kind).toBe('message');
  expect(itemOf(1, 2).mine).toBe(true);
  expect(repoOf(2).readable).toBe(true);
  expect(snapshot().repos.map(({ defaultCi }) => defaultCi.state)).toEqual(['none', 'none']);
  expect(news(visit)).not.toContain(id(1, 2));
  expect(news(visit)).not.toContain(id(2, 1));
  await collect();
  expect(calls('RepositoryIssues')).toBe(0);
});

describe('the allowance', () => {
  beforeEach(() => {
    given.repos = [1, 2, 3, 4].map((n) => repo(n));
    given.items = [1, 2, 3, 4].map((n) => item(n, 1, 'issue'));
    addSource();
  });

  test('refused by the forge, the source waits, then goes on where it was', async () => {
    given.fault = ({ operation }, { name }) =>
      operation === 'RepositoryIssues' && name === 'widget-3' ? 'rateLimited' : null;
    const read = readings();
    await collect();
    const { resumeAt } = source();
    expect(read).toEqual(['widget-1', 'widget-2', 'widget-3']);
    expect(source()).toMatchObject({
      problem: 'rate_limited',
      lastSuccessAt: null,
      readUntil: clock,
    });
    expect(resumeAt).toBeGreaterThan(clock + 50 * MINUTE);
    expect(repoOf(3).readable).toBe(true);
    expect(snapshot().sources[0]?.progress).toEqual({ done: 2, total: 4 });

    given.fault = () => null;
    const later = readings();
    await collect();
    expect(forge.requests).toEqual([]);
    expect(source().problem).toBe('rate_limited');
    clock = resumeAt! - 10 * MINUTE;
    await collect();
    expect(later).toEqual(['widget-3', 'widget-4']);
    expect(source()).toMatchObject({ problem: null, resumeAt: null, lastSuccessAt: clock });
  });

  test('the last quarter is for the cycles to come: a long first collection stops there, well', async () => {
    const budget = budgets.of(hostOf(forge.url), 'ann');
    for (let n = 0; n < 741; n++) await budget.take('graphql', 1);
    const read = readings();
    await collect();
    // Two for the lists, one for the open pull requests at most, then four for each repository.
    expect(read.length).toBeGreaterThan(0);
    expect(read.length).toBeLessThan(4);
    const { used } = budget.used().graphql;
    expect(used).toBeGreaterThan(750);
    expect(used).toBeLessThan(760);
    expect(source()).toMatchObject({
      problem: null,
      resumeAt: null,
      lastSuccessAt: null,
      readUntil: clock,
    });
    expect(snapshot().sources[0]?.progress).toEqual({ done: read.length, total: 4 });

    await collect(); // nothing left for more, and still well
    expect(source()).toMatchObject({ problem: null, lastSuccessAt: null, readUntil: clock });
    expect(calls('RepositoryIssues')).toBe(0);
    clock += HOUR;
    await collect();
    expect(read).toHaveLength(4);
    expect(new Set(read).size).toBe(4);
    expect(source().lastSuccessAt).toBe(clock);
  });

  test('a repository added later does not take the success back', async () => {
    await collect();
    const budget = budgets.of(hostOf(forge.url), 'ann');
    while (budget.used().graphql.used < 760) await budget.take('graphql', 1);
    given.repos.push(repo(5));
    await collect();
    expect(repoOf(5).readAt).toBeNull();
    expect(source().lastSuccessAt).toBe(clock);
  });
});

test('the complete readings of a day are spread over it, the oldest first', async () => {
  given.repos = [1, 2, 3].map((n) => repo(n));
  given.fault = ({ operation }) => {
    if (operation === 'RepositoryPullRequests') clock += 1000;
    return null;
  };
  addSource();
  const read = readings();
  await collect();
  expect(read).toEqual(['widget-1', 'widget-2', 'widget-3']);
  // Two calls each: a repository is known as of the first one.
  const start = NOW + 10 * MINUTE;
  expect([1, 2, 3].map((n) => repoOf(n).readAt)).toEqual([start, start + 2000, start + 4000]);
  clock += 23 * HOUR;
  await collect();
  expect(read).toHaveLength(3);
  clock += HOUR;
  for (let n = 4; n <= 6; n++) {
    await collect();
    expect(read).toHaveLength(n);
  }
  expect(read.slice(3)).toEqual(['widget-1', 'widget-2', 'widget-3']);
  await collect();
  expect(read).toHaveLength(6);
});

test('a month on pause: another source cannot purge a reopened issue', async () => {
  given.repos = [repo(1), repo(2, { owner: 'globex' })];
  const at = NOW - 180 * DAY;
  given.items = [
    item(1, 1, 'issue', { state: 'CLOSED', closedAt: at, updatedAt: at, createdAt: at }),
  ];
  addSource();
  addSource([owner('globex')]);
  await collect();
  stores.sources.update('1', { paused: true });
  stores.marks.seen([id(1, 1)], clock);
  Object.assign(inWorld(1, 1), { state: 'OPEN', closedAt: null });
  happens(1, 1, reopened(clock, BOB));
  clock += 30 * DAY;
  await collect('2');
  stores.sources.update('1', { paused: false });
  await collect();
  expect(itemOf(1, 1).state).toBe('open');
  expect(stores.marks.all()).toHaveLength(1);
});

test('what has been closed for more than 27 weeks is erased', async () => {
  given.repos = [repo(1)];
  given.items = [
    item(1, 1, 'issue', { assignees: ['ann'], state: 'CLOSED', closedAt: NOW - 188 * DAY }),
  ];
  // No complete reading, which would leave it out.
  addSource([owner('acme', { mode: 'involved' })]);
  await collect();
  expect(storedItems()).toEqual([id(1, 1)]);
  clock += 2 * DAY;
  await collect();
  expect(storedItems()).toEqual([]);
});

describe('stopped in the middle', () => {
  const reason = new Error('stopping');

  test('a failed wake-up rolls back the assignment in the next view too', async () => {
    given.repos = [repo(1)];
    given.items = [item(1, 1, 'issue')];
    addSource();
    await collect();
    snooze(id(1, 1));
    clock += MINUTE;
    inWorld(1, 1).assignees = ['ann'];
    happens(1, 1, assigned(clock, ANN));
    db.exec("CREATE TRIGGER fail BEFORE DELETE ON marks BEGIN SELECT RAISE(ABORT, 'full'); END");
    await expect(collect()).rejects.toThrow('full');
    expect(itemOf(1, 1).assignedAt).toBeNull();
    expect(snoozed()).toEqual([id(1, 1)]);
    expect(todo()).toEqual([]);
    db.exec('DROP TRIGGER fail');
    await collect();
    expect(todo()).toEqual([id(1, 1)]);
    expect(snoozed()).toEqual([]);
  });

  test('an assignment saved before a failed check wakes the issue for good', async () => {
    given.repos = [repo(1)];
    given.items = [item(1, 1, 'issue'), item(1, 2, 'pr')];
    addSource();
    await collect();
    snooze(id(1, 1));
    clock += MINUTE;
    inWorld(1, 1).assignees = ['ann'];
    happens(1, 1, assigned(clock, ANN));
    given.fault = ({ operation }) => (operation === 'Checks' ? 'down' : null);
    await collect();
    expect(itemOf(1, 1).assignedAt).not.toBeNull();
    given.fault = () => null;
    Object.assign(inWorld(1, 1), { assignees: [], updatedAt: clock });
    await collect();
    expect(snoozed()).toEqual([]);
  });

  test('a CI failure and its wake-up survive a stop before the branch read', async () => {
    given.repos = [repo(1)];
    given.items = [item(1, 1, 'pr', { author: ANN })];
    addSource();
    await collect();
    snooze(id(1, 1));
    given.repos[0]!.runs = [run('head-1-1', 'failure'), run('head-of-1', null)];
    const controller = new AbortController();
    given.fault = ({ path }) => {
      if (!path.includes('branch=main')) return null;
      controller.abort(reason);
      return 'slow';
    };
    await expect(collect('1', controller.signal)).rejects.toBe(reason);
    expect(itemOf(1, 1).pr?.ci.state).toBe('failure');
    expect(snoozed()).toEqual([]);
  });

  test('a stop during the next repository cannot undo a wake-up in a full reading', async () => {
    given.repos = [repo(1), repo(2)];
    given.items = [item(1, 1, 'issue')];
    addSource();
    await collect();
    snooze(id(1, 1), null);
    stores.forge.setReadable(id(2), false);
    clock += 25 * HOUR;
    const controller = new AbortController();
    given.fault = ({ operation }, { name }) => {
      if (operation !== 'RepositoryIssues') return null;
      if (name === 'widget-1') happens(1, 1, comment(clock, BOB));
      else controller.abort(reason);
      return null;
    };
    await expect(collect('1', controller.signal)).rejects.toBe(reason);
    expect(itemOf(1, 1).acts.at(-1)?.kind).toBe('message');
    expect(snoozed()).toEqual([]);
  });

  test('a cycle leaves the last date and no half of a repository', async () => {
    given.repos = [repo(1)];
    given.items = Array.from({ length: 60 }, (_, n) => item(1, n + 1, 'issue'));
    addSource();
    const controller = new AbortController();
    given.fault = ({ operation }, { after }) => {
      if (operation !== 'RepositoryIssues' || after === null) return null;
      controller.abort(reason);
      return 'slow';
    };
    await expect(collect('1', controller.signal)).rejects.toBe(reason);
    expect(storedItems()).toEqual([]);
    expect(repoOf(1)).toMatchObject({ readable: true, readAt: null });
    expect(source()).toMatchObject({ problem: null, lastSuccessAt: null });

    given.fault = () => null;
    await collect();
    expect(storedItems()).toHaveLength(60);
  });

  test('before it knows all that changed, the next one asks for the same time again', async () => {
    given.repos = [repo(1)];
    given.items = [item(1, 1, 'issue')];
    addSource();
    await collect();
    const { readUntil, lastSuccessAt } = source();
    happens(1, 1, comment(clock, BOB));
    const controller = new AbortController();
    given.fault = ({ operation }) => {
      if (operation !== 'Items') return null;
      controller.abort(reason);
      return 'slow';
    };
    await expect(collect('1', controller.signal)).rejects.toBe(reason);
    expect(source()).toMatchObject({ readUntil, lastSuccessAt, problem: null });
    given.fault = () => null;
    clock += DAY / 2;
    await collect();
    expect(itemOf(1, 1).acts.at(-1)?.kind).toBe('message');
  });
});

test.each(['down', 'partial'] as const)(
  'a forge that is %s keeps the data, and is asked again',
  async (fault) => {
    given.repos = [repo(1)];
    given.items = [item(1, 1, 'issue', { assignees: ['ann'] })];
    addSource();
    await collect();
    const { lastSuccessAt, readUntil } = source();
    given.fault = () => fault;
    await collect();
    expect(source()).toMatchObject({
      problem: 'forge_error',
      lastSuccessAt,
      readUntil,
      lastTryAt: clock,
    });
    expect(storedItems()).toEqual([id(1, 1)]);
    given.fault = () => null;
    await collect();
    expect(source()).toMatchObject({ problem: null, lastSuccessAt: clock });
  }
);

test('a source removed in the meantime is no error', async () => {
  await collect('7');
  expect(forge.requests).toEqual([]);
});

test('a mention wakes a snooze made before it was collected', async () => {
  given.repos = [repo(1)];
  given.items = [item(1, 1, 'issue')];
  addSource();
  await collect();
  stores.marks.snooze(new Map([[id(1, 1), clock]]), null);
  clock += MINUTE;
  happens(1, 1, comment(clock, BOB), mentioned(clock, ANN));
  await collect();
  expect(snoozed()).toEqual([]);
});

test('a hundred repositories are read within the hour, and an ordinary cycle costs little', async () => {
  given.tokens[TOKEN] = token({ contents: true });
  given.repos = Array.from({ length: 100 }, (_, n) =>
    repo(n + 1, { runs: [run(`head-of-${n + 1}`, 'success')] })
  );
  given.items = Array.from({ length: 500 }, (_, n) =>
    item((n % 100) + 1, n + 1, n % 2 ? 'pr' : 'issue', n % 10 ? {} : { assignees: ['ann'] })
  );
  for (const one of given.items.filter(({ type }) => type === 'pr').slice(0, 10)) {
    given.repos[one.repo - 1]!.runs.push(run(one.head, 'failure', { branch: 'fix' }));
  }
  addSource();
  const spent = () => ({
    graphql: forge.requests.filter((r) => r.operation).length,
    search: calls('/search/'),
    rest: forge.requests.filter((r) => !r.operation && !r.path.includes('/search/')).length,
  });
  await collect();
  const first = spent();
  expect(source().lastSuccessAt).toBe(clock);
  expect(first.graphql).toBeLessThan(450);
  expect(first.rest).toBeLessThan(150);
  for (const one of given.items.slice(0, 25)) happens(one.repo, one.number, comment(clock, BOB));
  await collect();
  const next = spent();
  expect(calls('Items')).toBe(1);
  expect(next.graphql).toBeLessThan(10);
  expect(next.rest).toBeLessThan(30);
  expect(next.search).toBe(10);
});

describe('the log of the collections', () => {
  const lines = () => stores.cycles.of('1');
  /** The calls that reached the forge, by the allowance each is counted on. */
  const made = () => ({
    graphql: forge.requests.filter((r) => r.operation).length,
    rest: forge.requests.filter(
      (r) => !r.operation && !r.path.includes('/search/') && r.status !== 304
    ).length,
    searches: calls('/search/'),
  });
  beforeEach(() => {
    given.repos = [repo(1), repo(2)];
    given.items = [
      item(1, 1, 'issue', { assignees: ['ann'] }),
      item(1, 2, 'pr'),
      item(2, 1, 'issue'),
    ];
  });

  test('one line for a collection, of what it read and asked', async () => {
    addSource();
    let firstCall = 0;
    given.fault = () => {
      firstCall ||= clock;
      clock += 1000;
      return null;
    };
    await collect();
    // The one that is mine is found by the search, then read again with its repository: one item.
    expect(lines()).toEqual([
      { startedAt: firstCall, endedAt: clock, problem: null, repos: 2, items: 3, ...made() },
    ]);
    const { graphql, rest, searches } = made();
    expect(Math.min(graphql, rest, searches)).toBeGreaterThan(0);

    given.fault = () => null;
    happens(1, 2, comment(clock, BOB));
    await collect();
    expect(lines()).toHaveLength(2);
    expect(lines()[0]).toMatchObject({ startedAt: clock, repos: 2, items: 1, ...made() });
  });

  test('a private branch that has not changed costs no REST call for its 304', async () => {
    given.repos = [repo(1)];
    given.items = [];
    addSource();
    await collect();
    await collect();
    expect(forge.requests.some((request) => request.status === 304)).toBe(true);
    expect(lines()[0]).toMatchObject(made());
  });

  test('one that fails has its problem', async () => {
    addSource();
    given.tokens[TOKEN] = token({ state: 'expired' });
    await collect();
    expect(lines()).toEqual([
      {
        ...{ startedAt: clock, endedAt: clock, problem: 'unauthorized' },
        ...{ repos: 0, items: 0 },
        ...made(),
      },
    ]);
  });

  test('one that could not read an owner says so', async () => {
    addSource([owner('acme'), owner('globex')]);
    await collect();
    expect(lines()).toMatchObject([{ problem: 'no_access', repos: 2 }]);
  });

  test('one that is stopped, or that does not begin, has no line', async () => {
    addSource();
    const reason = new Error('stopping');
    const controller = new AbortController();
    given.fault = () => {
      controller.abort(reason);
      return 'slow';
    };
    await expect(collect('1', controller.signal)).rejects.toBe(reason);
    given.fault = () => null;
    stores.sources.saveRun('1', { resumeAt: clock + HOUR });
    await collect();
    expect(lines()).toEqual([]);
  });

  test.each(['/user/repos', 'RepositoryIssues'])(
    'a source removed at the call of %s has no line, and nothing fails',
    async (asked) => {
      addSource();
      given.fault = ({ operation, path }) => {
        if (operation === asked || path.includes(asked)) stores.sources.remove('1');
        return null;
      };
      await collect();
      expect(stores.sources.all()).toEqual([]);
      expect(lines()).toEqual([]);
      expect(logged.join('\n')).not.toContain('cycle_not_logged');
    }
  );

  test('a line that cannot be written does not fail the collection', async () => {
    db.exec("CREATE TRIGGER no_log BEFORE INSERT ON cycles BEGIN SELECT RAISE(ABORT, 'full'); END");
    addSource();
    await collect();
    expect(source()).toMatchObject({ problem: null, lastSuccessAt: clock });
    expect(storedItems()).toHaveLength(3);
    expect(lines()).toEqual([]);
    expect(logged.join('\n')).toContain('cycle_not_logged');
  });
});

describe('an account named a robot afterwards', () => {
  const name = (botNames: string[]) => stores.settings.patch({ rules: { botNames } });
  const lastBy = (itemId: string) => snapshot().items.find((one) => one.id === itemId)?.lastHuman;

  test('is left out of what is stored, without asking the forge again', async () => {
    given.repos = [repo(1)];
    given.items = [
      item(1, 1, 'issue', {
        author: ANN,
        events: [comment(NOW - DAY, ANN), comment(NOW - HOUR, user('Helper'))],
      }),
    ];
    addSource();
    await collect();
    forge.requests.length = 0;
    expect(todo()).toEqual([id(1, 1)]);

    name(['helper']);
    // What I said last is what I wrote myself: nothing waits for me any more.
    expect(lastBy(id(1, 1))).toMatchObject({ at: NOW - DAY, byMe: true });
    expect(todo()).toEqual([]);

    name([]);
    expect(lastBy(id(1, 1))).toMatchObject({ at: NOW - HOUR, byMe: false });
    expect(todo()).toEqual([id(1, 1)]);
    expect(forge.requests).toEqual([]);
  });
});
