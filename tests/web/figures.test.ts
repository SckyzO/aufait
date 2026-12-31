import { describe, expect, test } from 'vitest';
import type { Overview, RepoReason, RepoRow, RepoState } from '../../src/shared/api.ts';
import { createI18n } from '../../src/web/i18n/index.ts';
import {
  figuresEvery,
  isCalm,
  isDeadToken,
  notices,
  nextRepos,
  repoDetail,
  repoText,
  stateOf,
  syncedAt,
  unreadable,
} from '../../src/web/parts/figures.ts';

const repo = (name: string, state: RepoState, codes: RepoReason[] = [], more = {}): RepoRow => ({
  id: name,
  owner: 'someone',
  name,
  url: `https://example.com/${name}`,
  kind: 'github',
  spaceId: null,
  pinned: false,
  readable: true,
  state,
  reasons: codes.map((code) => ({ code, count: 2 })),
  ciUnknown: false,
  open: 0,
  bots: 0,
  sourceId: '1',
  follow: 'full',
  ci: 'success',
  activeAt: null,
  ...more,
});

test('a repository is not shown as fine for what could not be read', () => {
  const unreadableRepo = { readable: false, ciUnknown: true };
  expect(stateOf(repo('a', 'calm'))).toBe('calm');
  expect(stateOf(repo('a', 'calm', [], { ciUnknown: true }))).toBe('unknown');
  expect(stateOf(repo('a', 'open', [], { ciUnknown: true }))).toBe('open');
  expect(stateOf(repo('a', 'watch', ['idle'], { ciUnknown: true }))).toBe('watch');
  expect(stateOf(repo('a', 'calm', [], unreadableRepo))).toBe('unknown');
  expect(stateOf(repo('a', 'ci_failed', ['ci_failed'], unreadableRepo))).toBe('ci_failed');
  expect(stateOf(repo('a', 'todo', ['todo'], unreadableRepo))).toBe('todo');
});

