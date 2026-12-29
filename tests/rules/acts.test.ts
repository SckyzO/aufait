import { describe, expect, test } from 'vitest';
import { lastActs, mergeActs } from '../../src/rules/acts.ts';
import type { ForgeAct } from '../../src/shared/model.ts';

const ME = 'me';
const act = (at: number, login: string, kind: ForgeAct['kind']): ForgeAct => ({
  at,
  by: { login, bot: false },
  kind,
});

describe('mergeActs', () => {
  test('keeps the last act of each author, so that a bot named later uncovers the person before it', () => {
    const acts = mergeActs(
      [],
      [act(1, 'ann', 'message'), act(2, 'ann', 'commit'), act(3, 'helper', 'message')],
      null
    );
    expect(acts).toHaveLength(2);
    expect(lastActs(acts, ME, []).lastHuman).toMatchObject({ at: 3, byMe: false });
    expect(lastActs(acts, ME, ['Helper']).lastHuman).toMatchObject({ at: 2, kind: 'commit' });
  });

  test('a first reading is not news', () =>
    expect(mergeActs([], [act(1, 'ann', 'open')], null)[0]?.knownAt).toBe(1));

  test('a later one is, from when I learnt it', () => {
    const before = mergeActs([], [act(1, 'ann', 'open')], null);
    const after = mergeActs(before, [act(1, 'ann', 'open'), act(5, 'bob', 'message')], 100);
    expect(after.map((a) => a.knownAt)).toEqual([1, 100]);
  });

  test('an act read again keeps the date I learnt it, whatever the case of its author', () => {
    const before = mergeActs([], [act(5, 'Ann', 'message')], 100);
    expect(mergeActs(before, [act(5, 'ann', 'message')], 200)).toEqual([
      { ...act(5, 'ann', 'message'), knownAt: 100 },
    ]);
  });

  test.each<[string, ForgeAct]>([
    ['a later date', act(6, 'ann', 'message')],
    ['another kind', act(5, 'ann', 'review')],
  ])('an act with %s is learnt now', (_, read) => {
    const before = mergeActs([], [act(5, 'ann', 'message')], 100);
    expect(mergeActs(before, [read], 200)[0]?.knownAt).toBe(200);
  });

  // A comment deleted on the forge: what is left was known with it, and is no news.
  test('the reading wins over a later act that is gone', () => {
    const before = mergeActs([], [act(5, 'ann', 'message')], 100);
    expect(mergeActs(before, [act(2, 'ann', 'commit')], 200)).toEqual([
      { ...act(2, 'ann', 'commit'), knownAt: 100 },
    ]);
  });

  test('an author with nothing left is forgotten', () => {
    const before = mergeActs([], [act(1, 'ann', 'open'), act(2, 'bob', 'message')], null);
    expect(mergeActs(before, [act(1, 'ann', 'open')], 100)).toEqual([
      { ...act(1, 'ann', 'open'), knownAt: 1 },
    ]);
  });

  test('gives them oldest first, and the last one said wins a tie', () => {
    const acts = mergeActs(
      [],
      [act(9, 'ann', 'commit'), act(3, 'bob', 'message'), act(9, 'ann', 'close')],
      null
    );
    expect(acts.map((a) => [a.by.login, a.kind])).toEqual([
      ['bob', 'message'],
      ['ann', 'close'],
    ]);
  });
});

describe('lastActs', () => {
  const stored = (...acts: ForgeAct[]) => mergeActs([], acts, null);

  test('my login in any case, and a robot is nobody', () => {
    const acts = stored(act(1, 'Me', 'message'), {
      ...act(2, 'ci', 'message'),
      by: { login: 'ci', bot: true },
    });
    expect(lastActs(acts, ME, [])).toEqual({
      myLastAt: 1,
      lastHuman: { at: 1, knownAt: 1, byMe: true, kind: 'message' },
    });
  });

  test('a robot named in the settings is nobody either, even as me', () => {
    const acts = stored(act(1, 'ann', 'open'), act(2, 'Me', 'message'));
    expect(lastActs(acts, ME, ['ME'])).toEqual({
      myLastAt: null,
      lastHuman: { at: 1, knownAt: 1, byMe: false, kind: 'open' },
    });
  });

  test('keeps my last act when someone else spoke since', () => {
    const acts = stored(act(1, 'me', 'message'), act(2, 'ann', 'message'));
    expect(lastActs(acts, ME, [])).toMatchObject({ myLastAt: 1, lastHuman: { at: 2 } });
  });

  test('nobody has acted', () =>
    expect(lastActs([], ME, [])).toEqual({ myLastAt: null, lastHuman: null }));
});
