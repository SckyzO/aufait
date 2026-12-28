import { describe, expect, test } from 'vitest';
import { place } from '../../src/rules/lists.ts';
import { lastEventAt } from '../../src/rules/snooze.ts';
import type { Item, Mark, Repo } from '../../src/shared/model.ts';
import { D, type ItemFields, mine, mk, NOW, OPT, pull } from './build.ts';

const MIN = 60_000;
const event = ([item, repo]: [Item, Repo]) => lastEventAt(item, repo, OPT);
const snoozed = (known: [Item, Repo], until: number | null): Mark => ({
  itemId: known[0].id,
  snooze: { at: event(known), until },
  seenAt: null,
});

describe('the last event I could know of', () => {
  test('publishing my draft does not turn a known CI failure into a new event', () => {
    const at = NOW - MIN;
    const fields: ItemFields = {
      ...mine,
      createdAt: NOW - 5 * D,
      updatedAt: at,
      type: 'pr',
      pr: pull({ ci: { state: 'failure', at } }),
    };
    const mark = snoozed(mk({ ...fields, draft: true }), NOW + D);
    const published = mk({ ...fields, updatedAt: NOW, myLastAt: NOW });
    expect(place(...published, mark, null, OPT)).toMatchObject({ list: null, snoozed: true });
    expect(mark.snooze?.at).toBe(at);
  });

  test('a review request on a draft is known even before the activity feed catches up', () => {
    const at = NOW - MIN;
    const draft = mk({
      draft: true,
      type: 'pr',
      updatedAt: at,
      pr: pull({ reviewPending: true }),
      reviewRequest: { by: 'me', at },
    });
    expect(event(draft)).toBe(at);
  });

  test.each<[string, ItemFields, number]>([
    ['the opening', { createdAt: NOW - 9 * D, lastHuman: null }, NOW - 9 * D],
    [
      'the last human activity, even without a reason',
      { createdAt: NOW - 9 * D, lastHuman: { at: NOW - 2 * D, byMe: false, kind: 'commit' } },
      NOW - 2 * D,
    ],
    [
      'a reason that is not the first one',
      { ...mine, type: 'pr', assignedAt: NOW - 4 * D, pr: pull({ conflictSince: NOW - D }) },
      NOW - D,
    ],
    [
      'a failure, which nobody wrote',
      { ...mine, type: 'pr', pr: pull({ ci: { state: 'failure', at: NOW - D } }) },
      NOW - D,
    ],
    [
      'my own last act, when only its date is known',
      { createdAt: NOW - 9 * D, myLastAt: NOW - D },
      NOW - D,
    ],
  ])('%s', (_, fields, at) => expect(event(mk(fields))).toBe(at));
});

describe('a snooze', () => {
  // Someone else's issue where I wrote: any message there asks for an answer.
  const base: ItemFields = { createdAt: NOW - 9 * D, myLastAt: NOW - 5 * D };
  const before = mk({ ...base, lastHuman: { at: NOW - 5 * D, byMe: true, kind: 'message' } });
  const message = (at: number, knownAt: number) =>
    mk({ ...base, lastHuman: { at, knownAt, byMe: false, kind: 'message' } });

  // Written at 10:00, snoozed at 10:02, collected at 10:05.
  test.each([
    ['until a date', NOW + D],
    ['until something happens', null],
  ])('%s ends with a message older than the click but collected after it', (_, until) => {
    const mark = snoozed(before, until);
    const [item, repo] = message(NOW - 5 * MIN, NOW);
    expect(place(item, repo, mark, null, OPT)).toMatchObject({ list: 'todo', snoozed: false });
  });

  test.each([
    ['until a date', NOW + D],
    ['until something happens', null],
  ])('%s holds as long as nothing happens', (_, until) => {
    const mineIsLast = mk({ createdAt: NOW - 9 * D, assignedAt: NOW - 9 * D, myLastAt: NOW - D });
    // The clock of a forge may be ahead: the second one is dated after its own collection.
    for (const known of [message(NOW - D, NOW), message(NOW + 3 * MIN, NOW), mineIsLast]) {
      const later = { ...OPT, now: NOW + 5 * MIN };
      const placement = place(...known, snoozed(known, until), null, later);
      expect(placement).toMatchObject({ list: null, snoozed: true });
    }
  });
});
