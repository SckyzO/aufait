import { describe, expect, test } from 'vitest';
import { IDLE, type SubsetKey } from '../../src/shared/api.ts';
import type { Item, Mark, Repo, Snapshot, SourceStatus } from '../../src/shared/model.ts';
import {
  bot,
  closed,
  D,
  type Input,
  type ItemFields,
  mine,
  mk,
  NOW,
  OPT,
  other,
  PERSONAL,
  pull,
  SOURCE,
  titles,
  type View,
  viewOf,
  WORK,
  world,
} from './build.ts';

const W = 7 * D;
const MINUTE = 60_000;
const RED = { state: 'failure', at: NOW - D } as const;

const size = (view: View, key: SubsetKey) => {
  const { items, repos } = view.select(key);
  return items.length + repos.length;
};
const assigned = (days: number, more: ItemFields = {}): ItemFields => ({
  createdAt: NOW - days * D,
  assignedAt: NOW - days * D,
  ...more,
});
const inReview = (days: number): ItemFields => ({
  ...mine,
  type: 'pr',
  pr: pull({ reviewPending: true }),
  myLastAt: NOW - days * D,
  lastHuman: { at: NOW - days * D, byMe: true, kind: 'commit' },
});
// mulberry32: the same seed always gives the same items.
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomInput(seed: number): Pick<Input, 'snapshot' | 'marks'> {
  const random = seeded(seed);
  const chance = (p: number) => random() < p;
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)] as T;
  // Whole days half of the time, to land on the limits.
  const past = (days: number) =>
    NOW - (chance(0.5) ? Math.floor(random() * days) * D : Math.floor(random() * days * D));
  const maybe = (p: number, days: number) => (chance(p) ? past(days) : null);
  const ci = () => ({
    state: pick(['success', 'failure', 'pending', 'none', 'unknown'] as const),
    at: maybe(0.8, 30),
  });

  const repos = Array.from({ length: 25 }, (): [Partial<Repo>, ItemFields[]] => [
    {
      name: pick(['alpha', 'beta', 'gamma', 'delta']),
      follow: pick(['full', 'full', 'mine', 'elsewhere']),
      spaceId: pick([PERSONAL.id, WORK.id, null, 'deleted']),
      canAdmin: chance(0.6),
      canMerge: chance(0.6),
      readable: chance(0.9),
      defaultCi: ci(),
    },
    Array.from({ length: Math.floor(random() * 30) }, (): ItemFields => {
      const createdAt = past(250);
      const state = pick(['open', 'open', 'closed', 'merged'] as const);
      const isPull = state === 'merged' || chance(0.5);
      const authorIsMe = chance(0.3);
      return {
        type: isPull ? 'pr' : 'issue',
        author: pick(['stranger', 'helper-bot']),
        authorIsMe,
        authorIsBot: !authorIsMe && chance(0.2),
        involvesMe: authorIsMe || chance(0.3),
        state,
        draft: isPull && chance(0.2),
        createdAt,
        updatedAt: past(250),
        closedAt: state === 'open' ? null : past(250),
        assignedAt: maybe(0.1, 60),
        mentionedAt: maybe(0.1, 60),
        myLastAt: maybe(0.4, 60),
        lastHuman: {
          at: past(60),
          byMe: chance(0.5),
          kind: pick(['open', 'message', 'review', 'commit'] as const),
        },
        pr: isPull
          ? pull({ ci: ci(), conflictSince: maybe(0.1, 9), reviewPending: chance(0.4) })
          : null,
      };
    }),
  ]);
  const snapshot = world(...repos);
  const marks = snapshot.items
    .filter(() => chance(0.2))
    .map(({ id }) => ({
      itemId: id,
      snooze: chance(0.6) ? { at: past(5), until: pick([NOW + D, NOW - D, null]) } : null,
      seenAt: maybe(0.5, 5),
      hiddenAt: maybe(0.15, 5),
    }));
  return { snapshot, marks };
}

const HAND_MADE: Pick<Input, 'snapshot' | 'marks'> = {
  snapshot: world(
    [{ spaceId: PERSONAL.id, defaultCi: RED }, [assigned(1), {}, bot(), closed(NOW - W)]],
    [{ spaceId: WORK.id, follow: 'mine' }, [{ ...inReview(20), involvesMe: true }, {}, bot()]],
    [{ follow: 'elsewhere' }, [assigned(3, { involvesMe: true }), closed(NOW - D)]],
    [{ spaceId: WORK.id }, []]
  ),
  marks: [],
};

const SEEDS = [1, 2, 3];

