import { beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { DAY } from '../../../src/rules/reasons.ts';
import { buildView } from '../../../src/rules/view.ts';
import { createApp } from '../../../src/server/app.ts';
import { createSnapshot, involvesMe, missingRepos } from '../../../src/server/collect/snapshot.ts';
import { openDatabase } from '../../../src/server/db/database.ts';
import type { StoredItem } from '../../../src/server/db/forge-data.ts';
import type { SourceOwner } from '../../../src/server/db/sources.ts';
import { createStores, type Stores } from '../../../src/server/db/stores.ts';
import { readEnv } from '../../../src/server/env.ts';
import type { ForgeRepo } from '../../../src/server/forges/connector.ts';
import { createLogger } from '../../../src/server/log.ts';
import { currentMarks } from '../../../src/server/marks.ts';
import type { Overview } from '../../../src/shared/api.ts';
import type { Snapshot, StoredAct } from '../../../src/shared/model.ts';
import { DEFAULT_SETTINGS } from '../../../src/shared/settings.ts';
import { viewOf } from '../../rules/build.ts';

const NOW = Date.UTC(2026, 0, 15, 12);
const ADDED = NOW - 30 * DAY;

let stores: Stores;
let clock: number;
let snapshot: () => Snapshot;

beforeEach(() => {
  const db = openDatabase(':memory:');
  onTestFinished(() => db.close());
  stores = createStores(db);
  clock = NOW;
  snapshot = createSnapshot(stores, () => clock);
});

const owner = (login: string, mode: SourceOwner['mode'] = 'all'): SourceOwner => ({
  login,
  kind: 'org',
  mode,
});

/** A source that has already succeeded once, read by `me`. */
function addSource(owners = [owner('acme')], host = 'forge.example') {
  const { id } = stores.sources.add({
    kind: 'forge',
    name: 'Work',
    baseUrl: `https://api.${host}`,
    publicUrl: `https://${host}`,
    everyMinutes: 10,
    warnDays: 30,
    addedAt: ADDED,
    owners,
    sealToken: () => new Uint8Array(1),
  });
  stores.sources.saveRun(id, { me: 'Me', lastSuccessAt: NOW });
  return id;
}

const repo = (n: number, fields: Partial<ForgeRepo> = {}): ForgeRepo => ({
  forgeId: String(n),
  owner: { login: 'acme', kind: 'org' },
  name: `widget-${n}`,
  archived: false,
  fork: false,
  createdAt: ADDED - DAY,
  canAdmin: true,
  canMerge: false,
  branch: { name: 'main', head: 'aaa', ci: 'success' },
  ...fields,
});

const act = (login: string, kind: StoredAct['kind'], at: number, bot = false): StoredAct => ({
  at,
  knownAt: at,
  by: { login, bot },
  kind,
});

const item = (n: number, fields: Partial<StoredItem> = {}): StoredItem => {
  const repoId = fields.repoId ?? 'api.forge.example/1';
  return {
    id: `${repoId}#${n}`,
    repoId,
    ref: `ref-${n}`,
    number: n,
    type: 'issue',
    title: 'Something to look at',
    author: { login: 'ann', bot: false },
    state: 'open',
    draft: false,
    createdAt: NOW - DAY,
    updatedAt: NOW,
    closedAt: null,
    assignedAt: null,
    reviewRequest: null,
    mentionedAt: null,
    mine: false,
    acts: [act('ann', 'open', NOW - DAY)],
    pr: null,
    ...fields,
  };
};

const id = (n: number) => `api.forge.example/${n}`;
const followed = () => Object.fromEntries(snapshot().repos.map((r) => [r.id, r.follow]));
const status = () => snapshot().sources[0]!;

test('a database without a source gives an empty snapshot', () => {
  expect(snapshot()).toEqual({ repos: [], items: [], spaces: [], sources: [] });
});

test('what is stored comes out as the rules read it, with links to the public address', () => {
  const source = addSource();
  stores.forge.saveRepos(source, [repo(1, { canMerge: true })]);
  stores.forge.saveBranchCi(id(1), { state: 'failure', at: NOW - 1 });
  stores.forge.choose(id(1), { pinned: true });
  stores.forge.saveItems([
    item(4, {
      type: 'pr',
      author: { login: 'ME', bot: false },
      draft: true,
      assignedAt: 1,
      reviewRequest: { by: 'team', at: 2 },
      mentionedAt: 3,
      acts: [act('me', 'open', 10), act('ann', 'message', 20), act('robot', 'commit', 30, true)],
      pr: {
        head: 'bbb',
        ci: { state: 'success', at: 4 },
        conflictSince: 5,
        changesRequestedAt: 6,
        approvedAt: 7,
        reviewRequired: true,
        reviewPending: true,
      },
    }),
  ]);

  expect(snapshot()).toStrictEqual({
    spaces: [],
    repos: [
      {
        id: id(1),
        sourceId: source,
        owner: 'acme',
        name: 'widget-1',
        url: 'https://forge.example/acme/widget-1',
        follow: 'full',
        spaceId: null,
        pinned: true,
        canAdmin: true,
        canMerge: true,
        readable: true,
        defaultCi: { state: 'failure', at: NOW - 1 },
      },
    ],
    items: [
      {
        id: `${id(1)}#4`,
        repoId: id(1),
        number: 4,
        type: 'pr',
        title: 'Something to look at',
        url: 'https://forge.example/acme/widget-1/issues/4',
        author: 'ME',
        authorIsMe: true,
        authorIsBot: false,
        involvesMe: true,
        state: 'open',
        draft: true,
        createdAt: NOW - DAY,
        updatedAt: NOW,
        closedAt: null,
        assignedAt: 1,
        reviewRequest: { by: 'team', at: 2 },
        mentionedAt: 3,
        myLastAt: 10,
        lastHuman: { at: 20, knownAt: 20, byMe: false, kind: 'message' },
        pr: {
          ci: { state: 'success', at: 4 },
          conflictSince: 5,
          changesRequestedAt: 6,
          approvedAt: 7,
          reviewRequired: true,
          reviewPending: true,
        },
      },
    ],
    sources: [
      {
        id: source,
        name: 'Work',
        kind: 'forge',
        paused: false,
        lastSuccessAt: NOW,
        unreadableRepos: 0,
        problem: null,
        progress: null,
        token: { expiresAt: null, expiry: 'unknown', approval: true, replacement: null },
      },
    ],
  });
});

test('a robot author is said to be one', () => {
  stores.forge.saveRepos(addSource(), [repo(1)]);
  stores.forge.saveItems([item(1, { author: { login: 'upkeep', bot: true } })]);
  expect(snapshot().items[0]).toMatchObject({ authorIsBot: true, authorIsMe: false });
});

describe('the state of the default branch', () => {
  test.each<[string, ForgeRepo['branch'], 'save' | 'never', object]>([
    ['never asked is unknown', repo(1).branch, 'never', { state: 'unknown', at: null }],
    ['of an empty repository is none', null, 'never', { state: 'none', at: null }],
    ['of a repository that was emptied is none', null, 'save', { state: 'none', at: null }],
    ['is the last one read', repo(1).branch, 'save', { state: 'success', at: 5 }],
  ])('%s', (_, branch, saved, expected) => {
    const source = addSource();
    stores.forge.saveRepos(source, [repo(1)]);
    if (saved === 'save') stores.forge.saveBranchCi(id(1), { state: 'success', at: 5 });
    stores.forge.saveRepos(source, [repo(1, { branch })]);
    expect(snapshot().repos[0]?.defaultCi).toStrictEqual(expected);
  });
});

describe('the repositories followed', () => {
  test('a hidden one is left out, with its items', () => {
    stores.forge.saveRepos(addSource(), [repo(1), repo(2)]);
    stores.forge.saveItems([item(1), item(1, { repoId: id(2) })]);
    stores.forge.choose(id(1), { follow: 'hidden' });
    expect(followed()).toEqual({ [id(2)]: 'full' });
    expect(snapshot().items.map((i) => i.id)).toEqual([`${id(2)}#1`]);
  });

  test('the mode of the owner decides, whatever the case of its login', () => {
    stores.forge.saveRepos(addSource([owner('ACME', 'involved')]), [repo(1), repo(2), repo(3)]);
    stores.forge.saveItems([
      item(1),
      // Closed, and still counted: it stays in the charts.
      item(2, { repoId: id(2), mine: true, state: 'closed', closedAt: NOW }),
    ]);
    expect(followed()).toEqual({ [id(2)]: 'mine' });
  });

  test('a new one that I administer is followed in full', () => {
    stores.forge.saveRepos(addSource([owner('acme', 'involved')]), [
      repo(1, { createdAt: ADDED + 1 }),
    ]);
    expect(followed()).toEqual({ [id(1)]: 'full' });
    stores.settings.patch({ repos: { newRepos: false } });
    expect(followed()).toEqual({});
  });

  test('the owner is looked up in the source of the repository only', () => {
    addSource([owner('acme')]);
    const other = addSource([owner('globex')], 'other.example');
    stores.forge.saveRepos(other, [repo(1)]);
    stores.forge.saveItems([item(1, { repoId: 'api.other.example/1', mine: true })]);
    expect(followed()).toEqual({ 'api.other.example/1': 'elsewhere' });
  });
});

test('what is archived shows nowhere, until archived repositories are followed', () => {
  const elsewhere = { login: 'globex', kind: 'org' as const };
  stores.forge.saveRepos(addSource(), [repo(1, { archived: true, canMerge: true })]);
  stores.forge.saveOutside('1', [repo(2, { archived: true, owner: elsewhere, canAdmin: false })]);
  stores.forge.saveItems([
    // Mine, green and approved: ready to merge, on a forge that lets nobody merge it.
    item(1, {
      type: 'pr',
      author: { login: 'Me', bot: false },
      mine: true,
      acts: [act('Me', 'open', NOW - DAY)],
      pr: {
        head: 'bbb',
        ci: { state: 'success', at: NOW - DAY },
        conflictSince: null,
        changesRequestedAt: null,
        approvedAt: NOW - DAY,
        reviewRequired: true,
        reviewPending: false,
      },
    }),
    // Opened by me in someone else's project, and answered.
    item(2, {
      repoId: id(2),
      author: { login: 'Me', bot: false },
      mine: true,
      acts: [act('Me', 'message', NOW - DAY), act('ann', 'message', NOW - 1)],
    }),
  ]);
  const views = () => {
    const view = buildView({
      snapshot: snapshot(),
      marks: [],
      visitRef: NOW - 2 * DAY,
      options: { ...DEFAULT_SETTINGS.rules, now: NOW },
      spaceId: null,
      weeks: 12,
      lateMinutes: 60,
      demo: false,
    });
    const { boxes, repos, flow } = view.overview();
    return {
      lists: Object.values(view.inbox()).flatMap((rows) => rows.map((row) => row.number)),
      tickets: boxes.tickets.count,
      opened: flow.reduce((sum, week) => sum + week.opened, 0),
      map: repos.length,
    };
  };

  expect(views()).toEqual({ lists: [], tickets: 0, opened: 0, map: 0 });
  // At once: nothing is read from the forge in between.
  stores.settings.patch({ repos: { archived: true } });
  // A project that is not mine does not count in my stock, archived or not.
  expect(views()).toEqual({ lists: [2, 1], tickets: 1, opened: 1, map: 1 });
});

describe('what involves me', () => {
  const byMe = (kind: StoredAct['kind']) => ({ acts: [act('ME', kind, NOW)] });

  test.each<[string, Partial<StoredItem>, boolean]>([
    ['nothing of mine', {}, false],
    ['the forge says so', { mine: true }, true],
    ['I am the author', { author: { login: 'me', bot: false } }, true],
    ['assigned to me', { assignedAt: 1 }, true],
    ['I am mentioned', { mentionedAt: 1 }, true],
    ['my review is asked', { reviewRequest: { by: 'me', at: 1 } }, true],
    ['the review of my team is asked', { reviewRequest: { by: 'team', at: 1 } }, true],
    ['I opened it', byMe('open'), true],
    ['I wrote', byMe('message'), true],
    ['I reviewed', byMe('review'), true],
    ['I pushed a commit', byMe('commit'), true],
    ['I only closed it', byMe('close'), false],
    ['I only asked for a review', byMe('request'), false],
  ])('%s', (_, fields, expected) => {
    expect(involvesMe(item(1, fields), 'Me')).toBe(expected);
  });

  test('without an account yet, only what the forge says about me counts', () => {
    expect(involvesMe(item(1, byMe('message')), null)).toBe(false);
    expect(involvesMe(item(1, { mine: true }), null)).toBe(true);
  });
});

describe('what a source says', () => {
  test('its problem, as it is, and whether it is paused', () => {
    const source = addSource();
    stores.sources.saveRun(source, { problem: 'no_access' });
    stores.sources.update(source, { paused: true });
    expect(status()).toMatchObject({ problem: 'no_access', paused: true });
  });

  test('how many followed repositories cannot be read', () => {
    const source = addSource([
      owner('acme'),
      owner('globex', 'involved'),
      owner('initech', 'manual'),
    ]);
    const by = (login: string) => ({ owner: { login, kind: 'org' as const } });
    stores.forge.saveRepos(source, [
      repo(1),
      repo(2, by('globex')), // followed for my item
      repo(3, by('initech')), // elsewhere
      repo(4), // hidden
      repo(5), // readable
    ]);
    stores.forge.saveItems([
      item(1, { repoId: id(2), mine: true }),
      item(1, { repoId: id(3), mine: true }),
    ]);
    stores.forge.choose(id(4), { follow: 'hidden' });
    for (const n of [1, 2, 3, 4]) stores.forge.setReadable(id(n), false);
    expect(status().unreadableRepos).toBe(2);
  });

  test('how far its first collection is, over what is followed in full', () => {
    const source = addSource([owner('acme'), owner('globex', 'involved')]);
    stores.sources.saveRun(source, { lastSuccessAt: null });
    expect(status().progress).toEqual({ done: 0, total: 0 });
    stores.forge.saveRepos(source, [
      repo(1),
      repo(2),
      repo(4, { owner: { login: 'globex', kind: 'org' } }),
    ]);
    stores.forge.saveItems([item(1, { repoId: id(4), mine: true })]);
    stores.forge.replaceItems(id(1), [], NOW);
    stores.forge.replaceItems(id(4), [item(1, { repoId: id(4) })], NOW);
    expect(status().progress).toEqual({ done: 1, total: 2 });
    stores.sources.saveRun(source, { lastSuccessAt: NOW });
    expect(status().progress).toBeNull();
  });

  test('how its token is doing, which depends on the time', () => {
    const source = addSource();
    stores.sources.saveRun(source, { expiresAt: NOW + 31 * DAY });
    expect(status().token).toEqual({
      expiresAt: NOW + 31 * DAY,
      expiry: 'ok',
      approval: true,
      replacement: null,
    });
    clock += DAY;
    expect(status().token.expiry).toBe('soon');
    clock += 30 * DAY;
    expect(status().token.expiry).toBe('expired');
  });

  test.each<[boolean, SourceOwner['kind'][]]>([
    [true, ['user', 'org']],
    [false, ['user']],
    [false, []],
  ])('a next token needs an approval: %s, with the owners %j', (approval, kinds) => {
    addSource(kinds.map((kind, i) => ({ login: `owner-${i}`, kind, mode: 'all' })));
    expect(status().token.approval).toBe(approval);
  });

  test('what a waiting token does not read yet, nothing until it has been counted', () => {
    const source = addSource();
    stores.sources.setNextToken(source, new Uint8Array(1));
    expect(status().token.replacement).toEqual({ missing: 0 });
    stores.sources.saveRun(source, { nextMissing: 3 });
    expect(status().token.replacement).toEqual({ missing: 3 });
  });
});

describe('what is kept from one call to the next', () => {
  test('the items are read again only after a change of what is stored', () => {
    stores.forge.saveRepos(addSource(), [repo(1)]);
    stores.forge.saveItems([item(1)]);
    const items = vi.spyOn(stores.forge, 'items');
    snapshot();
    snapshot();
    expect(items).toHaveBeenCalledTimes(1);
    stores.forge.saveItems([item(1), item(2)]);
    expect(snapshot().items).toHaveLength(2);
    expect(items).toHaveBeenCalledTimes(2);
  });

  test('a change of a source or of a setting shows at the next call', () => {
    const source = addSource([owner('acme', 'manual')]);
    stores.forge.saveRepos(source, [repo(1, { fork: true }), repo(2)]);
    expect(followed()).toEqual({});
    stores.sources.update(source, { owners: [owner('acme')] });
    expect(followed()).toEqual({ [id(2)]: 'full' });
    stores.settings.patch({ repos: { forks: true } });
    expect(followed()).toEqual({ [id(1)]: 'full', [id(2)]: 'full' });
    stores.sources.update(source, { name: 'Renamed', publicUrl: 'https://git.example' });
    expect(snapshot().sources[0]?.name).toBe('Renamed');
    expect(snapshot().repos[0]?.url).toBe('https://git.example/acme/widget-1');
    stores.forge.saveItems([item(1, { author: { login: 'other', bot: false } })]);
    expect(snapshot().items[0]?.authorIsMe).toBe(false);
    stores.sources.saveRun(source, { me: 'other' });
    expect(snapshot().items[0]?.authorIsMe).toBe(true);
    const added = addSource([owner('globex')], 'other.example');
    expect(snapshot().sources.map((s) => s.id)).toEqual([source, added]);
    stores.sources.remove(source);
    expect(snapshot()).toMatchObject({ repos: [], items: [], sources: [{ id: added }] });
  });
});

test('the snooze of an item in a repository I hide is kept', () => {
  stores.forge.saveRepos(addSource(), [repo(1)]);
  stores.forge.saveItems([item(1, { assignedAt: NOW - DAY })]);
  stores.marks.snooze(new Map([[`${id(1)}#1`, NOW]]), null);
  const marks = stores.marks.all();

  stores.forge.choose(id(1), { follow: 'hidden' });
  expect(snapshot().items).toEqual([]);
  expect(currentMarks(stores, snapshot(), NOW + DAY)).toEqual(marks);
  expect(stores.marks.all()).toEqual(marks);
});

test('a new token is missing the followed repositories that the one in place reads', () => {
  const source = addSource([owner('acme'), owner('initech', 'manual')]);
  stores.forge.saveRepos(source, [
    repo(1),
    repo(2),
    repo(3), // hidden
    repo(4), // unreadable
    repo(5, { owner: { login: 'initech', kind: 'org' } }), // elsewhere
  ]);
  const stranger = { owner: { login: 'stranger', kind: 'user' as const } };
  stores.forge.saveOutside(source, [repo(6, stranger), repo(7, stranger)]);
  stores.forge.saveItems([5, 6, 7].map((n) => item(1, { repoId: id(n), mine: true })));
  stores.forge.choose(id(3), { follow: 'hidden' });
  stores.forge.setReadable(id(4), false);
  // Followed by my choice, and in the list of no token all the same.
  stores.forge.choose(id(7), { follow: 'full' });

  const other = addSource([owner('globex')], 'other.example');
  stores.forge.saveRepos(other, [repo(8, { owner: { login: 'globex', kind: 'org' } })]);

  const missing = (...listed: number[]) =>
    missingRepos(stores, snapshot(), source, new Set(listed.map(id)));
  expect(missing()).toBe(2);
  expect(missing(1)).toBe(1);
  expect(missing(1, 2)).toBe(0);
});

test('the overview of 300 repositories and 10,000 items is soon there again', async () => {
  const source = addSource();
  stores.forge.saveRepos(
    source,
    Array.from({ length: 300 }, (_, n) => repo(n))
  );
  const logins = ['ann', 'me', 'bob'];
  stores.forge.saveItems(
    Array.from({ length: 10_000 }, (_, n) =>
      item(n, {
        repoId: id(n % 300),
        author: { login: logins[n % 3]!, bot: false },
        state: n % 4 === 0 ? 'closed' : 'open',
        closedAt: n % 4 === 0 ? NOW - (n % 100) * DAY : null,
        createdAt: NOW - (n % 200) * DAY,
        updatedAt: NOW - (n % 50) * DAY,
        acts: logins.map((login, i) => act(login, 'message', NOW - ((n + i) % 90) * DAY)),
      })
    )
  );
  stores.sessions.valid = () => true;
  const app = createApp({
    env: readEnv({}),
    stores,
    snapshot,
    now: () => clock,
    log: createLogger('error'),
    setupCode: null,
    remoteAddress: () => '192.0.2.1',
    webRoot: null,
    sources: null,
  });
  async function overview(): Promise<number> {
    const start = performance.now();
    const res = await app.request('/api/overview', { headers: { Cookie: 'aufait_session=abc' } });
    const body = (await res.json()) as Overview;
    const elapsed = performance.now() - start;
    expect(body.boxes.tickets.count).toBe(7_500);
    return elapsed;
  }

  await overview();
  // The best of a few: a busy machine slows some calls down, never speeds one up.
  const times = [];
  for (let i = 0; i < 5; i++) times.push(await overview());
  expect(Math.min(...times)).toBeLessThan(300);
}, 60_000);

test('the same owner, repository and number on two forges keep separate rows', () => {
  const home = stores.spaces.add('Home')!;
  const office = stores.spaces.add('Office')!;
  const forges = [
    ['one.example', home],
    ['two.example', office],
  ] as const;
  for (const [host, spaceId] of forges) {
    const source = addSource([owner('ACME')], host);
    stores.forge.saveRepos(source, [repo(1, { name: 'Widget.js' })]);
    stores.spaces.setOwner({ host: `api.${host}`, login: 'Acme' }, spaceId);
    stores.forge.saveItems([item(12, { repoId: `api.${host}/1`, assignedAt: NOW })]);
  }
  const first = 'api.one.example/1';
  const second = 'api.two.example/1';
  const all = viewOf(snapshot());
  expect(all.overview().boxes.tickets.count).toBe(2);
  expect(all.select(`cell:lt_1w:${first}`).items).toMatchObject([{ id: `${first}#12` }]);
  const matches = () => viewOf(snapshot(), { spaceId: office }).search('Acme/Widget.js#012');
  expect(matches().items).toMatchObject([{ id: `${second}#12` }]);
  stores.forge.choose(second, { follow: 'hidden' });
  expect(matches()).toEqual({ repos: [], items: [] });
  expect(viewOf(snapshot()).search('acme/widget.js').repos).toMatchObject([{ id: first }]);
});

test('a repository is in the space of its owner, unless I chose one for it', () => {
  const sourceId = addSource([owner('Acme'), owner('globex')]);
  stores.forge.saveRepos(sourceId, [
    repo(1),
    repo(2, { owner: { login: 'globex', kind: 'org' } }),
    repo(3),
  ]);
  const home = stores.spaces.add('Home')!;
  const office = stores.spaces.add('Office')!;
  stores.spaces.reorder([office, home]);
  stores.spaces.setOwner({ host: 'api.forge.example', login: 'ACME' }, office);
  stores.forge.choose('api.forge.example/3', { space: home });

  const found = snapshot();
  expect(found.spaces).toEqual([
    { id: office, name: 'Office' },
    { id: home, name: 'Home' },
  ]);
  expect(found.repos.map(({ spaceId }) => spaceId)).toEqual([office, null, home]);
});
