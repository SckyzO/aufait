/**
 * What is asked of GitHub, and the shape of what it has to answer. A field that is missing or a date
 * that cannot be read stops the reading, but for the date of a commit, which is not GitHub's. No text
 * is asked for, but that of a review: GitHub tells in no other way that an approval says something.
 * It is reduced to a yes or no as it is read.
 */
import { z } from 'zod';

const ISSUE_EVENTS = 'ISSUE_COMMENT, ASSIGNED_EVENT, MENTIONED_EVENT, CLOSED_EVENT, REOPENED_EVENT';
const PULL_EVENTS = `${ISSUE_EVENTS}, PULL_REQUEST_REVIEW, PULL_REQUEST_COMMIT, REVIEW_REQUESTED_EVENT, MERGED_EVENT`;

const EVENTS = `
  totalCount
  pageInfo { hasPreviousPage startCursor }
  nodes {
    __typename
    ... on IssueComment { createdAt author { __typename login } }
    ... on AssignedEvent { createdAt assignee { __typename ... on User { login } } }
    ... on MentionedEvent { createdAt actor { __typename login } }
    ... on ClosedEvent { createdAt actor { __typename login } }
    ... on ReopenedEvent { createdAt actor { __typename login } }`;
const ISSUE_TIMELINE = `${EVENTS}
  }`;
const PULL_TIMELINE = `${EVENTS}
    ... on MergedEvent { createdAt actor { __typename login } }
    ... on PullRequestReview { submittedAt state body author { __typename login } comments { totalCount } }
    ... on PullRequestCommit { commit { committedDate author { user { login } } } }
    ... on ReviewRequestedEvent {
      createdAt
      actor { __typename login }
      requestedReviewer { __typename ... on User { login } }
    }
  }`;

// `state` is not asked for: its type differs for the two, and one query cannot ask for both.
const ITEM = `
  __typename id number title closed createdAt updatedAt closedAt
  author { __typename login }
  assignees(first: 20) { nodes { login } }`;
const ISSUE = `${ITEM}
  timelineItems(last: 40, itemTypes: [${ISSUE_EVENTS}]) {${ISSUE_TIMELINE}
  }`;
const PULL = `${ITEM}
  merged isDraft mergeable reviewDecision headRefOid
  statusCheckRollup { state }
  reviewRequests(first: 100) { nodes { requestedReviewer { __typename ... on User { login } } } }
  timelineItems(last: 40, itemTypes: [${PULL_EVENTS}]) {${PULL_TIMELINE}
  }`;
const BRANCH = `
  defaultBranchRef { name target { oid ... on Commit { statusCheckRollup { state } } } }`;
const REPOSITORY = `
  databaseId name isArchived isFork createdAt viewerPermission
  owner { __typename login }${BRANCH}`;

export const BRANCHES = `query Branches($ids: [ID!]!) {
  nodes(ids: $ids) { ... on Repository {${BRANCH} } }
}`;
export const ACCESS = `query Access($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { databaseId }
}`;
export const accessAnswer = z.object({
  repository: z.object({ databaseId: z.number() }).nullable(),
});
export const ITEMS = `query Items($ids: [ID!]!) {
  viewer { login }
  nodes(ids: $ids) {
    ... on Issue {${ISSUE} repository {${REPOSITORY} } }
    ... on PullRequest {${PULL} repository {${REPOSITORY} } }
  }
}`;
export const OLDER_EVENTS = `query OlderEvents($id: ID!, $before: String!) {
  node(id: $id) {
    ... on Issue {
      timelineItems(last: 100, before: $before, itemTypes: [${ISSUE_EVENTS}]) {${ISSUE_TIMELINE}
      }
    }
    ... on PullRequest {
      timelineItems(last: 100, before: $before, itemTypes: [${PULL_EVENTS}]) {${PULL_TIMELINE}
      }
    }
  }
}`;
const inRepository = (type: string, list: string, first: number, fields: string) =>
  `query Repository${type}s($owner: String!, $name: String!, $states: [${type}State!], $order: IssueOrder, $after: String) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    databaseId
    items: ${list}(first: ${first}, after: $after, states: $states, orderBy: $order) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes {${fields} }
    }
  }
}`;
// Larger pages of pull requests take GitHub close to the ten seconds it allows itself.
export const REPOSITORY_ISSUES = inRepository('Issue', 'issues', 50, ISSUE);
export const REPOSITORY_PULLS = inRepository('PullRequest', 'pullRequests', 25, PULL);
export const CHECKS = `query Checks($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on PullRequest {
      headRefOid mergeable statusCheckRollup { state } repository { name owner { login } }
    }
  }
}`;

const date = z
  .string()
  .transform((text) => Date.parse(text))
  .pipe(z.number()); // refuses NaN
/**
 * Whoever writes a commit dates it, and anyone may send one: a date that is none must not stop the
 * reading of all the rest. It is null.
 */
const commitDate = z
  .string()
  .nullish()
  .transform((text) => {
    const time = Date.parse(text ?? '');
    return Number.isNaN(time) ? null : time;
  });
const actor = z.object({ __typename: z.string(), login: z.string() }).nullable();
const rollup = z.object({ state: z.string() }).nullable();
const target = z.object({ oid: z.string(), statusCheckRollup: rollup.optional() });
/** Put in the place of what the token may not read: null says that there is nothing. */
export const refused = z.literal('REFUSED');
const branch = z.object({
  defaultBranchRef: z
    .object({ name: z.string(), target: target.nullable() })
    .or(refused)
    .nullable(),
});
// GitHub does not name the team when the token cannot see it.
const person = z.object({ __typename: z.string(), login: z.string().optional() }).nullable();