describe('every counter equals the rows it opens', () => {
  const inputs: [string, Pick<Input, 'snapshot' | 'marks'>][] = [
    ['nothing', { snapshot: world(), marks: [] }],
    ['a few items', HAND_MADE],
    ...SEEDS.map((seed): [string, Pick<Input, 'snapshot' | 'marks'>] => [
      `random items, seed ${seed}`,
      randomInput(seed),
    ]),
  ];
  const cases = inputs.flatMap(([name, input]) =>
    [null, PERSONAL.id, WORK.id, 'unknown'].flatMap((spaceId) =>
      ([4, 12, 26] as const).map((weeks) => ({ name, input, spaceId, weeks }))
    )
  );

  test.each(cases)('$name, space $spaceId, $weeks weeks', ({ input, spaceId, weeks }) => {
    const v = viewOf(input.snapshot, { marks: input.marks, spaceId, weeks });
    const o = v.overview();
    const inbox = v.inbox();
    const n = (key: SubsetKey) => size(v, key);

    expect({
      todo: n('todo'),
      new: n('new'),
      nudge: n('nudge'),
      waiting: n('waiting'),
      ci_failed: n('ci_failed'),
      bots: n('bots'),
      tickets: n('tickets'),
      asleep: n('asleep'),
    }).toEqual({
      todo: o.boxes.todo.count,
      new: o.boxes.new.count,
      nudge: o.boxes.nudge.count,
      waiting: o.boxes.nudge.waiting,
      ci_failed: o.boxes.ci_failed.count,
      bots: o.boxes.bots.count,
      tickets: o.boxes.tickets.count,
      asleep: o.asleep,
    });
    for (const i of o.idle) expect(n(`idle:${i.bucket}`)).toBe(i.count);
    expect(o.flow).toHaveLength(weeks);
    for (const w of o.flow) {
      expect([n(`opened:${w.weeksAgo}`), n(`closed:${w.weeksAgo}`)]).toEqual([w.opened, w.closed]);
    }
    for (const r of o.repos) expect(n(`repo:${r.id}`)).toBe(r.open);

    const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
    expect(sum(o.idle.map((i) => i.count))).toBe(o.boxes.tickets.count);
    expect(sum(o.repos.map((r) => r.open))).toBe(o.boxes.tickets.count);
    expect(sum(o.repos.map((r) => r.bots))).toBe(o.boxes.bots.count);

    for (const list of ['todo', 'waiting', 'new', 'snoozed', 'hidden'] as const) {
      const rows = { key: list, items: inbox[list], repos: [], bots: [], repo: null };
      expect(v.select(list)).toEqual(rows);
    }
    expect(o.todo).toEqual(inbox.todo.slice(0, 5));

    // The other pages show the same figures.
    const { open, flow, grid, asleep } = v.stock();
    expect(open.at(-1)).toEqual({ weeksAgo: 0, count: o.boxes.tickets.count });
    expect(open.map((w) => w.weeksAgo)).toEqual(o.flow.map((w) => w.weeksAgo));
    expect(flow).toEqual(o.flow);
    expect(asleep.count).toBe(o.asleep);
    // The list leaves out what is snoozed, which the number and what it opens keep.
    const snoozed = new Set(v.inbox().snoozed.map(({ id }) => id));
    const awake = v.select('asleep').items.filter(({ id }) => !snoozed.has(id));
    expect(asleep.first).toEqual(awake.slice(0, 50));
    for (const { weeksAgo, count } of open) {
      expect(o.charts.tickets.open.at(-1 - 7 * weeksAgo)).toBe(count);
    }
    for (const line of grid) {
      expect(sum(Object.values(line.counts))).toBe(n(`repo:${line.repoId}`));
      for (const bucket of IDLE) {
        const cell = v.select(`cell:${bucket}:${line.repoId}`);
        expect(cell.items).toHaveLength(line.counts[bucket]);
        expect(cell.items).toEqual(
          v.select(`idle:${bucket}`).items.filter(({ repoId }) => repoId === line.repoId)
        );
      }
    }
    const states = ['ready', 'failed', 'waiting'] as const;
    expect(sum(states.map((state) => n(`bots_${state}`)))).toBe(o.boxes.bots.count);
    for (const state of states) {
      const rows = v.bots().repos.flatMap((repo) => repo[state]);
      const ids = (list: typeof rows) => list.map(({ id }) => id).sort();
      expect(ids(rows)).toEqual(ids(v.select(`bots_${state}`).items));
      if (state === 'failed') expect(rows).toHaveLength(o.boxes.bots.failed);
    }
    const pages = v.repos();
    expect(pages.repos).toEqual(o.repos);
    for (const r of pages.elsewhere) expect(n(`repo:${r.id}`)).toBe(r.open);

    // One place each, and only the news tell of a return.
    const listed = Object.values(inbox).flat();
    expect(new Set(listed.map(({ id }) => id)).size).toBe(listed.length);
    const back = listed.filter(({ returnedAt }) => returnedAt !== null);
    expect(inbox.new).toEqual(expect.arrayContaining(back));
    const opened = new Map(o.repos.map(({ id }) => [id, v.select(`repo:${id}`).items]));
    for (const row of back) {
      expect(row).toMatchObject({ state: 'open', since: row.returnedAt, snoozedUntil: null });
      const rows = opened.get(row.repoId);
      if (rows) expect(rows).toContainEqual(row);
    }
  });

  test('a snooze whose date has come since my last visit always leads to a list', () => {
    let returns = 0;
    for (const { snapshot, marks } of SEEDS.map(randomInput)) {
      const { todo, waiting, new: news } = viewOf(snapshot, { marks }).inbox();
      const listed = new Set([...todo, ...waiting, ...news].map(({ id }) => id));
      const repos = new Map(snapshot.repos.map((repo) => [repo.id, repo]));
      const items = new Map(snapshot.items.map((item) => [item.id, item]));
      const due = marks.filter(({ itemId, snooze, seenAt, hiddenAt }) => {
        const item = items.get(itemId)!;
        if (item.state !== 'open' || item.authorIsBot || hiddenAt !== null) return false;
        if (repos.get(item.repoId)!.follow !== 'full' && !item.involvesMe) return false;
        return snooze?.until === NOW - D && (seenAt ?? 0) < NOW - D;
      });
      expect(due.length).toBeGreaterThan(0);
      expect(due.filter(({ itemId }) => !listed.has(itemId))).toEqual([]);
      returns += news.filter(({ returnedAt }) => returnedAt === NOW - D).length;
    }
    expect(returns).toBeGreaterThan(0);
  });

  test('together, the random items reach every counter', () => {
    const lists = ['todo', 'waiting', 'nudge', 'new', 'snoozed', 'hidden'];
    const boxes = [...lists, 'ci_failed', 'bots', 'tickets'];
    const weeks = Array.from({ length: 12 }, (_, i) => [`opened:${i}`, `closed:${i}`]).flat();
    const bots = ['bots_ready', 'bots_failed', 'bots_waiting'];
    const keys = [...boxes, ...bots, 'asleep', ...IDLE.map((b) => `idle:${b}`), ...weeks];
    const views = SEEDS.map(randomInput).map(({ snapshot, marks }) => viewOf(snapshot, { marks }));
    const empty = keys.filter((key) => views.every((v) => size(v, key as SubsetKey) === 0));
    expect(empty).toEqual([]);
  });
});

