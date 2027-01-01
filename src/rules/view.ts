import {
  type BotState,
  type BotsPage,
  IDLE,
  type IdleBucket,
  type Inbox,
  type ItemRow,
  type Overview,
  type Place,
  type ReposPage,
  type RepoRow,
  type SearchResults,
  type StockPage,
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
import {
  botsPage,
  type Entry,
  type Forge,
  type Found,
  inState,
  openAt,
  search,
  stockPage,
  urgentFirst,
} from './pages.ts';
import { DAY, isBot, type RuleOptions, weeksAgo } from './reasons.ts';
import { ciFailed, ciOf, repoState } from './repos.ts';
import { lastEventAt } from './snooze.ts';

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
  repos(): ReposPage;
  stock(): StockPage;
  bots(): BotsPage;
  search(text: string, forges?: Forge[]): SearchResults;
};

/** Repositories followed in full count whole; the others only through what involves me, or not at all. */
function countsInStock(item: Item, repo: Repo): boolean {
  return repo.follow === 'full' || (repo.follow === 'mine' && item.involvesMe);
}

// Lower bounds, in days, longest first.
const IDLE_FROM: [IdleBucket, number][] = [
  ['gt_6m', 180],
  ['m3_6', 90],
  ['m1_3', 28],
  ['w1_4', 7],
];
function idleBucket(age: number): IdleBucket {
  return IDLE_FROM.find(([, days]) => age >= days * DAY)?.[0] ?? 'lt_1w';
}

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

