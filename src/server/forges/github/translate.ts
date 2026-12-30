/** From what GitHub says to what aufait knows. Pure: no call is made here. */
import type { Account, CiState, ForgeAct } from '../../../shared/model.ts';
import type { ForgeItem, ForgeRepo } from '../connector.ts';
import {
  refused,
  type BranchNode,
  type Event,
  type ItemNode,
  type RepositoryNode,
  type RestCommit,
  type RestRepo,
  type Run,
} from './queries.ts';

type Actor = { __typename: string; login: string } | null;
type PullNode = Extract<ItemNode, { __typename: 'PullRequest' }>;
type ReviewEvent = Extract<Event, { __typename: 'PullRequestReview' }>;
type Context = { repo: ForgeRepo; me: string; teamReviews: Set<string>; ci: CiState };

const MENTION_DELAY = 2000; // GitHub records a mention at most that long after its cause

/** GitHub itself shows a deleted account as `ghost`. */
const account = (actor: Actor): Account =>
  actor === null
    ? { login: 'ghost', bot: false }
    : { login: actor.login, bot: actor.__typename === 'Bot' };

export function toItem(node: ItemNode, { repo, me, teamReviews, ci }: Context): ForgeItem {
  const pull = node.__typename === 'PullRequest' ? node : null;
  const acts = toActs(node);
  const mine = node.assignees.nodes.some(({ login }) => login === me);
  return {
    ref: node.id,
    repo,
    number: node.number,
    type: pull ? 'pr' : 'issue',
    title: node.title,
    author: account(node.author),
    state: pull?.merged ? 'merged' : node.closed ? 'closed' : 'open',
    draft: pull?.isDraft ?? false,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
    closedAt: node.closedAt,
    assignedAt: mine ? (lastAssigned(node, me) ?? node.createdAt) : null,
    reviewRequest: pull && toReviewRequest(pull, me, teamReviews.has(node.id)),
    mentionedAt: lastMention(node, acts, me),
    acts,
    pr: pull && {
      head: pull.headRefOid,
      ci,
      conflict: toConflict(pull.mergeable),
      ...opinions(pull),
      reviewRequired: pull.reviewDecision === 'REVIEW_REQUIRED',
      reviewPending: pull.reviewRequests.nodes.length > 0,
    },
  };
}

function toActs(node: ItemNode): ForgeAct[] {
  const acts: ForgeAct[] = [{ at: node.createdAt, by: account(node.author), kind: 'open' }];
  for (const event of node.timelineItems.nodes) {
    const act = toAct(event, node);
    if (act) acts.push(act);
  }
  return acts.sort((a, b) => a.at - b.at);
}

function toAct(event: Event, node: ItemNode): ForgeAct | null {
  switch (event.__typename) {
    case 'IssueComment':
      return { at: event.createdAt, by: account(event.author), kind: 'message' };
    case 'PullRequestReview': {
      if (event.submittedAt === null) return null;
      const says = event.body || event.comments.totalCount > 0;
      const kind = says ? 'message' : 'review';
      return { at: event.submittedAt, by: account(event.author), kind };
    }
    case 'PullRequestCommit': {
      const { author, committedDate } = event.commit;
      // Its date comes from the computer of whoever wrote it: before the pull request was there, in
      // the future, or none at all.
      const date = committedDate ?? node.createdAt;
      const at = Math.max(node.createdAt, Math.min(node.updatedAt, date));
      const by = author?.user ? { login: author.user.login, bot: false } : account(node.author);
      return { at, by, kind: 'commit' };
    }
    case 'ReviewRequestedEvent':
      return { at: event.createdAt, by: account(event.actor), kind: 'request' };
    case 'ClosedEvent':
    case 'MergedEvent':
      return { at: event.createdAt, by: account(event.actor), kind: 'close' };
    case 'ReopenedEvent':
      return { at: event.createdAt, by: account(event.actor), kind: 'open' };
    default:
      return null;
  }
}

/** As GraphQL would have given it. */
export const toCommit = ({ commit, author }: RestCommit): Event => ({
  __typename: 'PullRequestCommit',
  commit: {
    committedDate: commit.committer?.date ?? null,
    author: { user: author?.login === undefined ? null : { login: author.login } },
  },
});

function lastAssigned(node: ItemNode, me: string): number | null {
  let at: number | null = null;
  for (const event of node.timelineItems.nodes) {
    if (event.__typename === 'AssignedEvent' && event.assignee?.login === me) at = event.createdAt;
  }
  return at;
}

/** The actor of a mention is who is mentioned. By whom: whoever wrote just before. */
function lastMention(node: ItemNode, acts: ForgeAct[], me: string): number | null {
  let last: number | null = null;
  for (const event of node.timelineItems.nodes) {
    if (event.__typename !== 'MentionedEvent' || event.actor?.login !== me) continue;
    const at = event.createdAt;
    const causes = acts.filter(
      (act) =>
        (act.kind === 'open' || act.kind === 'message') &&
        act.at <= at &&
        at - act.at <= MENTION_DELAY
    );
    const byMe = causes.length > 0 && causes.every((act) => act.by.login === me);
    if (!byMe) last = at;
  }
  return last;
}