const dated = <T extends string>(type: T) =>
  z.object({ __typename: z.literal(type), createdAt: date, actor });
const event = z.discriminatedUnion('__typename', [
  z.object({ __typename: refused }),
  dated('MentionedEvent'),
  dated('ClosedEvent'),
  dated('MergedEvent'),
  dated('ReopenedEvent'),
  dated('ReviewRequestedEvent').extend({ requestedReviewer: person }),
  z.object({ __typename: z.literal('AssignedEvent'), createdAt: date, assignee: person }),
  z.object({ __typename: z.literal('IssueComment'), createdAt: date, author: actor }),
  z.object({
    __typename: z.literal('PullRequestReview'),
    submittedAt: date.nullable(), // null: started, and not sent
    state: z.string(),
    body: z.string().transform((text) => text.trim() !== ''),
    author: actor,
    comments: z.object({ totalCount: z.number() }),
  }),
  z.object({
    __typename: z.literal('PullRequestCommit'),
    commit: z.object({
      committedDate: commitDate,
      author: z.object({ user: z.object({ login: z.string() }).nullable() }).nullable(),
    }),
  }),
]);
export type Event = z.infer<typeof event>;
const timeline = z.object({
  totalCount: z.number(),
  pageInfo: z.object({ hasPreviousPage: z.boolean(), startCursor: z.string().nullable() }),
  nodes: z.array(event),
});

const common = z.object({
  id: z.string(),
  number: z.number(),
  title: z.string(),
  closed: z.boolean(),
  createdAt: date,
  updatedAt: date,
  closedAt: date.nullable(),
  author: actor,
  assignees: z.object({ nodes: z.array(z.object({ login: z.string() })) }),
  timelineItems: timeline,
});
export const itemNode = z.discriminatedUnion('__typename', [
  common.extend({ __typename: z.literal('Issue') }),
  common.extend({
    __typename: z.literal('PullRequest'),
    merged: z.boolean(),
    isDraft: z.boolean(),
    mergeable: z.string(),
    reviewDecision: z.string().nullable(),
    headRefOid: z.string(),
    statusCheckRollup: rollup,
    reviewRequests: z.object({ nodes: z.array(z.object({ requestedReviewer: person })) }),
  }),
]);
export type ItemNode = z.infer<typeof itemNode>;

const repository = branch.extend({
  databaseId: z.number(),
  name: z.string(),
  isArchived: z.boolean(),
  isFork: z.boolean(),
  createdAt: date,
  viewerPermission: z.string().nullable(),
  owner: z.object({ __typename: z.string(), login: z.string() }),
});
export type RepositoryNode = z.infer<typeof repository>;
export type BranchNode = z.infer<typeof branch>;

const viewer = z.object({ login: z.string() });
const nodes = <T extends z.ZodType>(node: T) => z.array(node.nullable());
export const branchesAnswer = z.object({ nodes: nodes(branch) });
export const itemsAnswer = z.object({
  viewer,
  nodes: nodes(itemNode.and(z.object({ repository }))),
});
export const olderEventsAnswer = z.object({
  node: z.object({ timelineItems: timeline }).nullable(),
});
export const repositoryAnswer = z.object({
  viewer,
  repository: z
    .object({
      databaseId: z.number(),
      items: z.object({
        totalCount: z.number(),
        pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
        nodes: z.array(itemNode),
      }),
    })
    .nullable(),
});
export type RepositoryAnswer = z.infer<typeof repositoryAnswer>;
export const checksAnswer = z.object({
  nodes: nodes(
    z.object({
      headRefOid: z.string(),
      mergeable: z.string(),
      statusCheckRollup: rollup,
      repository: z.object({ name: z.string(), owner: z.object({ login: z.string() }) }),
    })
  ),
});

export const userAnswer = z.object({ login: z.string() });
export const reposAnswer = z.array(
  z.object({
    id: z.number(),
    node_id: z.string(),
    name: z.string(),
    owner: z.object({ login: z.string(), type: z.string() }),
    default_branch: z.string(),
    archived: z.boolean(),
    fork: z.boolean(),
    created_at: date,
    permissions: z.object({ admin: z.boolean(), push: z.boolean() }),
  })
);
export type RestRepo = z.infer<typeof reposAnswer>[number];
export const searchAnswer = z.object({
  total_count: z.number(),
  incomplete_results: z.boolean(),
  items: z.array(z.object({ node_id: z.string(), updated_at: date })),
});
export const runsAnswer = z.object({
  total_count: z.number(),
  workflow_runs: z.array(
    z.object({
      workflow_id: z.number(),
      head_sha: z.string(),
      event: z.string(),
      status: z.string().nullable(),
      conclusion: z.string().nullable(),
      updated_at: date,
    })
  ),
});
export type Run = z.infer<typeof runsAnswer>['workflow_runs'][number];
export const commitsAnswer = z.array(
  z.object({
    commit: z.object({ committer: z.object({ date: commitDate }).nullable() }),
    // GitHub gives null, or nothing in it, for an address that is of no account.
    author: z.object({ login: z.string().optional() }).nullable(),
  })
);
export type RestCommit = z.infer<typeof commitsAnswer>[number];
export const workflowsAnswer = z.object({
  workflows: z.array(z.object({ id: z.number(), state: z.string() })),
});
export const statusAnswer = z.object({
  sha: z.string(),
  state: z.string(),
  total_count: z.number(),
});