describe('a hidden item', () => {
  const hidden = (itemId: string, more: Partial<Mark> = {}): Mark => ({
    itemId,
    snooze: null,
    seenAt: null,
    hiddenAt: NOW - 3 * D,
    ...more,
  });
  const { snapshot } = HAND_MADE;
  const all = snapshot.items.map(({ id }) => hidden(id));
  const open = snapshot.items.filter(({ state }) => state === 'open').map(({ id }) => id);

  test('counts in no figure, and on no repository of the map', () => {
    const without = viewOf({ ...snapshot, items: [] });
    expect(viewOf(snapshot, { marks: all }).overview()).toEqual(without.overview());
  });

  test('is in no list but that of the hidden, and only while it is open', () => {
    const v = viewOf(snapshot, { marks: all });
    const { hidden: rows, ...others } = v.inbox();
    expect(others).toEqual({ todo: [], waiting: [], new: [], snoozed: [] });
    expect(rows.map(({ id }) => id).sort()).toEqual([...open].sort());
    expect(v.select('hidden').items).toEqual(rows);
    for (const { id } of snapshot.repos) {
      expect(v.select(`repo:${id}`)).toMatchObject({ items: [], bots: [] });
    }
  });

  // Unlike a snooze until the next activity.
  test('never comes back by itself, not even when I am mentioned', () => {
    const [item, repo] = mk({
      mentionedAt: NOW,
      updatedAt: NOW,
      lastHuman: { at: NOW, byMe: false, kind: 'message' },
    });
    const marks = [hidden(item.id, { snooze: { at: NOW - 3 * D, until: null } })];
    const v = viewOf({ repos: [repo], items: [item], spaces: [], sources: [] }, { marks });
    const { hidden: rows, ...others } = v.inbox();
    expect(others).toEqual({ todo: [], waiting: [], new: [], snoozed: [] });
    expect(rows.map(({ id }) => id)).toEqual([item.id]);
  });
});

