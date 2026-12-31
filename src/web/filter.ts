import type { Inbox, RepoState } from '../shared/api.ts';
import { settingsSchema, type Settings } from '../shared/settings.ts';

export type Weeks = Settings['general']['weeks'];
export type Filter = { space: string | null; weeks: Weeks }; // null for every space

export const WEEKS: readonly Weeks[] = [...settingsSchema.shape.general.shape.weeks.values];

/** The filter lives in the address of the page, so that a reload or a bookmark keeps it. */
export function readFilter(search: string, defaultWeeks: Weeks): Filter {
  const params = new URLSearchParams(search);
  return {
    space: params.get('space') || null,
    weeks: WEEKS.find((weeks) => String(weeks) === params.get('weeks')) ?? defaultWeeks,
  };
}

/** The same words in the address of the page and in the requests. */
export const filterQuery = ({ space, weeks }: Filter): string =>
  new URLSearchParams({ ...(space !== null && { space }), weeks: String(weeks) }).toString();

/** The address under another space or period: what a page adds of its own stays. */
export function withFilter(search: string, filter: Filter): string {
  const next = new URLSearchParams(filterQuery(filter));
  const now = new URLSearchParams(search);
  // Another space lists other rows: a page further down would be of the previous ones.
  const moved = (now.get('space') || null) !== filter.space;
  for (const [name, value] of now) {
    if (name !== 'space' && name !== 'weeks' && !(moved && name === 'page')) {
      next.append(name, value);
    }
  }
  return next.toString();
}

export type ListName = keyof Inbox;
export const LISTS: readonly ListName[] = ['todo', 'waiting', 'new', 'snoozed', 'hidden'];

export function readList(search: string): ListName {
  const wanted = new URLSearchParams(search).get('list');
  return LISTS.find((list) => list === wanted) ?? 'todo';
}

export type ShownState = RepoState | 'unknown';
/** From the most pressing to the one that asks for nothing. */
export const SHOWN_STATES: readonly ShownState[] = [
  'todo',
  'ci_failed',
  'watch',
  'unknown',
  'open',
  'calm',
];

const SORT_KEYS = ['name', 'space', 'state', 'tickets', 'bots', 'ci', 'activity'] as const;
export type SortKey = (typeof SORT_KEYS)[number];
/** Null for the order of the map. */
export type Sort = { key: SortKey; direction: 'asc' | 'desc' } | null;

/** What the page of the repositories adds to the address. */
export type RepoQuery = {
  text: string;
  state: ShownState | null;
  source: string | null;
  sort: Sort;
  repo: string | null; // the one whose panel is open
  page: number; // of the table, from 1
};

export function readRepoQuery(search: string): RepoQuery {
  const params = new URLSearchParams(search);
  const state = params.get('state');
  const [, desc, wanted] = /^(-?)(.+)$/.exec(params.get('sort') ?? '') ?? [];
  const key = SORT_KEYS.find((known) => known === wanted);
  const page = Number(params.get('page'));
  return {
    text: params.get('q') ?? '',
    state: SHOWN_STATES.find((known) => known === state) ?? null,
    source: params.get('source') || null,
    sort: key ? { key, direction: desc ? 'desc' : 'asc' } : null,
    repo: params.get('repo') || null,
    page: Number.isSafeInteger(page) && page > 1 ? page : 1,
  };
}

const PARAMS = {
  text: 'q',
  state: 'state',
  source: 'source',
  sort: 'sort',
  repo: 'repo',
  page: 'page',
} as const;
/** What changes the rows of the table: it starts over. */
const REARRANGES = ['text', 'state', 'source', 'sort'] as const;

export function withRepoQuery(search: string, change: Partial<RepoQuery>): string {
  const params = new URLSearchParams(search);
  if (REARRANGES.some((field) => field in change)) params.delete(PARAMS.page);
  for (const [field, value] of Object.entries(change) as [keyof RepoQuery, unknown][]) {
    const sort = field === 'sort' ? (value as Sort) : null;
    const written = sort
      ? `${sort.direction === 'desc' ? '-' : ''}${sort.key}`
      : field === 'page' && value === 1
        ? null
        : value;
    if (written) params.set(PARAMS[field], String(written));
    else params.delete(PARAMS[field]);
  }
  return params.toString();
}

/** Null when the address already says it, and there is nothing to write. */
export function changedRepoQuery(search: string, change: Partial<RepoQuery>): string | null {
  const next = withRepoQuery(search, change);
  return next === new URLSearchParams(search).toString() ? null : next;
}

/** Another page, or list, over the same space and period. */
export function pageHref(path: string, search: string, list?: ListName): string {
  const params = [...new URLSearchParams(search)].filter(
    ([name]) => name === 'space' || name === 'weeks'
  );
  if (list) params.push(['list', list]);
  return params.length > 0 ? `${path}?${new URLSearchParams(params)}` : path;
}
