export type CiState = 'success' | 'failure' | 'pending' | 'none' | 'unknown';
export type Repo = {
  id: string; // `${host}/${forge's own id}`: survives a rename
  sourceId: string;
  owner: string;
  name: string;
  url: string;
  follow: 'full' | 'mine' | 'elsewhere';
  spaceId: string | null;
  pinned: boolean;
  canAdmin: boolean;
  canMerge: boolean;
  readable: boolean;
  defaultCi: { state: CiState; at: number | null };
};
export type HumanAct = {
  at: number;
  knownAt: number; // when the collection learnt of it: what I could not have seen yet is news
  byMe: boolean;
  kind: 'open' | 'message' | 'review' | 'request' | 'commit' | 'close';
};
export type Account = { login: string; bot: boolean };
export type ForgeAct = { at: number; by: Account; kind: HumanAct['kind'] }; // as a forge tells it
export type StoredAct = ForgeAct & { knownAt: number };
export type PullState = {
  ci: { state: CiState; at: number | null };
  conflictSince: number | null;
  changesRequestedAt: number | null;
  approvedAt: number | null;
  reviewRequired: boolean;
  reviewPending: boolean;
};
export type Item = {
  id: string; // `${repo.id}#${number}`
  repoId: string;
  number: number;
  type: 'issue' | 'pr';
  title: string;
  url: string;
  author: string;
  authorIsMe: boolean;
  authorIsBot: boolean;
  involvesMe: boolean;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  createdAt: number;
  updatedAt: number;
  closedAt: number | null;
  assignedAt: number | null;
  reviewRequest: { by: 'me' | 'team'; at: number } | null;
  mentionedAt: number | null;
  myLastAt: number | null;
  lastHuman: HumanAct | null;
  pr: PullState | null; // null for an issue
};
export type Space = { id: string; name: string };
export type Expiry = 'ok' | 'soon' | 'expired' | 'unknown';
export type SourceStatus = {
  id: string;
  name: string;
  kind: string;
  paused: boolean;
  lastSuccessAt: number | null;
  unreadableRepos: number;
  problem:
    | 'unreachable'
    | 'unauthorized'
    | 'rate_limited'
    | 'forge_error'
    | 'no_access' // the token is accepted, and reads no repository
    | 'token_unreadable' // the key that encrypted it is gone
    | null;
  progress: { done: number; total: number } | null; // repositories read, during the first collection
  token: {
    expiresAt: number | null;
    expiry: Expiry;
    approval: boolean; // an organisation is read: its administrator has to approve the next one
    replacement: { missing: number } | null; // a new token that does not read everything yet
  };
};
export type Snapshot = { repos: Repo[]; items: Item[]; spaces: Space[]; sources: SourceStatus[] };
export type Mark = {
  itemId: string;
  snooze: { at: number; until: number | null } | null;
  seenAt: number | null;
  hiddenAt: number | null; // unlike a snooze, nothing ends it but me
};
export type Visit = { reference: number | null; lastRequestAt: number | null };
export const REASONS = [
  'review_requested',
  'assigned',
  'mentioned',
  'replied',
  'no_reply',
  'changes_requested',
  'ci_failed',
  'conflict',
  'ready',
] as const;
export type ReasonCode = (typeof REASONS)[number]; // shared: the API and the screens name it