describe('time slices', () => {
  test('marking a wait seen changes neither stock age nor the opening date', () => {
    const snapshot = world([
      {},
      [{ ...inReview(31), createdAt: NOW - 40 * D, updatedAt: NOW - 31 * D }],
    ]);
    const marks = [{ itemId: snapshot.items[0]!.id, snooze: null, seenAt: NOW, hiddenAt: null }];
    const v = viewOf(snapshot, { marks });
    expect(v.inbox().waiting[0]?.since).toBe(NOW);
    expect(v.select('idle:m1_3').items[0]?.since).toBe(NOW - 31 * D);
    expect(v.select('opened:5').items[0]?.since).toBe(NOW - 40 * D);
  });

  test('a closed row in the opening chart uses the opening, not the closure', () => {
    const fields = { createdAt: NOW - 9 * D, ...other(1, 'close') };
    const snapshot = world([{}, [closed(NOW - D, fields)]]);
    const v = viewOf(snapshot);
    expect(v.select('opened:1').items[0]?.since).toBe(NOW - 9 * D);
    expect(v.select('closed:0').items[0]?.since).toBe(NOW - D);
  });

  const keysOf = (item: ItemFields, keys: SubsetKey[], weeks: Input['weeks'] = 12) => {
    const v = viewOf(world([{}, [item]]), { weeks });
    return keys.filter((key) => size(v, key) === 1);
  };
  const idleKeys = IDLE.map((bucket): SubsetKey => `idle:${bucket}`);

  // prettier-ignore
  test.each([
    ['updated in the future', -D, 'lt_1w'],
    ['now', 0, 'lt_1w'],
    ['before 7 days', 7 * D - 1, 'lt_1w'],
    ['7 days', 7 * D, 'w1_4'],
    ['before 28 days', 28 * D - 1, 'w1_4'],
    ['28 days', 28 * D, 'm1_3'],
    ['before 90 days', 90 * D - 1, 'm1_3'],
    ['90 days', 90 * D, 'm3_6'],
    ['before 180 days', 180 * D - 1, 'm3_6'],
    ['180 days', 180 * D, 'gt_6m'],
    ['years', 2000 * D, 'gt_6m'],
  ])('idle, %s', (_name, age, bucket) => {
    const item = { createdAt: NOW - 3000 * D, updatedAt: NOW - age };
    expect(keysOf(item, idleKeys)).toEqual([`idle:${bucket}`]);
  });

  const weekKeys = (kind: 'opened' | 'closed') =>
    Array.from({ length: 30 }, (_, i): SubsetKey => `${kind}:${i}`);

  // prettier-ignore
  test.each<[string, number, Input['weeks'], number[]]>([
    ['in the future', -D, 12, [0]],
    ['now', 0, 12, [0]],
    ['before 1 week', W - 1, 12, [0]],
    ['1 week', W, 12, [1]],
    ['before 2 weeks', 2 * W - 1, 12, [1]],
    ['last instant of 4 weeks', 4 * W - 1, 4, [3]],
    ['4 weeks', 4 * W, 4, []],
    ['4 weeks, over 12', 4 * W, 12, [4]],
    ['last instant of 26 weeks', 26 * W - 1, 26, [25]],
    ['26 weeks', 26 * W, 26, []],
  ])('opened and closed, %s', (_name, age, weeks, expected) => {
    const opened = { createdAt: NOW - age };
    expect(keysOf(opened, weekKeys('opened'), weeks)).toEqual(expected.map((w) => `opened:${w}`));
    const item = closed(NOW - age, { createdAt: NOW - 3000 * D });
    expect(keysOf(item, weekKeys('closed'), weeks)).toEqual(expected.map((w) => `closed:${w}`));
  });

  test('the weeks come oldest first', () => {
    const { flow } = viewOf(world(), { weeks: 4 }).overview();
    expect(flow.map((w) => w.weeksAgo)).toEqual([3, 2, 1, 0]);
  });

  test('asleep from 180 days, or as the option says', () => {
    const at = (age: number) => ({ createdAt: NOW - 300 * D, updatedAt: NOW - age });
    const snapshot = world([{}, [at(180 * D), at(180 * D - 1), at(100 * D)]]);
    expect(titles(viewOf(snapshot), 'asleep')).toEqual(['0/0']);
    expect(viewOf(snapshot, { options: { ...OPT, asleepDays: 100 } }).overview().asleep).toBe(3);
  });
});

