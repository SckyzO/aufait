import type { Item, ReasonCode, SourceStatus, Space } from './model.ts';

export type RepoState = 'todo' | 'ci_failed' | 'watch' | 'open' | 'calm';
export type RepoReason = 'todo' | 'ci_failed' | 'pr_blocked' | 'bot_failed' | 'idle';
export const IDLE = ['lt_1w', 'w1_4', 'm1_3', 'm3_6', 'gt_6m'] as const; // bounds in days: 7, 28, 90, 180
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
  | `repo:${string}`
  | `idle:${(typeof IDLE)[number]}`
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
};
export type Subset = {
  key: SubsetKey;
  items: ItemRow[];
  repos: RepoRow[]; // one of these two is always empty
  bots: ItemRow[]; // the robot updates of a repository, apart from its tickets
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
  todo: ItemRow[]; // 5 at most
  flow: { weeksAgo: number; opened: number; closed: number }[]; // oldest first
  repos: RepoRow[];
  idle: { bucket: (typeof IDLE)[number]; count: number }[];
  asleep: number;
};
export type Inbox = {
  todo: ItemRow[];
  waiting: ItemRow[];
  new: ItemRow[];
  snoozed: ItemRow[];
  hidden: ItemRow[];
};
export type ViewContext = Pick<Overview, 'demo' | 'now' | 'visitRef' | 'sources' | 'spaces'>;
export type InboxResponse = Inbox & { context: ViewContext };

/** What a call of the heartbeat address gave. It never names the address. */
export type HeartbeatTry =
  { ok: true } | { ok: false; reason: 'unreachable' | 'refused'; status?: number };

export type Session = {
  state: 'setup' | 'login' | 'open';
  demo: boolean;
  mode: 'password' | 'proxy' | 'demo';
};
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
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
export type ErrorBody = {
  error: ErrorCode;
  retryAfter?: number; // seconds, with `throttled`
  problem?: NonNullable<SourceStatus['problem']>; // with `forge_failed`
  resumeAt?: number; // with `forge_failed`, when the forge says until when it refuses
};
