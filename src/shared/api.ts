import type { CiState, Item, ReasonCode, Repo, SourceStatus, Space } from './model.ts';
import type { Settings } from './settings.ts';

export type RepoState = 'todo' | 'ci_failed' | 'watch' | 'open' | 'calm';
export type RepoReason = 'todo' | 'ci_failed' | 'pr_blocked' | 'bot_failed' | 'idle';
export const IDLE = ['lt_1w', 'w1_4', 'm1_3', 'm3_6', 'gt_6m'] as const; // bounds in days: 7, 28, 90, 180
export type IdleBucket = (typeof IDLE)[number];
export type SubsetKey =
  | 'todo'
  | 'waiting'
  | 'nudge'
  | 'new'
  | 'snoozed'
  | 'hidden'
  | 'ci_failed'
  | 'bots'
  | 'tickets'
  | 'asleep'
  | `item:${string}` // one ticket, by its id
  | `repo:${string}`
  | `idle:${IdleBucket}`
  | `cell:${IdleBucket}:${string}` // the open tickets of a repository that are of one age
  | 'bots_ready'
  | 'bots_failed'
  | 'bots_waiting'
  | `open:${number}` // what was open at the end of that week
  | `opened:${number}`
  | `closed:${number}`; // number = weeks ago
export type ItemRow = {
  id: string;
  repoId: string;
  repo: string;
  number: number;
  type: 'issue' | 'pr';
  title: string;
  url: string;
  author: string;
  state: Item['state'];
  reason: ReasonCode | null;
  since: number;
  nudge: boolean;
  snoozedUntil: number | null;
  returnedAt: number | null; // in the news because its snooze ended then, not for its last event
  eventAt: number; // the last event known when the row was drawn, to send back when acting on it
};
export type RepoRow = {
  id: string;
  owner: string;
  name: string;
  url: string;
  kind: string;
  spaceId: string | null;
  pinned: boolean;
  readable: boolean;
  state: RepoState;
  reasons: { code: RepoReason; count: number }[];
  ciUnknown: boolean;
  open: number;
  bots: number;
  sourceId: string;
  follow: Repo['follow'];
  ci: CiState; // of the default branch, 'unknown' where it does not count
  activeAt: number | null; // the last update of a ticket of its stock
};
export type Subset = {
  key: SubsetKey;
  items: ItemRow[];
  repos: RepoRow[]; // one of these two is always empty
  bots: ItemRow[]; // the robot updates of a repository, apart from its tickets
  repo: RepoRow | null; // of a repository or a cell, whether or not a page lists it
  place?: Place; // of the one ticket of an `item:`
};
/** The list of the Inbox that holds a ticket, if one does. A robot update is in none of them. */
export type Place = keyof Inbox | 'bots' | null;
/** How many of each part. The words and the looks are those of the interface. */
export type Split<K extends string> = Record<K, number>;
export type TodoKind = 'reply' | 'review' | 'fix' | 'merge';
export type NewKind = 'replies' | 'opened' | 'closed';
export type NudgeKind = 'nudge' | 'recent';
export type CiKind = 'failed' | 'green' | 'other';
export type TicketKind = 'issue' | 'pr';
/** What the boxes of the Overview draw. Columns by age or by wait go from the youngest. */
export type BoxCharts = {
  todo: { parts: Split<TodoKind>; ages: Split<TodoKind>[] };
  // A day each, oldest first: the last `unseen` of them are since my visit.
  new: { parts: Split<NewKind>; days: number[]; unseen: number };
  nudge: { parts: Split<NudgeKind>; ages: Split<NudgeKind>[] };
  ci_failed: { parts: Split<CiKind>; repos: { id: string; name: string; kind: CiKind }[] };
  bots: { parts: Split<CiKind>; repos: { id: string; name: string; parts: Split<CiKind> }[] };
  tickets: { parts: Split<TicketKind>; open: number[] }; // a day each, oldest first
};
export type Overview = {
  demo: boolean;
  now: number;
  visitRef: number | null;
  spaces: Space[];
  sources: (SourceStatus & { late: boolean })[];
  boxes: {
    todo: { count: number; oldest: number | null };
    new: { count: number };
    nudge: { count: number; waiting: number };
    ci_failed: { count: number; first: string | null };
    bots: { count: number; failed: number };
    tickets: { count: number };
  };
  charts: BoxCharts;
  todo: ItemRow[]; // 5 at most
  flow: { weeksAgo: number; opened: number; closed: number }[]; // oldest first
  repos: RepoRow[];
  idle: { bucket: IdleBucket; count: number }[];
  asleep: number;
  rules: Pick<Settings['rules'], 'nudgeDays' | 'watchDays' | 'asleepDays'>; // the texts name them
};
export type Inbox = {
  todo: ItemRow[];
  waiting: ItemRow[];
  new: ItemRow[];
  snoozed: ItemRow[];
  hidden: ItemRow[];
};
export type ViewContext = Pick<
  Overview,
  'demo' | 'now' | 'visitRef' | 'sources' | 'spaces' | 'rules'