describe('what counts as stock', () => {
  const stock = (snapshot: Snapshot, more: Partial<Input> = {}) => {
    const { boxes, idle, flow, asleep } = viewOf(snapshot, more).overview();
    return { tickets: boxes.tickets, idle, flow, asleep };
  };

  test('snoozing changes no figure of the stock', () => {
    const snapshot = world([{}, [assigned(1), assigned(200), {}]]);
    const marks: Mark[] = snapshot.items.map(({ id }) => ({
      itemId: id,
      snooze: { at: NOW, until: null },
      seenAt: null,
      hiddenAt: null,
    }));
    const v = viewOf(snapshot, { marks });
    expect(viewOf(snapshot).overview().boxes.todo.count).toBe(2);
    expect(v.overview().boxes.todo).toEqual({ count: 0, oldest: null });
    expect(v.inbox().snoozed).toHaveLength(3);
    expect(stock(snapshot, { marks })).toEqual(stock(snapshot));
  });

  test('robots, elsewhere and what others do in a repository followed for my items', () => {
    const snapshot = world(
      [{ follow: 'full' }, [{}, bot(), bot({ ...closed(NOW - D), type: 'pr' }), closed(NOW - D)]],
      [{ follow: 'mine' }, [{ involvesMe: true }, {}, bot({ involvesMe: true }), closed(NOW - D)]],
      [{ follow: 'elsewhere' }, [{ involvesMe: true }, closed(NOW - D, { involvesMe: true })]]
    );
    const v = viewOf(snapshot);
    expect(titles(v, 'tickets').sort()).toEqual(['0/0', '1/0']);
    expect(titles(v, 'opened:0').sort()).toEqual(['0/0', '1/0']);
    expect(titles(v, 'closed:0')).toEqual(['0/3']);
    expect(titles(v, 'bots')).toEqual(['0/1']);
  });

  test('a robot named in the options is one everywhere', () => {
    const byHelper: ItemFields = { type: 'pr', author: 'Helper' };
    const snapshot = world([
      {},
      [
        { ...byHelper, pr: pull({ ci: RED }) },
        { ...byHelper, pr: pull() },
      ],
    ]);
    const { boxes, repos } = viewOf(snapshot, {
      options: { ...OPT, botNames: ['helper'] },
    }).overview();
    expect(boxes.bots).toEqual({ count: 2, failed: 1 });
    expect(boxes.tickets.count).toBe(0);
    expect(repos).toMatchObject([{ state: 'watch', open: 0, bots: 2 }]);
  });

  test('a repository with only robot updates opens on them', () => {
    const v = viewOf(world([{}, [bot()]]));
    expect(v.select('repo:forge.example/0')).toMatchObject({
      items: [],
      bots: [{ id: 'forge.example/0#0' }],
    });
    expect(v.overview().boxes.tickets.count).toBe(0);
  });

  test('a repository with both keeps its updates apart from its tickets', () => {
    const v = viewOf(world([{}, [bot(), {}, bot(closed(NOW - D))]], [{}, [bot()]]));
    const { items, bots } = v.select('repo:forge.example/0');
    expect(items.map(({ title }) => title)).toEqual(['0/1']);
    expect(bots.map(({ title }) => title)).toEqual(['0/0']);
    expect(v.select('bots').bots).toEqual([]);
  });

  test('a row says the last event it was drawn with', () => {
    const v = viewOf(world([{}, [{ involvesMe: true, mentionedAt: NOW - 60_000 }]]));
    expect(v.inbox().todo).toMatchObject([{ eventAt: NOW - 60_000 }]);
  });

  test('an issue opened by a robot is not a pull request to merge', () => {
    const { boxes, repos } = viewOf(world([{}, [{ authorIsBot: true }]])).overview();
    expect(boxes.bots.count).toBe(0);
    expect(repos).toMatchObject([{ state: 'calm', open: 0, bots: 0 }]);
  });
});

describe('order of the lists', () => {
  test('the oldest request still shows across a very large backlog', () => {
    const snapshot = world([{}, []]);
    const repoId = 'forge.example/0';
    const [item] = mk({ repoId, ...assigned(4) });
    snapshot.items = Array.from({ length: 150_000 }, (_, number) => ({
      ...item,
      number,
      id: `${repoId}#${number}`,
    }));
    const v = viewOf(snapshot);
    expect(v.overview().boxes.todo).toEqual({ count: 150_000, oldest: NOW - 4 * D });
    expect(size(v, 'todo')).toBe(150_000);
  });

  test('requests from others come before my pull requests, the oldest first', () => {
    const myPull = (p: Parameters<typeof pull>[0], more: ItemFields = {}): ItemFields => ({
      ...mine,
      createdAt: NOW - 50 * D,
      type: 'pr',
      pr: pull(p),
      ...more,
    });
    const snapshot = world([
      {},
      [
        myPull({ ci: { state: 'failure', at: NOW - 40 * D } }),
        assigned(2),
        myPull({ conflictSince: NOW - 45 * D }),
        assigned(9),
        myPull({}, other(5)), // someone wrote to me on it: a request like the others
      ],
    ]);
    const v = viewOf(snapshot);
    expect(titles(v, 'todo')).toEqual(['0/3', '0/4', '0/1', '0/2', '0/0']);
    expect(v.overview().boxes.todo).toEqual({ count: 5, oldest: NOW - 45 * D });
  });

  test('five items at most on the overview, all of them in the inbox', () => {
    const v = viewOf(world([{}, [1, 2, 3, 4, 5, 6].map((days) => assigned(days))]));
    expect(v.overview().todo.map((row) => row.title)).toEqual(['0/5', '0/4', '0/3', '0/2', '0/1']);
    expect(v.inbox().todo).toHaveLength(6);
  });

  test('waiting: the oldest first, and only some to nudge', () => {
    const v = viewOf(world([{}, [inReview(3), inReview(20), inReview(14)]]));
    expect(titles(v, 'waiting')).toEqual(['0/1', '0/2', '0/0']);
    expect(titles(v, 'nudge')).toEqual(['0/1', '0/2']);
    expect(v.overview().boxes.nudge).toEqual({ count: 2, waiting: 3 });
  });

  test('news: the latest first', () => {
    const since = (hours: number) => ({ createdAt: NOW - (hours * D) / 24 });
    const v = viewOf(world([{}, [since(5), since(1), since(9)]]));
    expect(titles(v, 'new')).toEqual(['0/1', '0/0', '0/2']);
  });

  test('snoozed: the next to come back first, then those without a date', () => {
    const snapshot = world([{}, [assigned(3), assigned(2), assigned(1)]]);
    const until = [null, NOW + 2 * D, NOW + D];
    const marks = snapshot.items.map(({ id }, i) => ({
      itemId: id,
      snooze: { at: NOW, until: until[i] ?? null },
      seenAt: null,
      hiddenAt: null,
    }));
    const { snoozed } = viewOf(snapshot, { marks }).inbox();
    expect(snoozed.map((row) => [row.title, row.snoozedUntil])).toEqual([
      ['0/2', NOW + D],
      ['0/1', NOW + 2 * D],
      ['0/0', null],
    ]);
  });

  test('two items of the same date always come in the same order', () => {
    const snapshot = world([{}, [assigned(1), assigned(1), {}, {}]]);
    const reversed = { ...snapshot, items: snapshot.items.toReversed() };
    const inbox = viewOf(snapshot).inbox();
    expect([inbox.todo.length, inbox.new.length]).toEqual([2, 2]);
    expect(viewOf(reversed).inbox()).toEqual(inbox);
  });
});

