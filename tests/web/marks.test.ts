import { expect, describe, test } from 'vitest';
import type { Inbox, ItemRow } from '../../src/shared/api.ts';
import { ageOf, applyWrite, withoutItems } from '../../src/web/marks.ts';

const DAY = 86_400_000;
const NOW = Date.UTC(2027, 0, 15, 12);
const row = (id: string, more: Partial<ItemRow> = {}): ItemRow => ({
  id,
  repoId: 'r',
  repo: 'widget',
  number: 1,
  type: 'issue',
  title: id,
  url: `https://example.com/${id}`,
  author: 'someone',
  state: 'open',
  reason: null,
  since: NOW - DAY,
  nudge: false,
  snoozedUntil: null,
  returnedAt: null,
  eventAt: NOW - DAY,
  ...more,
});
const inbox: Inbox = {
  todo: [row('t1'), row('t2')],
  waiting: [row('w1', { since: NOW - 20 * DAY, nudge: true }), row('w2')],
  new: [row('n1'), row('n2', { returnedAt: NOW - DAY })],
  snoozed: [row('s1', { snoozedUntil: NOW + 3 * DAY }), row('s2')],
  hidden: [row('h1')],
};
/** The rows as the page showed them when I clicked. */
const onScreen = (...ids: string[]) => ({
  items: ids.map((id) => ({ id, eventAt: NOW - DAY })),
  shownAt: NOW,
});
const ids = (lists: Inbox) =>
  Object.fromEntries(Object.entries(lists).map(([name, rows]) => [name, rows.map(({ id }) => id)]));

describe('applyWrite', () => {
  test('a snooze moves the rows to the snoozed ones, the first to come back on top', () => {
    const change = { action: 'snooze', until: NOW + DAY } as const;
    const after = applyWrite(inbox, { change, ...onScreen('t1', 'n2') });
    expect(ids(after)).toEqual({
      todo: ['t2'],
      waiting: ['w1', 'w2'],
      new: ['n1'],
      snoozed: ['t1', 'n2', 's1', 's2'],
      hidden: ['h1'],
    });
    expect(after.snoozed[1]).toMatchObject({ snoozedUntil: NOW + DAY, returnedAt: null });
    // The server may already have answered with the same change.
    expect(applyWrite(after, { change, ...onScreen('t1', 'n2') })).toEqual(after);
  });

  test('without a date, they are the last to come back', () => {
    const change = { action: 'snooze', until: null } as const;
    expect(ids(applyWrite(inbox, { change, ...onScreen('w1') })).snoozed).toEqual([
      's1',
      's2',
      'w1',
    ]);
  });

  test('seen takes the news out, and starts the wait again', () => {
    const write = { change: { action: 'seen' }, ...onScreen('n1', 'w1') } as const;
    const after = applyWrite(inbox, write);
    expect(ids(after)).toEqual({ ...ids(inbox), new: ['n2'], waiting: ['w2', 'w1'] });
    expect(after.waiting[1]).toMatchObject({ since: NOW, nudge: false });
  });

  // Which list it goes back to is up to the server.
  test('waking takes the rows out of the snoozed ones', () => {
    const after = applyWrite(inbox, { change: { action: 'wake' }, ...onScreen('s1') });
    expect(ids(after)).toEqual({ ...ids(inbox), snoozed: ['s2'] });
  });
});

describe('hidden rows', () => {
  test('leave every list, even those that have moved on since the click', () => {
    const moved = { ...inbox, new: [row('n1', { eventAt: NOW }), row('n2')] };
    const write = { change: { action: 'hide' }, ...onScreen('t1', 'w2', 'n1') } as const;
    const after = applyWrite(moved, write);
    expect(ids(after)).toEqual({
      todo: ['t2'],
      waiting: ['w1'],
      new: ['n2'],
      snoozed: ['s1', 's2'],
      hidden: ['h1', 't1', 'w2', 'n1'],
    });
    expect(applyWrite(after, write)).toEqual(after);
  });

  // Which list they go back to is up to the server.
  test('shown again, leave the hidden ones', () => {
    const after = applyWrite(inbox, { change: { action: 'show' }, ...onScreen('h1') });
    expect(ids(after)).toEqual({ ...ids(inbox), hidden: [] });
  });
});

// Read again while the change was being written: the server will leave these where they are.
test.each(['snooze', 'seen'] as const)(
  '%s leaves a row that has moved on since the click',
  (action) => {
    const change = action === 'snooze' ? { action, until: null } : { action };
    const moved = { ...inbox, new: [row('n1', { eventAt: NOW }), row('n2')] };
    expect(ids(applyWrite(moved, { change, ...onScreen('n1', 'n2') })).new).toEqual(['n1']);
  }
);

const mark = (itemId: string) => ({ itemId, snooze: null, seenAt: null, hiddenAt: null });

test('only a confirmed batch leaves undo history, even after a later change', () => {
  const batch = Array.from({ length: 500 }, (_, i) => mark(String(i)));
  const undos = [
    { id: 1, previous: [...batch, mark('remaining')] },
    { id: 2, previous: [mark('0'), mark('remaining'), mark('another')] },
  ];
  expect(withoutItems(undos, 1, []).length).toBe(2);
  expect(withoutItems(undos, 1, batch)).toEqual([
    { id: 1, previous: [mark('remaining')] },
    { id: 2, previous: [mark('remaining'), mark('another')] },
  ]);
});

// It holds no ticket: undoing a change of tickets has nothing to take from it.
test('what else can be undone stays on offer', () => {
  const undos = [{ id: 1, previous: [mark('a')] }, { id: 2 }, { id: 3, previous: [mark('a')] }];
  expect(withoutItems(undos, 1, [mark('a')])).toEqual([{ id: 2 }]);
});

test('undoing a change takes its items out of the later ones only', () => {
  const undos = [
    { id: 1, previous: [mark('a')] },
    { id: 2, previous: [mark('a'), mark('b')] },
    { id: 3, previous: [mark('a'), mark('c')] },
    { id: 4, previous: [mark('b')] },
  ];
  // Otherwise undoing the others next would put a state back that is no longer the past.
  expect(withoutItems(undos, 2, undos[1]!.previous)).toEqual([
    { id: 1, previous: [mark('a')] },
    { id: 3, previous: [mark('c')] },
  ]);
});

test.each([
  [0, 'lt_1d'],
  [-60_000, 'lt_1d'], // the clock of a forge may be ahead
  [DAY - 1, 'lt_1d'],
  [DAY, 'd1_7'],
  [7 * DAY - 1, 'd1_7'],
  [7 * DAY, 'w1_2'],
  [14 * DAY - 1, 'w1_2'],
  [14 * DAY, 'gt_2w'],
  [900 * DAY, 'gt_2w'],
])('%i ms ago is in %s', (elapsed, age) => expect(ageOf(NOW - elapsed, NOW)).toBe(age));
