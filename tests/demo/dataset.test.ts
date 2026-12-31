import { createHash } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { createDemo } from '../../src/demo/dataset.ts';
import { place } from '../../src/rules/lists.ts';
import { lastEventAt } from '../../src/rules/snooze.ts';
import { buildView } from '../../src/rules/view.ts';
import { IDLE, type SubsetKey } from '../../src/shared/api.ts';
import { REASONS, type Item, type Repo } from '../../src/shared/model.ts';
import { DEFAULT_SETTINGS } from '../../src/shared/settings.ts';

const D = 86_400_000;
const MINUTE = 60_000;
const NOW = Date.UTC(2026, 0, 12, 7, 30); // a Monday morning
const OPT = { ...DEFAULT_SETTINGS.rules, now: NOW };

type Demo = ReturnType<typeof createDemo>;

const normal = createDemo(NOW, 'normal');
const empty = createDemo(NOW, 'empty');
const late = createDemo(NOW, 'late');

const repoOf = ({ snapshot }: Demo) => {
  const byId = new Map(snapshot.repos.map((repo) => [repo.id, repo]));
  return (item: Item): Repo => byId.get(item.repoId)!;
};

function placed(demo: Demo) {
  const repo = repoOf(demo);
  const marks = new Map(demo.marks.map((mark) => [mark.itemId, mark]));
  return demo.snapshot.items.map((item) => ({
    item,
    ...place(item, repo(item), marks.get(item.id) ?? null, demo.visit.reference, OPT),
  }));
}

const inList = (demo: Demo, list: 'todo' | 'waiting' | 'new') =>
  placed(demo).filter((p) => p.list === list);

/** What the "Tickets" box will count: open, by people, in what I follow. */
function tickets(demo: Demo): Item[] {
  const repo = repoOf(demo);
  return demo.snapshot.items.filter(
    (item) =>
      item.state === 'open' &&
      !item.authorIsBot &&
      (repo(item).follow === 'full' || (repo(item).follow === 'mine' && item.involvesMe))
  );
}

function datesOf({ snapshot, marks, visit }: Demo): number[] {
  return [
    visit.reference,
    visit.lastRequestAt,
    ...snapshot.sources.map((source) => source.lastSuccessAt),
    ...snapshot.repos.map((repo) => repo.defaultCi.at),
    ...marks.flatMap((mark) => [mark.snooze?.at, mark.seenAt]),
    ...snapshot.items.flatMap((item) => [
      item.createdAt,
      item.updatedAt,
      item.closedAt,
      item.assignedAt,
      item.reviewRequest?.at,
      item.mentionedAt,
      item.myLastAt,
      item.lastHuman?.at,
      item.lastHuman?.knownAt,
      item.pr?.ci.at,
      item.pr?.conflictSince,
      item.pr?.changesRequestedAt,
      item.pr?.approvedAt,
    ]),
  ].filter((date): date is number => typeof date === 'number');
}

/** Events per rolling week, this week first. */
function perWeek(dates: (number | null)[], weeks = 12): number[] {
  const counts = Array<number>(weeks).fill(0);
  for (const date of dates) {
    const week = date === null ? weeks : Math.floor((NOW - date) / (7 * D));
    if (week < weeks) counts[week]! += 1;
  }
  return counts;
}

test('the same call gives the same data, whatever was asked before', () => {
  expect(createDemo(NOW, 'normal')).toEqual(normal);
  expect(createDemo(NOW, 'late')).toEqual(late);
});

test('every date moves with now', () => {
  const shift = 40 * D + 5 * MINUTE;
  const later = createDemo(NOW + shift, 'normal');
  expect(datesOf(later)).toEqual(datesOf(normal).map((date) => date + shift));
});

