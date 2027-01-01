/** What only one page asks for: worked out when it does, from what the view has sorted. */
import {
  type BotsPage,
  type BotState,
  IDLE,
  type IdleBucket,
  type ItemRow,
  type Place,
  type RepoRow,
  type RepoState,
  type SearchResults,
  type StockPage,
} from '../shared/api.ts';
import type { Item, Repo } from '../shared/model.ts';
import { DAY, type RuleOptions, weeksAgo } from './reasons.ts';
import { ciFailed, type Placed } from './repos.ts';

const GRID_REPOS = 8;
const ASLEEP_ON_STOCK = 50;

/** A repository of the space, with what is open there. */
export type Entry = {
  repo: Repo;
  tickets: Placed[]; // from people: of its stock, or what involves me if elsewhere
  updates: Item[]; // from robots
  updateRows: ItemRow[];
  activeAt: number | null;
};

// From the most pressing. The calm ones ask for nothing.
const URGENCY: RepoState[] = ['todo', 'ci_failed', 'watch', 'open'];

/** Since when what gives a repository its state has been waiting. */
function waitingSince(
  { state, reasons }: RepoRow,
  repo: Repo,
  tickets: Placed[],
  updates: Item[],
  opt: RuleOptions
): number {
  // A single quiet ticket is no reason, so it waits for nothing.
  const idleCounts = reasons.some(({ code }) => code === 'idle');
  const isIdle = ({ updatedAt }: Item) => idleCounts && opt.now - updatedAt >= opt.watchDays * DAY;
  const since: Record<RepoState, () => number[]> = {
    todo: () => tickets.filter((t) => t.placement.list === 'todo').map((t) => t.placement.since),
    ci_failed: () => [repo.defaultCi.at ?? opt.now],
    watch: () => [
      ...[...tickets.map(({ item }) => item).filter((item) => !item.draft), ...updates]
        .filter(ciFailed)
        .map((item) => item.pr!.ci.at ?? item.createdAt),
      ...tickets.filter(({ item }) => isIdle(item)).map(({ item }) => item.updatedAt),
    ],
    open: () => [
      ...tickets.map(({ placement }) => placement.since),
      ...updates.map((item) => item.createdAt),
    ],
    calm: () => [],
  };
  return since[state]().reduce((oldest, at) => Math.min(oldest, at), opt.now);
}

type Urgent = Entry & { row: RepoRow };

/** Ids of the repositories to look at, by state, then by the longest wait. */
export function urgentFirst(repos: Urgent[], opt: RuleOptions): string[] {
  return repos
    .filter(({ row }) => row.state !== 'calm')
    .map(({ row, repo, tickets, updates }) => ({
      id: row.id,
      rank: URGENCY.indexOf(row.state),
      since: waitingSince(row, repo, tickets, updates, opt),
    }))
    .sort((a, b) => a.rank - b.rank || a.since - b.since)
    .map(({ id }) => id);
}

type StockInput = {
  onMap: Entry[];
  stock: Item[]; // what counts in the backlog, closed tickets included
  flow: StockPage['flow'];
  rowsOf: (
    key: 'asleep' | 'snoozed' | `repo:${string}` | `cell:${IdleBucket}:${string}`
  ) => ItemRow[];
  now: number;
};

/**
 * Open at the end of that week: opened by then, and not yet closed. The line counts with it and its
 * lists are cut with it, so that both always agree.
 */
export const openAt =
  (week: number, now: number) =>
  ({ createdAt, closedAt, state }: Item): boolean =>
    weeksAgo(createdAt, now) >= week &&
    (state === 'open' || (closedAt !== null && weeksAgo(closedAt, now) < week));

