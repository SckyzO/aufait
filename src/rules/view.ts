import {
  IDLE,
  type Inbox,
  type ItemRow,
  type Overview,
  type RepoRow,
  type Subset,
  type SubsetKey,
} from '../shared/api.ts';
import type {
  Item,
  Mark,
  ReasonCode,
  Repo,
  Snapshot,
  SourceStatus,
  Space,
} from '../shared/model.ts';
import { boxCharts } from './boxes.ts';
import { place, type Placement } from './lists.ts';
import { DAY, isBot, type RuleOptions } from './reasons.ts';
import { ciFailed, type Placed, repoState } from './repos.ts';
import { lastEventAt } from './snooze.ts';

const WEEK = 7 * DAY;
const TODO_ON_OVERVIEW = 5;

type ViewInput = {
  snapshot: Snapshot;
  marks: Mark[];
  visitRef: number | null;
  options: RuleOptions;
  spaceId: string | null; // null for every space
  weeks: 4 | 12 | 26;
  lateMinutes: number;
  demo: boolean;
};
export type View = {
  overview(): Overview;
  inbox(): Inbox;
  select(key: SubsetKey): Subset;
};

/** Repositories followed in full count whole; the others only through what involves me, or not at all. */
function countsInStock(item: Item, repo: Repo): boolean {
  return repo.follow === 'full' || (repo.follow === 'mine' && item.involvesMe);
}

// Lower bounds, in days, longest first.
const IDLE_FROM: [(typeof IDLE)[number], number][] = [
  ['gt_6m', 180],
  ['m3_6', 90],
  ['m1_3', 28],
  ['w1_4', 7],
];
function idleBucket(age: number): (typeof IDLE)[number] {
  return IDLE_FROM.find(([, days]) => age >= days * DAY)?.[0] ?? 'lt_1w';
}

/** Rolling weeks, so that no time zone matters. The clock of a forge may be ahead of mine. */
const weeksAgo = (at: number, now: number): number => Math.max(0, Math.floor((now - at) / WEEK));

// Waiting does nothing for these: they need me to act.
const NEEDS_ME: ReadonlySet<SourceStatus['problem']> = new Set<SourceStatus['problem']>([
  'unauthorized',
  'no_access',
  'token_unreadable',
]);

/** Said by the banner, and by the heartbeat that then stops. */
export function isLate(source: SourceStatus, now: number, lateMinutes: number): boolean {
  if (source.paused) return false;
  if (source.token.expiry === 'expired' || NEEDS_ME.has(source.problem)) return true;
  if (source.lastSuccessAt === null) return true;
  return now - source.lastSuccessAt > lateMinutes * 60_000;
}

const byId = (a: { id: string }, b: { id: string }): number =>
  a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
const oldestFirst = (a: ItemRow, b: ItemRow): number => a.since - b.since || byId(a, b);
const backAt = (row: ItemRow): number => row.snoozedUntil ?? Number.MAX_SAFE_INTEGER;
const nextBackFirst = (a: ItemRow, b: ItemRow): number => backAt(a) - backAt(b);

// The other reasons are someone's request, my own pull requests included when I am written to there.
const ABOUT_MY_PULLS: ReadonlySet<ReasonCode | null> = new Set<ReasonCode>([
  'changes_requested',
  'ci_failed',
  'conflict',
  'ready',
]);
const requestsFirst = (a: ItemRow, b: ItemRow): number =>
  Number(ABOUT_MY_PULLS.has(a.reason)) - Number(ABOUT_MY_PULLS.has(b.reason));

/** Same place whatever the state: the map is learnt by heart. */
function sortForMap(rows: RepoRow[], spaces: Space[]): RepoRow[] {
  const ranks = new Map(spaces.map(({ id }, rank) => [id, rank]));
  const rankOf = ({ spaceId }: RepoRow) => ranks.get(spaceId ?? '') ?? spaces.length;
  const { compare } = new Intl.Collator('en');
  return rows.sort(
    (a, b) =>
      rankOf(a) - rankOf(b) || compare(a.name, b.name) || compare(a.owner, b.owner) || byId(a, b)
  );
}

function itemRow(
  item: Item,
  repo: Repo,
  placement: Placement,
  mark: Mark | null,
  options: RuleOptions
): ItemRow {
  return {
    id: item.id,
    repoId: item.repoId,
    repo: repo.name,
    number: item.number,
    type: item.type,
    title: item.title,
    url: item.url,
    author: item.author,
    state: item.state,
    reason: placement.reasons[0]?.code ?? null,
    since: placement.since,
    nudge: placement.nudge,
    snoozedUntil: placement.snoozed ? (mark?.snooze?.until ?? null) : null,
    returnedAt: placement.returnedAt,
    eventAt: lastEventAt(item, repo, options),
  };
}

/**
 * Sorts everything once. A counter is the length of the very array that `select` returns, so that
 * a number always opens exactly what it counts.
 */