function toReviewRequest(
  pull: PullNode,
  me: string,
  toMyTeam: boolean
): ForgeItem['reviewRequest'] {
  const toMe = pull.reviewRequests.nodes.some((r) => r.requestedReviewer?.login === me);
  const team = pull.reviewRequests.nodes.some(
    ({ requestedReviewer: to }) => to === null || to.__typename.endsWith('Team')
  );
  if (!toMe && !(toMyTeam && team)) return null;
  let at = pull.createdAt;
  for (const event of pull.timelineItems.nodes) {
    if (event.__typename !== 'ReviewRequestedEvent') continue;
    const to = event.requestedReviewer;
    const isTeam = to === null || to.__typename.endsWith('Team'); // null: one the token cannot see
    if (toMe ? to?.login === me : isTeam) at = event.createdAt;
  }
  return { by: toMe ? 'me' : 'team', at };
}

/** One opinion for each person, the last one: a comment gives none, a dismissal takes it back. */
function opinions(pull: PullNode): {
  changesRequestedAt: number | null;
  approvedAt: number | null;
} {
  const last = new Map<string, ReviewEvent>();
  for (const event of pull.timelineItems.nodes) {
    if (event.__typename !== 'PullRequestReview') continue;
    if (['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(event.state)) {
      last.set(account(event.author).login, event);
    }
  }
  const latest = (state: string) => {
    const dates = [...last.values()].flatMap((r) =>
      r.state === state ? (r.submittedAt ?? []) : []
    );
    return dates.length > 0 ? Math.max(...dates) : null;
  };
  return { changesRequestedAt: latest('CHANGES_REQUESTED'), approvedAt: latest('APPROVED') };
}

/** Null while GitHub has not computed it. */
export function toConflict(mergeable: string): boolean | null {
  if (mergeable === 'CONFLICTING') return true;
  return mergeable === 'MERGEABLE' ? false : null;
}

const CI: Record<string, CiState> = {
  SUCCESS: 'success',
  FAILURE: 'failure',
  ERROR: 'failure',
  PENDING: 'pending',
  EXPECTED: 'pending',
};
/** What GitHub sums up for a commit. A failure in it may only be a cancelled run. */
export const rollupCi = (rollup: { state: string } | null | undefined): CiState =>
  rollup ? (CI[rollup.state] ?? 'unknown') : 'none';

/** GitHub says `pending` for a commit that has no status at all. */
export const statusCi = (status: { state: string; total_count: number }): CiState =>
  status.total_count === 0 ? 'none' : rollupCi({ state: status.state.toUpperCase() });

export const failed = ({ conclusion }: Run): boolean =>
  ['failure', 'timed_out', 'startup_failure', 'action_required'].includes(conclusion ?? '');

/** The state of a commit whose cancelled runs are the only ones that did not go well. */
export function ciWithoutCancelled(runs: Run[], status: CiState): CiState {
  if (status === 'failure') return 'failure';
  if (status === 'pending' || runs.some((run) => run.status !== 'completed')) return 'pending';
  const succeeded = status === 'success' || runs.some((run) => run.conclusion === 'success');
  return succeeded ? 'success' : 'none';
}

/** The last run of each workflow that says how it went, from a list that starts with the latest. */
export function lastResults(runs: Run[]): Map<number, Run> {
  const last = new Map<number, Run>();
  for (const run of runs) {
    const says = failed(run) || run.conclusion === 'success' || run.conclusion === 'neutral';
    if (says && !last.has(run.workflow_id)) last.set(run.workflow_id, run);
  }
  return last;
}

function toBranch({ defaultBranchRef: ref }: BranchNode): ForgeRepo['branch'] {
  if (ref === refused.value || ref?.target == null) return null;
  return { name: ref.name, head: ref.target.oid, ci: rollupCi(ref.target.statusCheckRollup) };
}

const ownerKind = (type: string) => (type === 'Organization' ? 'org' : 'user');

/** `node`: null when nothing of it could be read. */
export const fromRest = (repo: RestRepo, node: BranchNode | null | undefined): ForgeRepo => ({
  forgeId: String(repo.id),
  owner: { login: repo.owner.login, kind: ownerKind(repo.owner.type) },
  name: repo.name,
  archived: repo.archived,
  fork: repo.fork,
  createdAt: repo.created_at,
  canAdmin: repo.permissions.admin,
  canMerge: repo.permissions.push,
  // The list still names a branch that is refused, but names one for an empty repository too.
  branch:
    node?.defaultBranchRef === refused.value
      ? { name: repo.default_branch, head: null, ci: 'unknown' }
      : node
        ? toBranch(node)
        : null,
});

export const fromGraphql = (repo: RepositoryNode): ForgeRepo => ({
  forgeId: String(repo.databaseId),
  owner: { login: repo.owner.login, kind: ownerKind(repo.owner.__typename) },
  name: repo.name,
  archived: repo.isArchived,
  fork: repo.isFork,
  createdAt: repo.createdAt,
  canAdmin: repo.viewerPermission === 'ADMIN',
  canMerge: ['ADMIN', 'MAINTAIN', 'WRITE'].includes(repo.viewerPermission ?? ''),
  branch: toBranch(repo),
  ...(repo.defaultBranchRef === refused.value && { branchUnavailable: true }),
});