export function stockPage({ onMap, stock, flow, rowsOf, now }: StockInput): StockPage {
  const { compare } = new Intl.Collator('en');
  const grid = onMap
    .map(({ repo }) => ({ repo, open: rowsOf(`repo:${repo.id}`).length }))
    .filter(({ open }) => open > 0)
    .sort((a, b) => b.open - a.open || compare(a.repo.name, b.repo.name))
    .slice(0, GRID_REPOS)
    .map(({ repo }) => ({
      repoId: repo.id,
      name: repo.name,
      counts: Object.fromEntries(
        IDLE.map((bucket) => [bucket, rowsOf(`cell:${bucket}:${repo.id}`).length])
      ) as Record<IdleBucket, number>,
    }));
  const asleep = rowsOf('asleep');
  // Snoozing takes a ticket out of the lists, never out of the figures. Left out before the cut, or
  // the list would empty while some are left.
  const snoozed = new Set(rowsOf('snoozed').map(({ id }) => id));
  const awake = asleep.filter(({ id }) => !snoozed.has(id));
  return {
    open: flow.map(({ weeksAgo: week }) => ({
      weeksAgo: week,
      count: stock.filter(openAt(week, now)).length,
    })),
    flow,
    grid,
    asleep: { count: asleep.length, first: awake.slice(0, ASLEEP_ON_STOCK) },
  };
}

/** What can merge without me, what cannot, and what is not known yet. */
function botState({ pr }: Item): BotState {
  const ci = pr?.ci.state;
  if (ci === 'failure') return 'failed';
  return (ci === 'success' || ci === 'none') && pr!.conflictSince === null ? 'ready' : 'waiting';
}

/** The rows of the updates in that state, in the order they came. */
export function inState(state: BotState, rows: ItemRow[], updates: Item[]): ItemRow[] {
  const ids = new Set(updates.filter((item) => botState(item) === state).map(({ id }) => id));
  return rows.filter(({ id }) => ids.has(id));
}

export function botsPage(entries: Entry[]): BotsPage {
  const { compare } = new Intl.Collator('en');
  const repos = entries
    .filter(({ updates }) => updates.length > 0)
    .map(({ repo, updates, updateRows }) => ({
      repoId: repo.id,
      name: repo.name,
      ready: inState('ready', updateRows, updates),
      failed: inState('failed', updateRows, updates),
      waiting: inState('waiting', updateRows, updates),
    }))
    .sort(
      (a, b) =>
        b.failed.length - a.failed.length ||
        b.ready.length - a.ready.length ||
        compare(a.name, b.name)
    );
  return { repos };
}

const SHORTEST = 2;
const MAX_REPOS = 8;
const MAX_ITEMS = 20;

/** Neither case nor accents count, and a ligature is its two letters: NFD leaves it whole. */
const fold = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/(?=\p{Mark})\p{Diacritic}/gu, '') // standalone ^ and ` are diacritics too
    .toLowerCase()
    .replaceAll('œ', 'oe')
    .replaceAll('æ', 'ae');

/** A source, as far as a pasted address needs one. */
export type Forge = {
  url: string; // its public address
  kind: string;
  leftOut: { path: string; hidden: boolean }[]; // `owner/name` of what is kept and not shown
};
export type Found = { row: ItemRow; place: Place };

type Input<R> = {
  repos: R[]; // those of the space
  items: Item[]; // theirs, without the hidden ones
  repoOf: (item: Item) => Repo;
  repoRow: (entry: R) => RepoRow;
  itemRow: (item: Item) => ItemRow;
  forges: Forge[];
  /** All there is, for an address: what is hidden or does not involve me included. */
  all: { repos: R[]; items: Item[]; placed: (item: Item) => Found };
};