const { compare: byName } = new Intl.Collator('en');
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
  return rows.sort(
    (a, b) =>
      rankOf(a) - rankOf(b) || byName(a.name, b.name) || byName(a.owner, b.owner) || byId(a, b)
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
  const repos = new Map<string, Entry>();
  for (const repo of snapshot.repos) {
    if (spaceId === null || repo.spaceId === spaceId) {
      repos.set(repo.id, { repo, tickets: [], updates: [], updateRows: [], activeAt: null });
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
      entry.activeAt = Math.max(entry.activeAt ?? 0, item.updatedAt);
      if (item.state === 'open') tickets.push({ item, placement });
    } else if (repo.follow === 'elsewhere' && item.involvesMe && item.state === 'open') {
      // Not of the backlog: only the repository opens on it.
      add(`repo:${repo.id}`, row);
      tickets.push({ item, placement });
    }
  }

  for (const rows of subsets.values()) rows.sort(oldestFirst);
  for (const { updateRows } of repos.values()) updateRows.sort(oldestFirst);
  const oldestTodo = rowsOf('todo')[0]?.since ?? null;
  subsets.get('todo')?.sort(requestsFirst);
  subsets.get('new')?.reverse();
  subsets.get('snoozed')?.sort(nextBackFirst);

  const kinds = new Map(snapshot.sources.map(({ id, kind }) => [id, kind]));
  const rowOf = ({ repo, tickets, updates, activeAt }: Entry): RepoRow => ({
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
    sourceId: repo.sourceId,
    follow: repo.follow,
    ci: ciOf(repo),
    activeAt,
  });
  const onMap = [...repos.values()].filter(
    ({ repo, tickets }) => repo.follow === 'full' || (repo.follow === 'mine' && tickets.length > 0)
  );
  const repoRows = sortForMap(onMap.map(rowOf), snapshot.spaces);
  const redRepos = repoRows.filter(({ reasons }) =>
    reasons.some(({ code }) => code === 'ci_failed')
  );

  const flow = (): Overview['flow'] =>
    Array.from({ length: weeks }, (_, i) => weeks - 1 - i).map((week) => ({
      weeksAgo: week,
      opened: rowsOf(`opened:${week}`).length,
      closed: rowsOf(`closed:${week}`).length,
    }));

  /** The lists that only a page asks for are cut out of others when it does. */
  function listed(key: SubsetKey): ItemRow[] {
    if (key.startsWith('cell:')) {
      const [, bucket, ...rest] = key.split(':'); // the id of a repository may have colons
      const repoId = rest.join(':');
      return rowsOf(`idle:${bucket as IdleBucket}`).filter((row) => row.repoId === repoId);
    }
    if (key === 'bots_ready' || key === 'bots_failed' || key === 'bots_waiting') {
      const updates = [...repos.values()].flatMap((entry) => entry.updates);
      return inState(key.slice('bots_'.length) as BotState, rowsOf('bots'), updates);
    }
    if (key.startsWith('open:')) {
      const week = Number(key.slice('open:'.length));
      if (week >= weeks) return [];
      return stock
        .filter(openAt(week, now))
        .map((item) => ({ ...redrawnRow(item), since: item.createdAt }))
        .sort(oldestFirst);
    }
    return rowsOf(key);
  }

  /** Drawn again for the few lists that need it, rather than every row kept for them. */
  function redrawnRow(item: Item): ItemRow {
    return found(item).row;
  }

  function found(item: Item): Found {
    const { repo } = repos.get(item.repoId)!;
    const mark = marks.get(item.id) ?? null;
    const placement = place(item, repo, mark, visitRef, options);
    const where: Place =
      mark && mark.hiddenAt !== null
        ? 'hidden'
        : isBot(item, options) // no list takes it, and a snooze does nothing to it
          ? 'bots'
          : placement.snoozed
            ? 'snoozed'
            : placement.list;
    return { row: itemRow(item, repo, placement, mark, options), place: where };
  }

  const itemsOfSpace = () => snapshot.items.filter((item) => repos.has(item.repoId));

  function oneItem(key: `item:${string}`): Subset {
    const item = itemsOfSpace().find(({ id }) => key === `item:${id}`);
    const one = item && found(item);
    return {
      key,
      items: one ? [one.row] : [],
      repos: [],
      bots: [],
      repo: null,
      place: one?.place ?? null,
    };
  }

  /** The line of the repository that a list is about, if it is about one that I may open. */
  function repoOfKey(key: SubsetKey): RepoRow | null {
    const id = /^(?:repo|cell:[^:]+):(.+)$/.exec(key)?.[1];
    const entry = id === undefined ? undefined : repos.get(id);
    return entry ? rowOf(entry) : null;
  }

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
        flow: flow(),
        repos: repoRows,
        idle: IDLE.map((bucket) => ({ bucket, count: count(`idle:${bucket}`) })),
        asleep: count('asleep'),
        rules: {
          nudgeDays: options.nudgeDays,
          watchDays: options.watchDays,
          asleepDays: options.asleepDays,
        },
      };
    },
    inbox: () => ({
      todo: rowsOf('todo'),
      waiting: rowsOf('waiting'),
      new: rowsOf('new'),
      snoozed: rowsOf('snoozed'),
      hidden: rowsOf('hidden'),
    }),
    select: (key) =>
      key.startsWith('item:')
        ? oneItem(key as `item:${string}`)
        : {
            key,
            items: listed(key),
            repos: key === 'ci_failed' ? redRepos : [],
            bots: key.startsWith('repo:')
              ? (repos.get(key.slice('repo:'.length))?.updateRows ?? [])
              : [],
            repo: repoOfKey(key),
          },
    repos() {
      const elsewhere = [...repos.values()].filter(
        ({ repo, tickets }) => repo.follow === 'elsewhere' && tickets.length > 0
      );
      const rowsById = new Map(repoRows.map((row) => [row.id, row]));
      return {
        repos: repoRows,
        urgent: urgentFirst(
          onMap.map((entry) => ({ ...entry, row: rowsById.get(entry.repo.id)! })),
          options
        ),
        elsewhere: sortForMap(elsewhere.map(rowOf), snapshot.spaces),
      };
    },
    stock: () => stockPage({ onMap, stock, flow: flow(), rowsOf: listed, now }),
    bots: () => botsPage([...repos.values()]),
    search(text, forges = []) {
      // Elsewhere a repository is known only through my visible items, even closed ones.
      const involved = new Set(sorted.filter((item) => item.involvesMe).map((item) => item.repoId));
      return search(text, {
        repos: [...repos.values()].filter(
          ({ repo }) => repo.follow !== 'elsewhere' || involved.has(repo.id)
        ),
        items: sorted,
        repoOf: (item) => repos.get(item.repoId)!.repo,
        repoRow: rowOf,
        itemRow: (item) => ({ ...redrawnRow(item), since: item.updatedAt }),
        forges,
        all: { repos: [...repos.values()], items: itemsOfSpace(), placed: found },
      });
    },
  };
}