>;
export type InboxResponse = Inbox & { context: ViewContext };

export type ReposPage = {
  repos: RepoRow[]; // those of the map, in its order
  urgent: string[]; // ids among them, the most pressing first
  elsewhere: RepoRow[]; // not followed, and an open ticket there involves me
};
export type StockPage = {
  open: { weeksAgo: number; count: number }[]; // at the end of each week, oldest first
  flow: Overview['flow'];
  grid: { repoId: string; name: string; counts: Record<IdleBucket, number> }[]; // the biggest first
  asleep: { count: number; first: ItemRow[] };
};
export type BotState = 'ready' | 'failed' | 'waiting';
export type BotsPage = {
  repos: ({ repoId: string; name: string } & Record<BotState, ItemRow[]>)[];
};
export type SearchResults = {
  repos: RepoRow[];
  items: ItemRow[];
  /** With a pasted address of a ticket: where the one of `items` stands. */
  place?: Place;
  /** With a pasted address of something that is not there. */
  unfound?: Unfound;
};
export type Unfound = {
  why: 'hidden_repo' | 'unfollowed_repo' | 'unknown_repo' | 'unreadable_repo' | 'unknown_ticket';
  kind: string; // of the forge
  name: string; // `owner/name`, with `#number` for a ticket
  url: string; // made again from the address of the source and what was recognised
};
export type ReposResponse = ReposPage & { context: ViewContext };
export type StockResponse = StockPage & { context: ViewContext };
export type BotsResponse = BotsPage & { context: ViewContext };
export const SEARCH_MAX = 200; // characters: a longer text is refused
export const PASSWORD_MIN = 12; // characters: a shorter one is refused

/** What a call of the heartbeat address gave. It never names the address. */
export type HeartbeatTry =
  { ok: true } | { ok: false; reason: 'unreachable' | 'refused'; status?: number };

export type Session = {
  state: 'setup' | 'login' | 'open';
  demo: boolean;
  mode: 'password' | 'proxy' | 'demo';
};
/** The sessions still open elsewhere. Nothing else is known of them. */
export type OtherSessions = { count: number };
export const ERROR_CODES = [
  'unauthorized',
  'invalid_input',
  'not_found',
  'throttled',
  'unsupported_media_type',
  'internal',
  'owner_taken', // another source already reads this owner
  'other_account', // a new token has to be of the account of the old one
  'forge_failed', // the forge did not let a token be tried
  'demo', // a demonstration reads no forge
  'other_version', // a file to import that another version of aufait wrote
  'wrong_password', // the current one, to change it: the session goes on, unlike `unauthorized`
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
export type ErrorBody = {
  error: ErrorCode;
  retryAfter?: number; // seconds, with `throttled`
  problem?: NonNullable<SourceStatus['problem']>; // with `forge_failed`
  resumeAt?: number; // with `forge_failed`, when the forge says until when it refuses
};
