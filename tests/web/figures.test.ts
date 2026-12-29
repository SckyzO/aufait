import { describe, expect, test } from 'vitest';
import type { Overview, RepoReason, RepoRow, RepoState } from '../../src/shared/api.ts';
import { createI18n } from '../../src/web/i18n/index.ts';
import {
  isCalm,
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
  ...more,
});

test('an unreadable repository is unknown only when nothing else is known of it', () => {
  const unreadableRepo = { readable: false, ciUnknown: true };
  expect(stateOf(repo('a', 'calm'))).toBe('calm');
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

  test('gives every reason', () => {
    expect(repoText(repo('a', 'watch', ['pr_blocked', 'idle']), i18n)).toBe(
      '2 PRs blocked by CI, 2 tickets idle for 3 months'
    );
  });

  test('a failure that can no longer be read is the last known one', () => {
    const text = repoText(repo('a', 'ci_failed', ['ci_failed'], { ciUnknown: true }), i18n);
    expect(text).toBe('CI failing (last known result)');
  });

  test('an unknown CI is said, whatever the rest', () => {
    expect(repoText(repo('a', 'calm', [], { ciUnknown: true }), i18n)).toBe(
      'Nothing open, CI unknown'
    );
    expect(repoText(repo('a', 'watch', ['idle'], { ciUnknown: true }), i18n)).toBe(
      '2 tickets idle for 3 months, CI unknown'
    );
  });

  test('without a reason, what is open', () => {
    expect(repoText(repo('a', 'open', [], { open: 1 }), i18n)).toBe('1 open ticket');
    expect(repoText(repo('a', 'open', [], { bots: 3 }), i18n)).toBe('3 bot PRs');
    expect(repoText(repo('a', 'calm'), i18n)).toBe('Nothing open');
  });
});

describe('repoDetail', () => {
  const i18n = createI18n('en');

  test('does not repeat the label of the state', () => {
    const red = repo('a', 'ci_failed', ['ci_failed'], { open: 4 });
    expect(repoDetail(red, i18n)).toBe('4 open tickets');
    expect(repoDetail(repo('a', 'calm'), i18n)).toBe('0 open tickets');
  });

  test('keeps what the label does not say', () => {
    expect(repoDetail(repo('a', 'ci_failed', ['ci_failed', 'idle']), i18n)).toBe(
      'CI failing, 2 tickets idle for 3 months'
    );
    expect(repoDetail(repo('a', 'calm', [], { ciUnknown: true }), i18n)).toBe(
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
    token: { expiresAt: null, expiry: 'unknown', replacement: null },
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