const schemeless = (url: string): string => url.replace(/^https?:\/\//i, '');
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
// What the login of an owner or the name of a repository is made of. `..` would climb the address.
const SEGMENT = /^(?!\.\.?$)[\w.-]+$/;

/** What an address names, if it is one of a source. */
function pasted(text: string, forges: Forge[]) {
  if (/\s/.test(text)) return null;
  const address = schemeless(text.split(/[?#]/)[0]!);
  const root = ({ url }: Forge) => `${schemeless(url)}/`;
  // Two sources may read the same host.
  const on = forges.filter((forge) => same(address.slice(0, root(forge).length), root(forge)));
  const forge = on[0];
  if (!forge) return null;
  const [owner = '', repo = '', kind, digits = ''] = address.slice(root(forge).length).split('/');
  // The address to clone ends so, and no forge lets a name end so.
  const name = repo.replace(/\.git$/i, '');
  if (!SEGMENT.test(owner) || !SEGMENT.test(name)) return null;
  const isTicket = /^(issues|pull|pulls)$/i.test(kind ?? '') && /^\d+$/.test(digits);
  return {
    kind: forge.kind,
    url: `${forge.url}/${owner}/${name}`,
    path: `${owner}/${name}`,
    number: isTicket ? Number(digits) : null,
    leftOut: on.flatMap(({ leftOut }) => leftOut),
  };
}

type Pasted = NonNullable<ReturnType<typeof pasted>>;

/** The one thing an address names, or why it is not there. */
function byAddress<R extends { repo: Repo }>(
  { kind, url, path, number, leftOut }: Pasted,
  { all, repoRow }: Input<R>
): SearchResults {
  const entry = all.repos.find(({ repo }) => same(schemeless(repo.url), schemeless(url)));
  if (entry) {
    if (number === null) return { repos: [repoRow(entry)], items: [] };
    const item = all.items.find((one) => one.repoId === entry.repo.id && one.number === number);
    if (item) {
      const { row, place } = all.placed(item);
      return { repos: [], items: [row], place };
    }
  }
  const out = leftOut.find((one) => same(one.path, path));
  const why = entry
    ? entry.repo.readable
      ? 'unknown_ticket'
      : 'unreadable_repo'
    : out
      ? out.hidden
        ? 'hidden_repo'
        : 'unfollowed_repo'
      : 'unknown_repo';
  // The case the forge writes it in, where it is known.
  const known = entry ? `${entry.repo.owner}/${entry.repo.name}` : (out?.path ?? path);
  const repoUrl = entry?.repo.url ?? url.slice(0, -path.length) + known;
  return {
    repos: [],
    items: [],
    unfound: {
      why,
      kind,
      name: number === null ? known : `${known}#${number}`,
      url: number === null ? repoUrl : `${repoUrl}/issues/${number}`,
    },
  };
}

/** A number, or `name#number`, asks for tickets by number. Anything else, for words of a title. */
function matcher(wanted: string, repoOf: (item: Item) => Repo): (item: Item) => boolean {
  const [, name, digits] = /^(?:(\S+)#|#)?(\d+)$/.exec(wanted) ?? [];
  if (digits === undefined) return ({ title }) => fold(title).includes(wanted);
  const number = Number(digits);
  if (name === undefined) return (item) => item.number === number;
  return (item) => {
    const repo = repoOf(item);
    return (
      item.number === number && [repo.name, `${repo.owner}/${repo.name}`].map(fold).includes(name)
    );
  };
}

export function search<R extends { repo: Repo }>(text: string, input: Input<R>): SearchResults {
  const wanted = fold(text.trim());
  if (wanted.length < SHORTEST) return { repos: [], items: [] };
  const address = pasted(text.trim(), input.forges);
  if (address) return byAddress(address, input);

  const { compare } = new Intl.Collator('en');
  const starts = ({ repo }: R) => Number(fold(repo.name).startsWith(wanted));
  const repos = input.repos
    .filter(({ repo }) => fold(`${repo.owner}/${repo.name}`).includes(wanted))
    .sort((a, b) => starts(b) - starts(a) || compare(a.repo.name, b.repo.name))
    .slice(0, MAX_REPOS);

  const matches = matcher(wanted, input.repoOf);
  const isOpen = ({ state }: Item) => Number(state === 'open');
  const items = input.items
    .filter((item) => {
      // Where only what involves me counts, the rest is not there to be found.
      const shown = input.repoOf(item).follow === 'full' || item.involvesMe;
      return shown && matches(item);
    })
    .sort((a, b) => isOpen(b) - isOpen(a) || b.updatedAt - a.updatedAt)
    .slice(0, MAX_ITEMS);

  return { repos: repos.map(input.repoRow), items: items.map(input.itemRow) };
}
