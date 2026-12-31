/**
 * What the fake GitHub holds. A test changes it while the server runs, as people change the real one.
 * An event is written as GitHub gives it in GraphQL.
 */
export const DAY = 86_400_000;
export const NOW = Date.UTC(2026, 0, 15, 12);
/** Without milliseconds, like GitHub. */
export const iso = (time: number): string => `${new Date(time).toISOString().slice(0, 19)}Z`;

export type Actor = { __typename: string; login: string };
export type Reviewer = Actor | { __typename: 'Team' } | null; // null: a team the token cannot see
export type WorldEvent = { __typename: string } & Record<string, unknown>;

export type WorldToken = {
  state: 'valid' | 'pending' | 'expired'; // pending: the organisation has not approved it yet
  expiresAt: string | null; // as the header says it
  scopes: string | null; // null: a fine-grained token, whose rights are never told
  owners: string[] | null; // whose private repositories it reads; null: all of them
  contents: boolean; // reads the code of private repositories, which aufait does not ask for
  login: string | null; // whose token it is; null: mine
};
export type WorldRun = {
  workflow: number;
  sha: string;
  at: number;
  status: string;
  conclusion: string | null;
  event: string;
  branch: string;
};
export type WorldRepo = {
  id: number;
  owner: string;
  ownerType: 'User' | 'Organization';
  name: string;
  formerNames: string[]; // `owner/name`: GitHub redirects them
  private: boolean;
  archived: boolean;
  fork: boolean;
  createdAt: number;
  permission: 'ADMIN' | 'WRITE' | 'READ' | null; // null: a public repository of somebody else
  branch: { name: string; head: string } | null;
  actions: 'readable' | 'refused';
  commits: 'readable' | 'refused'; // their statuses and those of a pull request, in REST
  deletedWorkflows: number[];
  runs: WorldRun[];
  statuses: { sha: string; state: 'success' | 'failure' | 'pending' }[];
  refused: ('repository' | 'rollup')[]; // what the token may not read of it, in GraphQL
  failedChecks: string[]; // commits refused by another application, through the closed Checks API
};
export type WorldItem = {
  repo: number;
  number: number;
  type: 'issue' | 'pr';
  title: string;
  author: Actor | null;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  draft: boolean;
  createdAt: number;
  updatedAt: number;
  closedAt: number | null;
  assignees: string[];
  reviewers: Reviewer[]; // asked, and not done yet
  myTeam: boolean; // one of the teams asked is mine
  head: string;
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  events: WorldEvent[]; // oldest first
  refused: ('item' | 'reviewers' | 'rollup' | 'older events')[]; // to the token, in GraphQL
};
export type FakeRequest = {
  method: string;
  path: string;
  operation: string | null;
  status: 200 | 304 | null; // null: a query, or a call that failed
};
/** `down`: 502; `gatewayTimeout`: 504; `slow`: no answer; `rateLimited`: 403; `partial`: data with
 * an error next to it; `forbidden`: the same, for a refusal that does not say of what;
 * `resourceLimit`: the same, for a query that takes too much; `gaveUp`: a timeout told with a 200. */
export type Fault =
  | 'down'
  | 'gatewayTimeout'
  | 'slow'
  | 'rateLimited'
  | 'partial'
  | 'forbidden'
  | 'resourceLimit'
  | 'gaveUp'
  | 'incomplete';
export type World = {
  me: string;
  now: () => number; // for its allowances, which start again with each minute or hour
  tokens: Record<string, WorldToken>;
  repos: WorldRepo[];
  items: WorldItem[];
  fault: (request: FakeRequest, variables: Record<string, unknown>) => Fault | null;
};

export const TOKEN = 'token-of-ann';

export function world(fields: Partial<World> = {}): World {
  return {
    me: 'ann',
    now: Date.now,
    tokens: { [TOKEN]: token() },
    repos: [],
    items: [],
    fault: () => null,
    ...fields,
  };
}
export const token = (fields: Partial<WorldToken> = {}): WorldToken => ({
  state: 'valid',
  expiresAt: '2026-12-31 00:00:00 UTC',
  scopes: null,
  owners: null,
  contents: false,
  login: null,
  ...fields,
});
export const repo = (id: number, fields: Partial<WorldRepo> = {}): WorldRepo => ({
  id,
  owner: 'acme',
  ownerType: 'Organization',
  name: `widget-${id}`,
  formerNames: [],
  private: true,
  archived: false,
  fork: false,
  createdAt: NOW - 400 * DAY,
  permission: 'ADMIN',
  branch: { name: 'main', head: `head-of-${id}` },
  actions: 'readable',
  commits: 'readable',
  deletedWorkflows: [],
  runs: [],
  statuses: [],
  refused: [],
  failedChecks: [],
  ...fields,
});
export function item(
  repo: number,
  number: number,
  type: WorldItem['type'],
  fields: Partial<WorldItem> = {}
): WorldItem {
  const createdAt = fields.createdAt ?? NOW - 10 * DAY;
  return {
    repo,
    number,
    type,
    title: `Something about ${number}`,
    author: user('bob'),
    state: 'OPEN',
    draft: false,
    createdAt,
    updatedAt: createdAt,
    closedAt: null,
    assignees: [],
    reviewers: [],
    myTeam: false,
    head: `head-${repo}-${number}`,
    mergeable: 'MERGEABLE',
    reviewDecision: null,
    events: [],
    refused: [],
    ...fields,
  };
}
export const run = (sha: string, conclusion: string | null, fields: Partial<WorldRun> = {}) => ({
  workflow: 1,
  sha,
  at: NOW - DAY,
  status: conclusion === null ? 'in_progress' : 'completed',
  conclusion,
  event: 'push',
  branch: 'main',
  ...fields,
});

export const user = (login: string): Actor => ({ __typename: 'User', login });
export const robot = (login: string): Actor => ({ __typename: 'Bot', login });

const event = (__typename: string, at: number, fields: object): WorldEvent => ({
  __typename,
  createdAt: iso(at),
  ...fields,
});
export const comment = (at: number, author: Actor | null) => event('IssueComment', at, { author });
export const closed = (at: number, actor: Actor | null) => event('ClosedEvent', at, { actor });
export const merged = (at: number, actor: Actor | null) => event('MergedEvent', at, { actor });
export const reopened = (at: number, actor: Actor | null) => event('ReopenedEvent', at, { actor });
/** The actor of a mention is the person mentioned. */
export const mentioned = (at: number, who: Actor) => event('MentionedEvent', at, { actor: who });
export const assigned = (at: number, assignee: Actor) => event('AssignedEvent', at, { assignee });
export const requested = (at: number, actor: Actor | null, requestedReviewer: Reviewer) =>
  event('ReviewRequestedEvent', at, { actor, requestedReviewer });
export const review = (
  at: number | null, // null: started, and not sent
  author: Actor | null,
  state: string,
  { body = '', comments = 0 } = {}
): WorldEvent => ({
  __typename: 'PullRequestReview',
  submittedAt: at === null ? null : iso(at),
  author,
  state,
  body,
  comments: { totalCount: comments },
});
/** Whoever writes a commit dates it: `at` can be a text that is no date. */
export const commit = (at: number | string, login: string | null): WorldEvent => ({
  __typename: 'PullRequestCommit',
  commit: {
    committedDate: typeof at === 'string' ? at : iso(at),
    author: { user: login === null ? null : { login } },
  },
});