describe.each([
  ['normal', normal],
  ['empty', empty],
  ['late', late],
])('%s holds together', (_, demo) => {
  const { snapshot, marks } = demo;

  test('no date is in the future', () => {
    expect(datesOf(demo).filter((date) => date > NOW)).toEqual([]);
  });

  test('dates of an item agree with each other', () => {
    const wrong = snapshot.items.filter(
      (item) =>
        item.updatedAt < item.createdAt ||
        (item.closedAt !== null) !== (item.state !== 'open') ||
        (item.closedAt !== null && item.closedAt < item.createdAt) ||
        (item.lastHuman !== null &&
          (item.lastHuman.knownAt < item.lastHuman.at ||
            item.lastHuman.at < item.createdAt ||
            item.updatedAt < item.lastHuman.at))
    );
    expect(wrong).toEqual([]);
  });

  test('ids are unique and every reference resolves', () => {
    const ids = (list: { id: string }[]) => new Set(list.map((x) => x.id));
    const repos = ids(snapshot.repos);
    const items = ids(snapshot.items);
    expect(repos.size).toBe(snapshot.repos.length);
    expect(items.size).toBe(snapshot.items.length);
    expect(snapshot.items.filter((i) => i.id !== `${i.repoId}#${i.number}`)).toEqual([]);
    expect(snapshot.items.filter((i) => !repos.has(i.repoId))).toEqual([]);
    expect(marks.filter((m) => !items.has(m.itemId))).toEqual([]);
    const sources = ids(snapshot.sources);
    const spaces = ids(snapshot.spaces);
    expect(snapshot.repos.filter((r) => !sources.has(r.sourceId))).toEqual([]);
    expect(snapshot.repos.filter((r) => r.spaceId !== null && !spaces.has(r.spaceId))).toEqual([]);
  });

  test('every address is under example.com', () => {
    const addresses = JSON.stringify(demo).match(/https?:\/\/[^/"\s]+/g)!;
    expect(addresses.filter((a) => !/^https:\/\/([a-z]+\.)?example\.com$/.test(a))).toEqual([]);
  });

  test('numbers grow with the date of opening', () => {
    const wrong = snapshot.repos.filter((repo) => {
      const own = snapshot.items.filter((i) => i.repoId === repo.id);
      const dates = own.sort((a, b) => a.number - b.number).map((i) => i.createdAt);
      return dates.some((date, n) => n > 0 && date < dates[n - 1]!);
    });
    expect(wrong).toEqual([]);
  });
});

describe('the normal day', () => {
  const { snapshot } = normal;

  test('has a hundred repositories and about 140 open tickets', () => {
    expect(snapshot.repos).toHaveLength(100);
    expect(tickets(normal).length).toBeGreaterThanOrEqual(130);
    expect(tickets(normal).length).toBeLessThanOrEqual(150);
    expect(snapshot.spaces.map((s) => s.name)).toEqual(['Personal', 'Work']);
    expect(snapshot.sources.map((s) => s.name)).toEqual(['GitHub', 'Forgejo at home']);
  });

  test.each(REASONS)('has something to do because of %s', (code) => {
    expect(inList(normal, 'todo').map((p) => p.reasons[0]!.code)).toContain(code);
  });

  test('reads like an ordinary day', () => {
    const counts = {
      todo: inList(normal, 'todo').length,
      new: inList(normal, 'new').length,
      waiting: inList(normal, 'waiting').length,
      nudge: inList(normal, 'waiting').filter((p) => p.nudge).length,
    };
    expect(counts.todo).toBeGreaterThanOrEqual(9);
    expect(counts.todo).toBeLessThanOrEqual(15);
    expect(counts.new).toBeGreaterThanOrEqual(6);
    expect(counts.new).toBeLessThanOrEqual(14);
    expect(counts.waiting).toBeGreaterThanOrEqual(8);
    expect(counts.waiting).toBeLessThanOrEqual(20);
    expect(counts.nudge).toBeGreaterThanOrEqual(2);
    expect(counts.nudge).toBeLessThanOrEqual(5);
    expect(normal.visit).toEqual({ reference: NOW - D, lastRequestAt: NOW - D });
  });

  test('has snoozed items, dated and until something happens', () => {
    const snoozed = placed(normal).filter((p) => p.snoozed);
    expect(snoozed).toHaveLength(2);
    expect(normal.marks.some((m) => m.snooze?.until === null)).toBe(true);
    expect(normal.marks.some((m) => typeof m.snooze?.until === 'number')).toBe(true);
  });

  test('has a snooze that ended since the last visit, back in the news', () => {
    const back = inList(normal, 'new').filter((p) => p.returnedAt !== null);
    expect(back).toHaveLength(1);
    expect(back[0]!.returnedAt).toBeGreaterThan(normal.visit.reference!);
    expect(back[0]!.returnedAt).toBeLessThan(NOW);
    expect(normal.marks).toHaveLength(3);
  });

  test('the initial snoozes remember the last known event', () => {
    const repo = repoOf(normal);
    for (const mark of normal.marks) {
      const item = snapshot.items.find(({ id }) => id === mark.itemId)!;
      expect(mark.snooze?.at).toBe(lastEventAt(item, repo(item), OPT));
    }
  });

  test('has repositories followed elsewhere, unreadable and without a known CI', () => {
    expect(snapshot.repos.some((r) => r.follow === 'elsewhere')).toBe(true);
    expect(snapshot.repos.some((r) => !r.readable)).toBe(true);
    expect(snapshot.repos.some((r) => r.readable && r.defaultCi.state === 'unknown')).toBe(true);
    for (const source of snapshot.sources) {
      expect(source.unreadableRepos).toBe(
        snapshot.repos.filter((r) => r.sourceId === source.id && !r.readable).length
      );
    }
  });

  test('has tickets of every age', () => {
    const ages = tickets(normal).map((i) => (NOW - i.updatedAt) / D);
    for (const [from, to] of [
      [0, 7],
      [7, 28],
      [28, 90],
      [90, 180],
      [180, 9999],
    ]) {
      expect(ages.filter((a) => a >= from! && a < to!).length).toBeGreaterThan(3);
    }
  });

  test('has a few busy repositories and many quiet ones', () => {
    const open = snapshot.repos
      .map((r) => tickets(normal).filter((i) => i.repoId === r.id).length)
      .sort((a, b) => b - a);
    expect(open.slice(0, 6).reduce((a, b) => a + b, 0)).toBeGreaterThan(tickets(normal).length / 3);
    expect(open.filter((n) => n === 0).length).toBeGreaterThan(50);
  });

  test.each(['createdAt', 'closedAt'] as const)('has a slow and a heavy week of %s', (field) => {
    const weeks = perWeek(snapshot.items.map((i) => i[field]));
    const mean = weeks.reduce((a, b) => a + b, 0) / weeks.length;
    expect(Math.min(...weeks)).toBeLessThan(mean / 2);
    expect(Math.max(...weeks)).toBeGreaterThan(mean * 1.6);
  });

  test('never shows the same title on two open tickets', () => {
    const titles = tickets(normal).map((i) => i.title);
    expect(titles.filter((title, n) => titles.indexOf(title) !== n)).toEqual([]);
  });

  test('has titles a screen must not trip over', () => {
    const titles = tickets(normal).map((i) => i.title);
    expect(titles.some((t) => t.includes('<img src=x onerror=alert(1)>'))).toBe(true);
    expect(titles.some((t) => /\S{250}/.test(t))).toBe(true);
    expect(titles.some((t) => /\p{Script=Arabic}/u.test(t))).toBe(true);
    expect(titles.some((t) => /\p{Extended_Pictographic}/u.test(t))).toBe(true);
  });
});

test('a day with nothing to do keeps its stock and its history', () => {
  for (const list of ['todo', 'waiting', 'new'] as const) expect(inList(empty, list)).toEqual([]);
  expect(tickets(empty).length).toBeGreaterThan(100);
  const closed = perWeek(empty.snapshot.items.map((i) => i.closedAt));
  expect(closed.filter((n) => n > 0).length).toBeGreaterThan(10);
});

test('the late source stopped 11 days ago and nothing newer came from it', () => {
  const [github, forge] = late.snapshot.sources;
  expect(NOW - github!.lastSuccessAt!).toBeLessThan(15 * MINUTE);
  expect(github!.problem).toBeNull();
  expect(NOW - forge!.lastSuccessAt!).toBe(11 * D);
  expect(forge!.problem).toBe('unreachable');

  const repos = new Set(
    late.snapshot.repos.filter((r) => r.sourceId === forge!.id).map((r) => r.id)
  );
  const items = late.snapshot.items.filter((i) => repos.has(i.repoId));
  expect(items.length).toBeGreaterThan(5);
  const dates = datesOf({
    ...late,
    marks: [],
    visit: { reference: null, lastRequestAt: null },
    snapshot: {
      ...late.snapshot,
      sources: [],
      repos: late.snapshot.repos.filter((r) => repos.has(r.id)),
      items,
    },
  });
  expect(dates.filter((date) => date > forge!.lastSuccessAt!)).toEqual([]);
});

test('a size can be asked for', () => {
  const { snapshot } = createDemo(NOW, 'normal', { repos: 300, items: 10_000 });
  expect(snapshot.repos).toHaveLength(300);
  expect(new Set(snapshot.repos.map((r) => `${r.url}`)).size).toBe(300);
  const open = snapshot.items.filter((i) => i.state === 'open' && !i.authorIsBot);
  expect(open).toHaveLength(10_000);
});

const viewOf = ({ snapshot, marks, visit }: Demo) =>
  buildView({
    snapshot,
    marks,
    visitRef: visit.reference,
    options: OPT,
    spaceId: null,
    weeks: 12,
    lateMinutes: DEFAULT_SETTINGS.alerts.lateMinutes,
    demo: true,
  });

describe('on screen', () => {
  const view = viewOf(normal);
  const { repos } = view.overview();

  test.each(['todo', 'ci_failed', 'watch', 'open', 'calm'] as const)(
    'has a repository in state %s',
    (state) => expect(repos.map((r) => r.state)).toContain(state)
  );

  test.each(['todo', 'ci_failed', 'pr_blocked', 'bot_failed', 'idle'] as const)(
    'has a repository because of %s',
    (code) => expect(repos.flatMap((r) => r.reasons.map((x) => x.code))).toContain(code)
  );

  test('has a repository with a known CI and one without', () => {
    expect(new Set(repos.map((r) => r.ciUnknown))).toEqual(new Set([true, false]));
  });

  test.each<SubsetKey>([
    'todo',
    'waiting',
    'nudge',
    'new',
    'snoozed',
    'ci_failed',
    'bots',
    'tickets',
    'asleep',
    ...IDLE.map((bucket) => `idle:${bucket}` as const),
  ])('has something behind %s', (key) => {
    const { items, repos } = view.select(key);
    expect(items.length + repos.length).toBeGreaterThan(0);
  });

  test('has nothing to do on the empty day, and full graphs', () => {
    const { boxes, flow, idle } = viewOf(empty).overview();
    expect([boxes.todo.count, boxes.new.count, boxes.nudge.count, boxes.nudge.waiting]).toEqual([
      0, 0, 0, 0,
    ]);
    expect(flow.filter((w) => w.opened > 0 && w.closed > 0).length).toBeGreaterThan(10);
    expect(idle.filter((bucket) => bucket.count > 0)).toHaveLength(IDLE.length);
  });

  test.each([
    ['normal', normal, []],
    ['late', late, ['Forgejo at home']],
  ])('names the late sources of the %s day', (_, demo, names) => {
    const { sources } = viewOf(demo).overview();
    expect(sources.filter((s) => s.late).map((s) => s.name)).toEqual(names);
  });
});

test('300 repositories and 10,000 open items make an overview in under 500 ms', () => {
  const demo = createDemo(NOW, 'normal', { repos: 300, items: 10_000 });
  const start = performance.now();
  viewOf(demo).overview();
  expect(performance.now() - start).toBeLessThan(500);
});

// What the Overview, the Inbox and their lists gave in 0.2.0, taken before the other pages were
// computed. To change only along with a rule or the demonstration, on purpose.
const AS_IN_0_2_0 = {
  normal: '40a2960bdef45566d3a11600f8d259c86fbf5314b2ebbd25240f84a7e56dbf18',
  empty: 'a47171b11c5c06ef922329816e5255f4be575c85f4cc072ee85515ea39f273b9',
  late: 'a29c463a71baf597abd3646d9b4bec16c4d5ae28689a1128fcd8a6246ca930b4',
};

/** Without the fields that 0.2.0 did not have. */
const asBefore = <T extends object>(row: T) =>
  Object.fromEntries(
    Object.entries(row).filter(([key]) => !['sourceId', 'follow', 'ci', 'activeAt'].includes(key))
  );

test.each(Object.entries(AS_IN_0_2_0))(
  'without a setting changed, the %s demonstration gives the figures of 0.2.0',
  (variant, digest) => {
    const demo = createDemo(NOW, variant as keyof typeof AS_IN_0_2_0);
    const views = [null, 'personal', 'work'].flatMap((spaceId) =>
      ([4, 12, 26] as const).map((weeks) => {
        const view = buildView({
          snapshot: demo.snapshot,
          marks: demo.marks,
          visitRef: demo.visit.reference,
          options: OPT,
          spaceId,
          weeks,
          lateMinutes: DEFAULT_SETTINGS.alerts.lateMinutes,
          demo: true,
        });
        const overview = view.overview();
        const keys: SubsetKey[] = [
          'todo',
          'waiting',
          'nudge',
          'new',
          'snoozed',
          'hidden',
          'ci_failed',
          'bots',
          'tickets',
          'asleep',
          ...IDLE.map((bucket) => `idle:${bucket}` as const),
          ...overview.flow
            .map(({ weeksAgo }) => weeksAgo)
            .reverse()
            .flatMap((week) => [`opened:${week}` as const, `closed:${week}` as const]),
          ...overview.repos.map(({ id }) => `repo:${id}` as const),
        ];
        return {
          overview: { ...overview, rules: undefined, repos: overview.repos.map(asBefore) },
          inbox: view.inbox(),
          subsets: keys.map((key) => {
            const subset = view.select(key);
            return { ...subset, repos: subset.repos.map(asBefore), repo: undefined };
          }),
        };
      })
    );
    expect(createHash('sha256').update(JSON.stringify(views)).digest('hex')).toBe(digest);
  }
);
