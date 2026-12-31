import { describe, expect, test } from 'vitest';
import { buildView } from '../../src/rules/view.ts';
import type { Repo, Snapshot } from '../../src/shared/model.ts';
import { D, type ItemFields, mine, mk, NOW, OPT, pull } from './build.ts';

type Input = Parameters<typeof buildView>[0];

/** Each repository with its items. */
function world(...repos: [Partial<Repo>, ItemFields[]][]): Snapshot {
  const built = repos.map(([fields, items], r) => {
    const id = `forge.example/${r}`;
    const [, repo] = mk({}, { id, name: `repo-${r}`, ...fields });
    const own = items.map((item, i) => mk({ id: `${id}#${i}`, repoId: id, number: i, ...item })[0]);
    return { repo, items: own };
  });
  return {
    repos: built.map(({ repo }) => repo),
    items: built.flatMap(({ items }) => items),
    spaces: [],
    sources: [],
  };
}

const overview = (snapshot: Snapshot, more: Partial<Input> = {}) =>
  buildView({
    snapshot,
    marks: [],
    visitRef: NOW - 2 * D,
    options: OPT,
    spaceId: null,
    weeks: 4,
    lateMinutes: 120,
    demo: false,
    ...more,
  }).overview();

const sum = (parts: Record<string, number>) => Object.values(parts).reduce((a, b) => a + b, 0);
const assigned = (days: number, more: ItemFields = {}): ItemFields => ({
  createdAt: NOW - days * D,
  assignedAt: NOW - days * D,
  ...more,
});
/** My own pull request, which waits for a review since `days`. */
const inReview = (days: number): ItemFields => ({
  ...mine,
  type: 'pr',
  pr: pull({ reviewPending: true }),
  myLastAt: NOW - days * D,
  lastHuman: { at: NOW - days * D, byMe: true, kind: 'commit' },
});
const bot = (ci: 'success' | 'failure' | 'pending'): ItemFields => ({
  type: 'pr',
  authorIsBot: true,
  pr: pull({ ci: { state: ci, at: NOW - D } }),
});

describe('what needs me', () => {
  const snapshot = world([
    {},
    [
      assigned(0.5),
      { type: 'pr', pr: pull(), reviewRequest: { by: 'me', at: NOW - D } },
      { ...mine, type: 'pr', pr: pull({ conflictSince: NOW - 7 * D }) },
      {
        ...mine,
        type: 'pr',
        pr: pull({ approvedAt: NOW - 28 * D, ci: { state: 'none', at: null } }),
        createdAt: NOW - 28 * D,
      },
    ],
  ]);
  const { boxes, charts } = overview(snapshot);

  test('is cut by what I have to do', () => {
    expect(charts.todo.parts).toEqual({ reply: 1, review: 1, fix: 1, merge: 1 });
    expect(sum(charts.todo.parts)).toBe(boxes.todo.count);
  });

  test('and by age: a bound belongs to the older column', () => {
    expect(charts.todo.ages).toEqual([
      { reply: 1, review: 0, fix: 0, merge: 0 },
      { reply: 0, review: 1, fix: 0, merge: 0 },
      { reply: 0, review: 0, fix: 1, merge: 0 },
      { reply: 0, review: 0, fix: 0, merge: 1 },
    ]);
  });
});

describe('the news', () => {
  const snapshot = world([
    {},
    [
      {}, // opened yesterday
      { lastHuman: { at: NOW - 3_600_000, byMe: false, kind: 'message' } },
      {
        state: 'closed',
        involvesMe: true,
        createdAt: NOW - 20 * D,
        closedAt: NOW - 1.5 * D,
        lastHuman: { at: NOW - 1.5 * D, byMe: false, kind: 'close' },
      },
      // Nothing that someone else did: mine, a robot's, too old, and what does not involve me.
      mine,
      bot('success'),
      { createdAt: NOW - 14 * D, lastHuman: null },
      { state: 'closed', createdAt: NOW - 20 * D, closedAt: NOW - D, lastHuman: null },
    ],
  ]);

  test('are cut by what happened', () => {
    const { boxes, charts } = overview(snapshot);
    expect(charts.new.parts).toEqual({ replies: 1, opened: 1, closed: 1 });
    expect(sum(charts.new.parts)).toBe(boxes.new.count);
  });

  test('have a column a day over two weeks, the last of which are since my visit', () => {
    const { days, unseen } = overview(snapshot).charts.new;
    // Today: the reply. Yesterday: both openings of yesterday, and the closing.
    expect(days).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 1]);
    expect(unseen).toBe(2);
  });

  test.each([
    [null, 0],
    [NOW - 60_000, 1],
    [NOW - 90 * D, 14],
  ])('after a visit at %s, %i columns are unseen', (visitRef, unseen) => {
    expect(overview(snapshot, { visitRef }).charts.new.unseen).toBe(unseen);
  });

  test('a forge whose clock is ahead counts today', () => {
    const ahead = world([{}, [{ createdAt: NOW + 60_000 }]]);
    expect(overview(ahead).charts.new.days.at(-1)).toBe(1);
  });
});

test('what I wait for has a column by how long, the ones to nudge apart', () => {
  const snapshot = world([{ canMerge: false }, [6, 7, 14, 20, 28].map(inReview)]);
  const { boxes, charts } = overview(snapshot);
  expect(charts.nudge.ages).toEqual([
    { nudge: 0, recent: 1 },
    { nudge: 0, recent: 1 },
    { nudge: 2, recent: 0 },
    { nudge: 1, recent: 0 },
  ]);
  expect(charts.nudge.parts).toEqual({ nudge: 3, recent: 2 });
  expect(boxes.nudge).toEqual({ count: 3, waiting: 5 });
});