describe('nextRepos', () => {
  const names = (repos: RepoRow[]) => nextRepos(repos).map(({ name }) => name);

  test('only what is failing or to watch, failures first', () => {
    const repos = [
      repo('a', 'watch', ['idle']),
      repo('b', 'todo', ['todo', 'ci_failed']),
      repo('c', 'open'),
      repo('d', 'calm'),
      repo('e', 'ci_failed', ['ci_failed']),
    ];
    expect(names(repos)).toEqual(['e', 'a']);
  });

  test('then the most reasons, then the name', () => {
    const repos = [
      repo('zinc', 'watch', ['idle']),
      repo('Birch', 'watch', ['idle']),
      repo('ash', 'watch', ['idle']),
      repo('yew', 'watch', ['bot_failed', 'idle']),
    ];
    expect(names(repos)).toEqual(['yew', 'ash', 'Birch', 'zinc']);
  });

  test('five at most, and the rows it is given keep their order', () => {
    const repos = ['g', 'f', 'e', 'd', 'c', 'b', 'a'].map((name) => repo(name, 'watch', ['idle']));
    expect(names(repos)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(repos[0]?.name).toBe('g');
  });
});

describe('repoText', () => {
  const i18n = createI18n('en');

  test('names the threshold that was chosen, in both languages', () => {
    const quiet = repo('a', 'watch', ['idle']);
    expect(repoText(quiet, i18n, 30)).toBe('2 tickets idle for 30 days');
    expect(repoText(quiet, createI18n('fr'), 30)).toBe('2 tickets sans activité depuis 30 jours');
    expect(repoDetail(quiet, i18n, 30)).toBe('2 tickets idle for 30 days');
  });

  test('gives every reason', () => {
    expect(repoText(repo('a', 'watch', ['pr_blocked', 'idle']), i18n, 90)).toBe(
      '2 PRs blocked by CI, 2 tickets idle for 90 days'
    );
  });

  test('a failure that can no longer be read is the last known one', () => {
    const text = repoText(repo('a', 'ci_failed', ['ci_failed'], { ciUnknown: true }), i18n, 90);
    expect(text).toBe('CI failing (last known result)');
  });

  test('an unknown CI is said, whatever the rest', () => {
    expect(repoText(repo('a', 'calm', [], { ciUnknown: true }), i18n, 90)).toBe(
      'Nothing open, CI unknown'
    );
    expect(repoText(repo('a', 'watch', ['idle'], { ciUnknown: true }), i18n, 90)).toBe(
      '2 tickets idle for 90 days, CI unknown'
    );
  });

  test('without a reason, what is open', () => {
    expect(repoText(repo('a', 'open', [], { open: 1 }), i18n, 90)).toBe('1 open ticket');
    expect(repoText(repo('a', 'open', [], { bots: 3 }), i18n, 90)).toBe('3 bot PRs');
    expect(repoText(repo('a', 'calm'), i18n, 90)).toBe('Nothing open');
  });
});

describe('repoDetail', () => {
  const i18n = createI18n('en');

  test('does not repeat the label of the state', () => {
    const red = repo('a', 'ci_failed', ['ci_failed'], { open: 4 });
    expect(repoDetail(red, i18n, 90)).toBe('4 open tickets');
    // The column of the tickets and the badge already say there is nothing.
    expect(repoDetail(repo('a', 'calm'), i18n, 90)).toBe('');
  });

  test('keeps what the label does not say', () => {
    expect(repoDetail(repo('a', 'ci_failed', ['ci_failed', 'idle']), i18n, 90)).toBe(
      'CI failing, 2 tickets idle for 90 days'
    );
    expect(repoDetail(repo('a', 'calm', [], { ciUnknown: true }), i18n, 90)).toBe(
      'Nothing open, CI unknown'
    );
  });
});

describe('sources', () => {
  type Source = Overview['sources'][number];
  const source = (more: Partial<Source> = {}): Source => ({
    id: 's',
    name: 'Forge',
    kind: 'github',
    paused: false,
    lastSuccessAt: 1000,
    unreadableRepos: 0,
    problem: null,
    progress: null,
    token: { expiresAt: null, expiry: 'unknown', approval: false, replacement: null },
    late: false,
    ...more,
  });
  const calm = (count: number, ...sources: Source[]) =>
    isCalm({ sources, boxes: { todo: { count, oldest: null } } } as Overview);

  test('nothing to do is only said when every active source is up to date', () => {
    expect(calm(0, source())).toBe(true);
    expect(calm(1, source())).toBe(false);
    expect(calm(0, source(), source({ late: true }))).toBe(false);
  });

  test('a dead token breaks the promise before the source is late, unless it is paused', () => {
    const token = {
      expiresAt: 500,
      expiry: 'expired',
      approval: false,
      replacement: null,
    } as const;
    expect(calm(0, source({ token }))).toBe(false);
    expect(calm(0, source(), source({ token, paused: true }))).toBe(true);
  });

  test('without an active source, nothing is known', () => {
    expect(calm(0)).toBe(false);
    expect(calm(0, source({ paused: true }))).toBe(false);
  });

  test('the date is the one of the source furthest behind', () => {
    expect(syncedAt([source(), source({ lastSuccessAt: 500 })])).toBe(500);
    expect(syncedAt([source(), source({ lastSuccessAt: 500, paused: true })])).toBe(1000);
    expect(syncedAt([source(), source({ lastSuccessAt: null })])).toBeNull();
    expect(syncedAt([])).toBeNull();
  });

  test('unreadable repositories add up', () => {
    expect(unreadable([source({ unreadableRepos: 2 }), source({ unreadableRepos: 1 })])).toBe(3);
  });
});

describe('what is said of the collection', () => {
  type Source = Overview['sources'][number];
  const NOW = Date.UTC(2026, 0, 15, 12);
  const DAY = 86_400_000;
  const source = (id: string, more: Partial<Source> = {}): Source => ({
    id,
    name: id,
    kind: 'github',
    paused: false,
    lastSuccessAt: NOW,
    unreadableRepos: 0,
    problem: null,
    progress: null,
    token: { expiresAt: null, expiry: 'unknown', approval: false, replacement: null },
    late: false,
    ...more,
  });
  const soon = (days: number, approval = false): Source['token'] => ({
    expiresAt: NOW + days * DAY,
    expiry: 'soon',
    approval,
    replacement: null,
  });
  const expired: Source['token'] = { ...soon(-1), expiry: 'expired' };
  const never = { lastSuccessAt: null, late: true };
  const said = (...sources: Source[]) =>
    Object.fromEntries(
      Object.entries(notices(sources)).map(([kind, list]) => [kind, list.map(({ id }) => id)])
    );
  const nothing = { tokens: [], late: [], noAccess: [], first: [] };

  test.each<[string, Partial<Source>, Partial<ReturnType<typeof said>>]>([
    ['up to date', {}, {}],
    ['refused', { problem: 'unauthorized', late: true }, { tokens: ['a'] }],
    ['unreadable', { problem: 'token_unreadable', late: true }, { tokens: ['a'] }],
    ['expired', { token: expired }, { tokens: ['a'] }],
    ['refused before anything was read', { problem: 'unauthorized', ...never }, { tokens: ['a'] }],
    ['in its first collection', never, { first: ['a'] }],
    [
      'in its first collection, expiring',
      { ...never, token: soon(3) },
      { first: ['a'], tokens: ['a'] },
    ],
    [
      'missing access and expiring',
      { problem: 'no_access', late: true, token: soon(3) },
      { noAccess: ['a'], tokens: ['a'] },
    ],
    ['seeing nothing', { problem: 'no_access', late: true }, { noAccess: ['a'] }],
    ['never having seen anything', { problem: 'no_access', ...never }, { noAccess: ['a'] }],
    ['late', { late: true }, { late: ['a'] }],
    ['never read, forge away', { problem: 'unreachable', ...never }, { late: ['a'] }],
    [
      'partly read, forge away',
      { problem: 'forge_error', ...never, progress: { done: 3, total: 9 } },
      { late: ['a'] },
    ],
    [
      'whose first collection waits for the quota',
      { problem: 'rate_limited', ...never, progress: { done: 3, total: 9 } },
      { first: ['a'] },
    ],
    ['expiring', { token: soon(3) }, { tokens: ['a'] }],
    ['late and expiring', { late: true, token: soon(3) }, { late: ['a'], tokens: ['a'] }],
    ['paused', { paused: true, problem: 'unauthorized', token: expired }, {}],
  ])('a source %s', (_, more, expected) => {
    expect(said(source('a', more))).toEqual({ ...nothing, ...expected });
  });

  test('the dead tokens come first, then those that need an approval, then by date', () => {
    const list = said(
      source('mine', { token: soon(2) }),
      source('later org', { token: soon(12, true) }),
      source('org', { token: soon(5, true) }),
      source('refused', { problem: 'unauthorized', late: true }),
      source('dead org', { token: { ...expired, approval: true } })
    );
    expect(list.tokens).toEqual(['dead org', 'refused', 'org', 'later org', 'mine']);
  });

  test('a token is dead once refused, unreadable or expired', () => {
    expect(isDeadToken(source('a', { problem: 'unauthorized' }))).toBe(true);
    expect(isDeadToken(source('a', { problem: 'token_unreadable' }))).toBe(true);
    expect(isDeadToken(source('a', { token: expired }))).toBe(true);
    expect(isDeadToken(source('a', { token: soon(1), problem: 'unreachable' }))).toBe(false);
  });

  test.each<[number, string, Partial<Source>]>([
    [60_000, 'up to date', {}],
    [5_000, 'in a first collection', never],
    [60_000, 'waiting for the quota', { ...never, problem: 'rate_limited' }],
    [60_000, 'paused before its first collection', { ...never, paused: true }],
    [
      60_000,
      'stopped by a problem before its first collection',
      { ...never, problem: 'no_access' },
    ],
  ])('the figures are read again every %i ms with a source %s', (every, _, more) => {
    expect(figuresEvery([source('a'), source('b', more)])).toBe(every);
  });
});