export function buildView(input: ViewInput): View {
  const { snapshot, visitRef, options, spaceId, weeks, lateMinutes, demo } = input;
  const { now } = options;

  const marks = new Map(input.marks.map((mark) => [mark.itemId, mark]));
  const repos = new Map<
    string,
    { repo: Repo; tickets: Placed[]; updates: Item[]; updateRows: ItemRow[] }
  >();
  for (const repo of snapshot.repos) {
    if (spaceId === null || repo.spaceId === spaceId) {
      repos.set(repo.id, { repo, tickets: [], updates: [], updateRows: [] });
    }
  }

  const subsets = new Map<SubsetKey, ItemRow[]>();
  const rowsOf = (key: SubsetKey): ItemRow[] => subsets.get(key) ?? [];
  const add = (key: SubsetKey, row: ItemRow): void => {
    const rows = subsets.get(key);
    if (rows) rows.push(row);
    else subsets.set(key, [row]);
  };

  // For the charts: what the loop below has sorted, and what of it counts in the backlog.
  const sorted: Item[] = [];
  const stock: Item[] = [];
  function addToStock(item: Item, row: ItemRow): void {
    stock.push(item);
    if (item.state === 'open') {
      const age = now - item.updatedAt;
      add('tickets', row);
      add(`repo:${item.repoId}`, row);
      const updated = { ...row, since: item.updatedAt };
      add(`idle:${idleBucket(age)}`, updated);
      if (age >= options.asleepDays * DAY) add('asleep', updated);
    }
    const opened = weeksAgo(item.createdAt, now);
    if (opened < weeks) add(`opened:${opened}`, { ...row, since: item.createdAt });
    if (item.closedAt !== null) {
      const closed = weeksAgo(item.closedAt, now);
      if (closed < weeks) add(`closed:${closed}`, { ...row, since: item.closedAt });
    }
  }

  for (const item of snapshot.items) {
    const entry = repos.get(item.repoId);
    if (!entry) continue;
    const { repo, tickets, updates, updateRows } = entry;
    const mark = marks.get(item.id) ?? null;
    const placement = place(item, repo, mark, visitRef, options);
    const row = itemRow(item, repo, placement, mark, options);

    // Nowhere else, and in no figure. Once closed, there is nothing left to show again.
    if (mark && mark.hiddenAt !== null) {
      if (item.state === 'open') add('hidden', row);
      continue;
    }
    sorted.push(item);
    if (placement.snoozed) add('snoozed', row);
    if (placement.list !== null) add(placement.list, row);
    if (placement.nudge) add('nudge', row);

    if (isBot(item, options)) {
      if (item.state === 'open' && item.type === 'pr' && repo.follow === 'full') {
        add('bots', row);
        updates.push(item);
        updateRows.push(row);
      }
    } else if (countsInStock(item, repo)) {
      addToStock(item, row);
      if (item.state === 'open') tickets.push({ item, placement });
    }
  }

  for (const rows of subsets.values()) rows.sort(oldestFirst);
  for (const { updateRows } of repos.values()) updateRows.sort(oldestFirst);
  const oldestTodo = rowsOf('todo')[0]?.since ?? null;
  subsets.get('todo')?.sort(requestsFirst);
  subsets.get('new')?.reverse();
  subsets.get('snoozed')?.sort(nextBackFirst);

  const kinds = new Map(snapshot.sources.map(({ id, kind }) => [id, kind]));
  const onMap = [...repos.values()].filter(
    ({ repo, tickets }) => repo.follow === 'full' || tickets.length > 0
  );
  const repoRows = sortForMap(
    onMap.map(({ repo, tickets, updates }) => ({
      id: repo.id,
      owner: repo.owner,
      name: repo.name,
      url: repo.url,
      kind: kinds.get(repo.sourceId) ?? '',
      spaceId: repo.spaceId,
      pinned: repo.pinned,
      readable: repo.readable,
      ...repoState(repo, tickets, updates, options),
      open: rowsOf(`repo:${repo.id}`).length,
      bots: updates.length,
    })),
    snapshot.spaces
  );
  const redRepos = repoRows.filter(({ reasons }) =>
    reasons.some(({ code }) => code === 'ci_failed')
  );

  return {
    overview() {
      const todo = rowsOf('todo');
      const count = (key: SubsetKey) => rowsOf(key).length;
      return {
        demo,
        now,
        visitRef,
        spaces: snapshot.spaces,
        sources: snapshot.sources.map((source) => ({
          ...source,
          late: isLate(source, now, lateMinutes),
        })),
        boxes: {
          todo: {
            count: todo.length,
            oldest: oldestTodo,
          },
          new: { count: count('new') },
          nudge: { count: count('nudge'), waiting: count('waiting') },
          ci_failed: { count: redRepos.length, first: redRepos[0]?.name ?? null },
          bots: {
            count: count('bots'),
            failed: [...repos.values()].flatMap(({ updates }) => updates.filter(ciFailed)).length,
          },
          tickets: { count: count('tickets') },
        },
        charts: boxCharts({
          items: sorted,
          repos,
          rowsOf,
          stock,
          repoRows,
          visitRef,
          options,
          weeks,
        }),
        todo: todo.slice(0, TODO_ON_OVERVIEW),
        flow: Array.from({ length: weeks }, (_, i) => weeks - 1 - i).map((week) => ({
          weeksAgo: week,
          opened: count(`opened:${week}`),
          closed: count(`closed:${week}`),
        })),
        repos: repoRows,
        idle: IDLE.map((bucket) => ({ bucket, count: count(`idle:${bucket}`) })),
        asleep: count('asleep'),
      };
    },
    inbox: () => ({
      todo: rowsOf('todo'),
      waiting: rowsOf('waiting'),
      new: rowsOf('new'),
      snoozed: rowsOf('snoozed'),
      hidden: rowsOf('hidden'),
    }),
    select: (key) => ({
      key,
      items: rowsOf(key),
      repos: key === 'ci_failed' ? redRepos : [],
      bots: key.startsWith('repo:') ? (repos.get(key.slice('repo:'.length))?.updateRows ?? []) : [],
    }),
  };
}