describe('repositories', () => {
  const names = (view: View) => view.overview().repos.map(({ name }) => name);

  test('sorted by space, as the spaces are ordered, then by name', () => {
    const snapshot = world(
      [{ name: 'zebra' }, []],
      [{ name: 'beta', spaceId: WORK.id }, []],
      [{ name: 'Gamma', spaceId: PERSONAL.id }, []],
      [{ name: 'delta', spaceId: PERSONAL.id }, []],
      [{ name: 'apple', spaceId: 'deleted' }, []],
      [{ name: 'alpha', spaceId: WORK.id }, []]
    );
    expect(names(viewOf(snapshot))).toEqual(['delta', 'Gamma', 'alpha', 'beta', 'apple', 'zebra']);
    const swapped = { ...snapshot, spaces: [WORK, PERSONAL] };
    expect(names(viewOf(swapped)).slice(0, 2)).toEqual(['alpha', 'beta']);
  });

  test('the same name twice: by owner, then always in the same order', () => {
    const named = (owner: string): [Partial<Repo>, ItemFields[]] => [{ name: 'site', owner }, []];
    const snapshot = world(named('zoe'), named('bob'), named('bob'));
    const ids = ['forge.example/1', 'forge.example/2', 'forge.example/0'];
    for (const repos of [snapshot.repos, snapshot.repos.toReversed()]) {
      expect(
        viewOf({ ...snapshot, repos })
          .overview()
          .repos.map(({ id }) => id)
      ).toEqual(ids);
    }
  });

  test('a change of state moves nothing', () => {
    const calm = world([{ name: 'a' }, []], [{ name: 'b' }, []], [{ name: 'c', pinned: true }, []]);
    const busy = world(
      [{ name: 'a' }, []],
      [{ name: 'b', defaultCi: RED }, []],
      [{ name: 'c', pinned: true }, [assigned(1)]]
    );
    expect(names(viewOf(calm))).toEqual(['a', 'b', 'c']);
    expect(names(viewOf(busy))).toEqual(['a', 'b', 'c']);
  });

  test('the red ones, whatever their state, and the first of them', () => {
    const snapshot = world(
      [{ name: 'zebra', defaultCi: RED }, []],
      [{ name: 'busy', defaultCi: RED }, [assigned(1)]],
      [{ name: 'green' }, []]
    );
    const v = viewOf(snapshot);
    expect(v.overview().boxes.ci_failed).toEqual({ count: 2, first: 'busy' });
    expect(v.select('ci_failed').repos.map((r) => [r.name, r.state])).toEqual([
      ['busy', 'todo'],
      ['zebra', 'ci_failed'],
    ]);
  });

  test('only the followed ones, and those with an item of mine', () => {
    const snapshot = world(
      [{ name: 'full' }, []],
      [{ name: 'mine', follow: 'mine' }, [{ involvesMe: true }]],
      [{ name: 'mine-without-item', follow: 'mine' }, [{}, closed(NOW - D, { involvesMe: true })]],
      [{ name: 'elsewhere', follow: 'elsewhere' }, [assigned(1, { involvesMe: true })]]
    );
    const v = viewOf(snapshot);
    expect(names(v)).toEqual(['full', 'mine']);
    expect(titles(v, 'todo')).toEqual(['3/0']);
    expect(titles(v, 'closed:0')).toEqual(['2/1']);
  });

  test('a row says all there is to show', () => {
    const snapshot = world([{ spaceId: WORK.id, pinned: true }, [assigned(1), {}, bot()]]);
    expect(viewOf(snapshot).overview().repos).toEqual([
      {
        id: 'forge.example/0',
        owner: 'acme',
        name: 'repo-0',
        url: 'https://forge.example/acme/widget',
        kind: 'forgejo',
        spaceId: WORK.id,
        pinned: true,
        readable: true,
        state: 'todo',
        reasons: [{ code: 'todo', count: 1 }],
        ciUnknown: false,
        open: 2,
        bots: 1,
        sourceId: 'source',
        follow: 'full',
        ci: 'success',
        activeAt: NOW - D,
      },
    ]);
  });
});

