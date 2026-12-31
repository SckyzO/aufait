import type {
  BoxCharts,
  CiKind,
  ItemRow,
  NewKind,
  NudgeKind,
  RepoRow,
  Split,
  SubsetKey,
  TodoKind,
} from '../shared/api.ts';
import type { Item, ReasonCode, Repo } from '../shared/model.ts';
import { DAY, isBot, type RuleOptions } from './reasons.ts';

// Upper bounds, in days, of all the columns but the last.
const AGE_BOUNDS = [1, 7, 28];
const WAIT_BOUNDS = [7, 14, 28];
const NEWS_DAYS = 14;

const GESTURE: Record<ReasonCode, TodoKind> = {
  review_requested: 'review',
  assigned: 'reply',
  mentioned: 'reply',
  replied: 'reply',
  no_reply: 'reply',
  changes_requested: 'fix',
  ci_failed: 'fix',
  conflict: 'fix',
  ready: 'merge',
};

type Input = {
  items: Item[]; // all that the view has sorted: no chart counts what a figure leaves out
  repos: ReadonlyMap<string, { repo: Repo }>; // those of the space
  rowsOf: (key: SubsetKey) => ItemRow[];
  stock: Item[]; // what counts in the backlog of the space, closed tickets included
  repoRows: RepoRow[]; // of the space, in the order of the map
  visitRef: number | null;
  options: RuleOptions;
  weeks: number;
};

function split<K extends string>(keys: readonly K[], of: readonly K[]): Split<K> {
  const parts = Object.fromEntries(keys.map((key) => [key, 0])) as Split<K>;
  for (const key of of) parts[key] += 1;
  return parts;
}

/** The rows of each column, by how long ago their date is. */
function columns(rows: ItemRow[], bounds: number[], now: number): ItemRow[][] {
  const all: ItemRow[][] = [...bounds, Infinity].map(() => []);
  for (const row of rows) {
    const at = bounds.findIndex((days) => now - row.since < days * DAY);
    all[at < 0 ? bounds.length : at]!.push(row);
  }
  return all;
}

/** Whole days, so that no time zone matters. The clock of a forge may be ahead of mine. */
const daysAgo = (at: number, now: number): number => Math.max(0, Math.floor((now - at) / DAY));

const todoSplit = (rows: ItemRow[]): Split<TodoKind> =>
  split(
    ['reply', 'review', 'fix', 'merge'],
    rows.flatMap(({ reason }) => (reason ? [GESTURE[reason]] : []))
  );
const nudgeSplit = (rows: ItemRow[]): Split<NudgeKind> =>
  split(
    ['nudge', 'recent'],
    rows.map(({ nudge }) => (nudge ? 'nudge' : 'recent'))
  );
const ciSplit = (of: CiKind[]): Split<CiKind> => split(['failed', 'green', 'other'], of);

const newKind = ({ state, lastHuman }: Item): NewKind => {
  if (state !== 'open') return 'closed';
  // Back from a snooze, an item where I wrote last has no reply to show.
  return lastHuman && !lastHuman.byMe && lastHuman.kind !== 'open' ? 'replies' : 'opened';
};

/** When others did something there: what I do myself is no news. */
function eventsOf({ authorIsMe, createdAt, closedAt, lastHuman }: Item): number[] {
  const byMe = lastHuman?.byMe === true;
  return [
    ...(authorIsMe ? [] : [createdAt]),
    ...(lastHuman && !byMe ? [lastHuman.at] : []),
    ...(closedAt === null || (byMe && lastHuman.kind === 'close') ? [] : [closedAt]),
  ];
}

/** How many of the stock were open each day, the last one being now. */
function history(stock: Item[], days: number, now: number): number[] {
  // What each day adds to the one before it, counting days back from now.
  const steps = new Array<number>(days + 1).fill(0);
  for (const { createdAt, closedAt, state } of stock) {
    // As in the weekly stock, only a dated closure can put a ticket back in the past.
    if (state !== 'open' && closedAt === null) continue;
    const from = state === 'open' ? 0 : daysAgo(closedAt!, now) + 1;
    const to = Math.min(daysAgo(createdAt, now), days - 1);
    if (from > to) continue;
    steps[from]! += 1;
    steps[to + 1]! -= 1;
  }
  let open = 0;
  return steps
    .slice(0, days)
    .map((step) => (open += step))
    .reverse();
}

/** What each box draws, out of the very rows that its figure counts. */
export function boxCharts(input: Input): BoxCharts {
  const { items, repos, rowsOf, stock, repoRows, visitRef, options, weeks } = input;
  const { now } = options;
  const byId = new Map(items.map((item) => [item.id, item]));
  const full = repoRows.filter(({ id }) => repos.get(id)!.repo.follow === 'full');

  const days = new Array<number>(NEWS_DAYS).fill(0);
  for (const item of items) {
    if (isBot(item, options)) continue;
    const { repo } = repos.get(item.repoId)!;
    // What the news would take, seen or not.
    if (!item.involvesMe && !(item.state === 'open' && repo.follow === 'full')) continue;
    for (const day of new Set(eventsOf(item).map((at) => daysAgo(at, now)))) {
      if (day < NEWS_DAYS) days[NEWS_DAYS - 1 - day]! += 1;
    }
  }

  const ciKinds = full.map((row) => {
    const { repo } = repos.get(row.id)!;
    const green = repo.readable && repo.defaultCi.state === 'success';
    const kind: CiKind = row.reasons.some(({ code }) => code === 'ci_failed')
      ? 'failed'
      : green
        ? 'green'
        : 'other';
    return { id: row.id, name: row.name, kind };
  });

  const botKind = ({ id }: ItemRow): CiKind => {
    const state = byId.get(id)!.pr?.ci.state;
    if (state === 'failure') return 'failed';
    return state === 'success' ? 'green' : 'other';
  };
  const bots = rowsOf('bots');
  const botRepos = full
    .map(({ id, name }) => ({
      id,
      name,
      parts: ciSplit(bots.filter((row) => row.repoId === id).map(botKind)),
    }))
    .filter(({ parts }) => parts.failed + parts.green + parts.other > 0)
    .sort(
      (a, b) =>
        b.parts.failed - a.parts.failed ||
        b.parts.green + b.parts.other - (a.parts.green + a.parts.other)
    );

  const todo = rowsOf('todo');
  const waiting = rowsOf('waiting');
  return {
    todo: { parts: todoSplit(todo), ages: columns(todo, AGE_BOUNDS, now).map(todoSplit) },
    new: {
      parts: split(
        ['replies', 'opened', 'closed'],
        rowsOf('new').map(({ id }) => newKind(byId.get(id)!))
      ),
      days,
      unseen:
        visitRef === null ? 0 : Math.min(NEWS_DAYS, Math.max(0, Math.ceil((now - visitRef) / DAY))),
    },
    nudge: { parts: nudgeSplit(waiting), ages: columns(waiting, WAIT_BOUNDS, now).map(nudgeSplit) },
    ci_failed: { parts: ciSplit(ciKinds.map(({ kind }) => kind)), repos: ciKinds },
    bots: { parts: ciSplit(bots.map(botKind)), repos: botRepos },
    tickets: {
      parts: split(
        ['issue', 'pr'],
        rowsOf('tickets').map(({ type }) => type)
      ),
      open: history(stock, weeks * 7 + 1, now),
    },
  };
}