test('CI has one entry for each repository followed in full, in the order of the map', () => {
  const at = NOW - D;
  const snapshot = world(
    [{ name: 'delta', defaultCi: { state: 'success', at } }, []],
    [{ name: 'alpha', defaultCi: { state: 'failure', at } }, []],
    [{ name: 'bravo', defaultCi: { state: 'pending', at } }, []],
    [{ name: 'charlie', defaultCi: { state: 'success', at }, readable: false }, []],
    [{ name: 'echo', follow: 'mine', defaultCi: { state: 'failure', at } }, [{ involvesMe: true }]]
  );
  const { boxes, charts } = overview(snapshot);
  expect(charts.ci_failed.repos.map(({ name, kind }) => [name, kind])).toEqual([
    ['alpha', 'failed'],
    ['bravo', 'other'],
    ['charlie', 'other'], // green when last read, which proves nothing now
    ['delta', 'green'],
  ]);
  expect(charts.ci_failed.parts).toEqual({ failed: 1, green: 1, other: 2 });
  expect(charts.ci_failed.parts.failed).toBe(boxes.ci_failed.count);
});

test('the robots have a column for each repository, the failing ones first', () => {
  const snapshot = world(
    [{ name: 'green' }, [bot('success'), bot('success'), bot('success')]],
    [{ name: 'red' }, [bot('failure'), bot('pending')]],
    [{ name: 'quiet' }, []]
  );
  const { boxes, charts } = overview(snapshot);
  expect(charts.bots.repos.map(({ name, parts }) => [name, parts])).toEqual([
    ['red', { failed: 1, green: 0, other: 1 }],
    ['green', { failed: 0, green: 3, other: 0 }],
  ]);
  expect(charts.bots.parts).toEqual({ failed: 1, green: 3, other: 1 });
  expect(sum(charts.bots.parts)).toBe(boxes.bots.count);
});

describe('the tickets', () => {
  const snapshot = world([
    {},
    [
      { createdAt: NOW - 10 * D },
      { type: 'pr', pr: pull(), createdAt: NOW - 40 * D },
      { state: 'closed', createdAt: NOW - 40 * D, closedAt: NOW - 3 * D },
      bot('success'),
      { createdAt: NOW + 60_000 },
    ],
  ]);
  const { boxes, charts } = overview(snapshot);

  test('are cut into issues and pull requests', () => {
    expect(charts.tickets.parts).toEqual({ issue: 2, pr: 1 });
    expect(sum(charts.tickets.parts)).toBe(boxes.tickets.count);
  });

  test('have the count of each day of the period, which ends on the figure', () => {
    const { open } = charts.tickets;
    expect(open).toHaveLength(4 * 7 + 1);
    const daysAgo = (d: number) => open.at(-1 - d);
    expect(daysAgo(0)).toBe(boxes.tickets.count);
    // Days 1 and 2: the closed one was already closed.
    expect(daysAgo(2)).toBe(2);
    // Days 3 to 9 go back before it was closed.
    expect(daysAgo(4)).toBe(3);
    // Before the first one was opened.
    expect(daysAgo(11)).toBe(2);
    expect(open[0]).toBe(2);
  });
});

test('the space filter holds for the charts too', () => {
  const failed = { state: 'failure', at: NOW - D } as const;
  const snapshot = world(
    [{ spaceId: 's1' }, [assigned(1), bot('failure')]],
    [{ spaceId: 's2', defaultCi: failed }, [assigned(1), bot('success'), {}]]
  );
  const { charts } = overview(snapshot, { spaceId: 's1' });
  expect(sum(charts.todo.parts)).toBe(1);
  expect(charts.new.days.at(-2)).toBe(1);
  expect(charts.ci_failed.parts).toEqual({ failed: 0, green: 1, other: 0 });
  expect(charts.bots.parts).toEqual({ failed: 1, green: 0, other: 0 });
  expect(charts.tickets.open.at(-1)).toBe(1);
});

describe('what no figure counts, no drawing counts either', () => {
  const failed = { state: 'failure', at: NOW - D } as const;
  const busy: ItemFields[] = [assigned(1), bot('failure'), {}, { state: 'closed', closedAt: NOW }];
  const kept: [Partial<Repo>, ItemFields[]] = [{}, [assigned(3)]];
  const snapshot = world(kept, [{ defaultCi: failed }, busy]);
  const alone = overview(world(kept)).charts;

  test('a ticket that I hid, its days included', () => {
    const marks = snapshot.items
      .filter(({ repoId }) => repoId === 'forge.example/1')
      .map(({ id }) => ({ itemId: id, snooze: null, seenAt: null, hiddenAt: NOW - D }));
    const { charts } = overview(snapshot, { marks });
    // Its repository is still there, with the CI of its main branch.
    expect({ ...charts, ci_failed: alone.ci_failed }).toEqual(alone);
  });

  // Archived or hidden, such a repository is not given to the view, whatever is stored of it.
  test('a repository that is not followed', () => {
    const left = { ...snapshot, repos: snapshot.repos.slice(0, 1) };
    expect(overview(left).charts).toEqual(alone);
  });
});