test('a row of an item says all there is to show', () => {
  expect(viewOf(world([{}, [assigned(1)]])).inbox().todo).toEqual([
    {
      id: 'forge.example/0#0',
      repoId: 'forge.example/0',
      repo: 'repo-0',
      number: 0,
      type: 'issue',
      title: '0/0',
      url: 'https://forge.example/acme/widget/1',
      author: 'stranger',
      state: 'open',
      reason: 'assigned',
      since: NOW - D,
      nudge: false,
      snoozedUntil: null,
      returnedAt: null,
      eventAt: NOW - D,
    },
  ]);
});

test('an item that is back is one more news, and changes nothing else', () => {
  const quiet = { createdAt: NOW - 9 * D, updatedAt: NOW - 9 * D, ...mine };
  const snapshot = world([{}, [quiet, { createdAt: NOW - D / 2 }]]);
  const snooze = { at: NOW - 5 * D, until: NOW - D / 4 };
  const marks = [{ itemId: 'forge.example/0#0', snooze, seenAt: null, hiddenAt: null }];
  const before = viewOf(snapshot).overview();
  const v = viewOf(snapshot, { marks });
  expect(v.inbox().new.map((row) => [row.title, row.since, row.returnedAt])).toEqual([
    ['0/0', NOW - D / 4, NOW - D / 4],
    ['0/1', NOW - D / 2, null],
  ]);
  // One more news in the figure, so in its parts too.
  const { new: news } = before.charts;
  expect(v.overview()).toEqual({
    ...before,
    boxes: { ...before.boxes, new: { count: 2 } },
    charts: { ...before.charts, new: { ...news, parts: { ...news.parts, opened: 2 } } },
  });
});

test('a snooze that has ended leaves no date on the row', () => {
  const snapshot = world([{}, [assigned(1)]]);
  const snooze = { at: NOW - D / 2, until: NOW };
  const marks = [{ itemId: 'forge.example/0#0', snooze, seenAt: null, hiddenAt: null }];
  expect(viewOf(snapshot, { marks }).inbox().todo).toMatchObject([{ snoozedUntil: null }]);
});

describe('filter by space', () => {
  test('old snoozes respect the current scope of each repository in the space', () => {
    const items = [{}, { involvesMe: true }, bot({ involvesMe: true })];
    const snapshot = world(
      [{ follow: 'full', spaceId: WORK.id }, items],
      [{ follow: 'mine', spaceId: WORK.id }, items],
      [{ follow: 'elsewhere', spaceId: WORK.id }, items],
      [{ follow: 'full', spaceId: PERSONAL.id }, items]
    );
    const marks = snapshot.items.map(({ id }) => ({
      itemId: id,
      snooze: { at: NOW, until: NOW + D },
      seenAt: null,
      hiddenAt: null,
    }));
    const v = viewOf(snapshot, { marks, spaceId: WORK.id });
    expect(titles(v, 'snoozed')).toEqual(['0/0', '0/1', '1/1', '2/1']);
    expect(titles(v, 'tickets')).toEqual(['0/0', '0/1', '1/1']);
  });

  const content = (spaceId: string): [Partial<Repo>, ItemFields[]] => [
    { spaceId, defaultCi: RED },
    [
      assigned(1),
      inReview(20),
      {},
      bot({ pr: pull({ ci: RED }) }),
      closed(NOW - D),
      { createdAt: NOW - 300 * D, updatedAt: NOW - 200 * D, ...inReview(1) },
    ],
  ];

  test('applies to every figure and every list', () => {
    const alone = world(content(PERSONAL.id));
    const both = world(content(PERSONAL.id), content(WORK.id));
    const marks = [
      {
        itemId: 'forge.example/1#2',
        snooze: { at: NOW, until: null },
        seenAt: null,
        hiddenAt: null,
      },
    ];
    const filtered = viewOf(both, { marks, spaceId: PERSONAL.id });
    const expected = viewOf(alone);
    expect(size(viewOf(both, { marks }), 'todo')).toBe(2);
    expect(size(filtered, 'todo')).toBe(1);
    expect(filtered.overview()).toEqual(expected.overview());
    expect(filtered.inbox()).toEqual(expected.inbox());
    expect(size(filtered, 'repo:forge.example/1')).toBe(0);
  });

  test('applies to an item from elsewhere, which keeps the name of its repository', () => {
    const elsewhere = { name: 'far', follow: 'elsewhere', spaceId: WORK.id } as const;
    const snapshot = world([elsewhere, [assigned(1, { involvesMe: true })]]);
    for (const spaceId of [null, WORK.id]) {
      expect(viewOf(snapshot, { spaceId }).inbox().todo).toMatchObject([{ repo: 'far' }]);
    }
    expect(viewOf(snapshot, { spaceId: PERSONAL.id }).inbox().todo).toEqual([]);
  });

  test('the spaces and the sources do not depend on it', () => {
    const o = viewOf(world(), { spaceId: WORK.id }).overview();
    expect(o.spaces).toEqual([PERSONAL, WORK]);
    expect(o.sources).toHaveLength(1);
  });
});

describe('late sources', () => {
  const lateOf = (source: Partial<SourceStatus>) => {
    const snapshot = { ...world(), sources: [{ ...SOURCE, ...source }] };
    return viewOf(snapshot)
      .overview()
      .sources.map((s) => s.late);
  };
  // prettier-ignore
  test.each<[string, Partial<SourceStatus>, boolean]>([
    ['up to date', {}, false],
    ['exactly at the limit', { lastSuccessAt: NOW - 120 * MINUTE }, false],
    ['past the limit', { lastSuccessAt: NOW - 120 * MINUTE - 1 }, true],
    ['never synchronised', { lastSuccessAt: null }, true],
    ['token refused a moment ago', { problem: 'unauthorized' }, true],
    ['no access, a moment ago', { problem: 'no_access' }, true],
    ['token that cannot be decrypted', { problem: 'token_unreadable' }, true],
    ['unreachable, but not for long', { problem: 'unreachable' }, false],
    ['out of quota, but not for long', { problem: 'rate_limited' }, false],
    ['failing forge, but not for long', { problem: 'forge_error' }, false],
    ['paused', { paused: true, lastSuccessAt: null, problem: 'unauthorized' }, false],
  ])('%s', (_name, source, late) => {
    expect(lateOf(source)).toEqual([late]);
  });
});

describe('nothing to show is not an error', () => {
  const EMPTY = { items: [], repos: [], bots: [] };
  const NO_GESTURE = { reply: 0, review: 0, fix: 0, merge: 0 };
  const NO_WAIT = { nudge: 0, recent: 0 };
  const NO_CI = { failed: 0, green: 0, other: 0 };
  const zeros = (length: number) => Array.from({ length }, () => 0);

  test('no repository, no source', () => {
    const v = viewOf({ repos: [], items: [], spaces: [], sources: [] }, { visitRef: null });
    expect(v.overview()).toEqual({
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
        todo: { parts: NO_GESTURE, ages: [NO_GESTURE, NO_GESTURE, NO_GESTURE, NO_GESTURE] },
        new: { parts: { replies: 0, opened: 0, closed: 0 }, days: zeros(14), unseen: 0 },
        nudge: { parts: NO_WAIT, ages: [NO_WAIT, NO_WAIT, NO_WAIT, NO_WAIT] },
        ci_failed: { parts: NO_CI, repos: [] },
        bots: { parts: NO_CI, repos: [] },
        tickets: { parts: { issue: 0, pr: 0 }, open: zeros(12 * 7 + 1) },
      },
      todo: [],
      flow: Array.from({ length: 12 }, (_, i) => ({ weeksAgo: 11 - i, opened: 0, closed: 0 })),
      repos: [],
      idle: IDLE.map((bucket) => ({ bucket, count: 0 })),
      asleep: 0,
    });
    expect(v.inbox()).toEqual({ todo: [], waiting: [], new: [], snoozed: [], hidden: [] });
  });

  test.each([
    'nope',
    '',
    'repo:nope',
    'idle:nope',
    'opened:-1',
    'opened:00',
    'opened:12',
    'closed:',
    'constructor',
  ])('unknown key "%s"', (key) => {
    const v = viewOf(HAND_MADE.snapshot);
    expect(v.select(key as SubsetKey)).toEqual({ key, ...EMPTY, repo: null });
  });

  test('an unknown space', () => {
    const v = viewOf(HAND_MADE.snapshot, { spaceId: 'nope' });
    expect(v.overview().repos).toEqual([]);
    expect(v.inbox()).toEqual({ todo: [], waiting: [], new: [], snoozed: [], hidden: [] });
  });

  test('an item whose repository is gone, a repository whose source is gone', () => {
    const orphan: Item = { ...mk(assigned(1))[0], repoId: 'gone' };
    const { repos } = world([{}, []]);
    const v = viewOf({ repos, items: [orphan], spaces: [], sources: [] });
    expect(v.inbox().todo).toEqual([]);
    expect(v.overview().repos).toMatchObject([{ kind: '', state: 'calm' }]);
  });
});
