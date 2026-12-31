/**
 * A GitHub that runs on this machine, at the addresses of GitHub Enterprise Server. It refuses what
 * the real one refuses, with the same codes. The tests start it; it also runs by itself, with a small
 * world of its own: `node tests/fake-forge/server.ts`.
 */
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  connection,
  FORBIDDEN,
  parse,
  Refused,
  select,
  type GraphqlError,
  type Resolvers,
} from './graphql.ts';
import {
  iso,
  item,
  repo,
  run,
  user,
  world,
  type FakeRequest,
  type World,
  type WorldItem,
  type WorldRepo,
  type WorldRun,
  type WorldToken,
} from './world.ts';

class Answer extends Error {
  readonly status: number;
  readonly headers: Record<string, string>;
  constructor(status: number, message: string, headers: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}
type Reader = { world: World; token: WorldToken; newIds: boolean };
type Page = { body: unknown; next: boolean };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const notFound = () => new Answer(404, 'Not Found');

// What the token sees

const covers = ({ token }: Reader, { owner }: WorldRepo) =>
  token.state === 'valid' && (token.owners?.some((login) => same(login, owner)) ?? true);
const sees = (reader: Reader, repo: WorldRepo) =>
  !repo.private || (repo.permission !== null && covers(reader, repo));

/** The branches and the commits of what is private come with the right to read its code. */
const readsCode = ({ token }: Reader, repo: WorldRepo) => !repo.private || token.contents;

/** Without the header that asks for the new format, old objects keep the old one. */
const nodeId = ({ newIds }: Reader, id: string) => (newIds ? id : `old:${id}`);
const repoId = (repo: WorldRepo) => `R_${repo.id}`;
const itemId = (item: WorldItem) =>
  `${item.type === 'pr' ? 'PR' : 'I'}_${item.repo}_${item.number}`;

const repoOf = ({ world }: Reader, item: WorldItem) =>
  world.repos.find((repo) => repo.id === item.repo);
function visibleItems(reader: Reader): WorldItem[] {
  return reader.world.items.filter((item) => {
    const repo = repoOf(reader, item);
    return repo !== undefined && sees(reader, repo);
  });
}

/** Everything attached to a commit. Like GitHub, it takes a cancelled run for a failure. */
function rollup(repo: WorldRepo, sha: string): { state: string } | null {
  const states = [
    ...repo.runs
      .filter((run) => run.sha === sha)
      .map((run) => (run.status === 'completed' ? (run.conclusion ?? '') : 'pending')),
    ...repo.statuses.filter((status) => status.sha === sha).map((status) => status.state),
    ...(repo.failedChecks.includes(sha) ? ['failure'] : []),
  ];
  if (states.length === 0) return null;
  const bad = ['failure', 'cancelled', 'timed_out', 'startup_failure', 'action_required'];
  if (states.some((state) => bad.includes(state))) return { state: 'FAILURE' };
  return { state: states.includes('pending') ? 'PENDING' : 'SUCCESS' };
}

// GraphQL

const owner = (repo: WorldRepo) => ({ __typename: repo.ownerType, login: repo.owner });

function repositoryNode(reader: Reader, repo: WorldRepo): Resolvers {
  const list = (type: WorldItem['type']) => (args: Record<string, unknown>) => {
    const { field, direction } = args.orderBy as { field: string; direction: string };
    const by = field === 'UPDATED_AT' ? 'updatedAt' : 'createdAt';
    const items = reader.world.items
      .filter((item) => item.repo === repo.id && item.type === type)
      .filter((item) => (args.states as string[]).includes(item.state))
      .sort((a, b) => (direction === 'ASC' ? a[by] - b[by] : b[by] - a[by]));
    return connection(
      items.map((item) => itemNode(reader, repo, item)),
      args
    );
  };
  const { branch } = repo;
  return {
    __typename: 'Repository',
    id: nodeId(reader, repoId(repo)),
    databaseId: repo.id,
    name: repo.name,
    owner: owner(repo),
    isArchived: repo.archived,
    isFork: repo.fork,
    createdAt: iso(repo.createdAt),
    viewerPermission: repo.permission ?? 'READ',
    defaultBranchRef:
      branch && !readsCode(reader, repo)
        ? FORBIDDEN
        : branch && {
            name: branch.name,
            target: {
              __typename: 'Commit',
              oid: branch.head,
              statusCheckRollup: repo.refused.includes('rollup')
                ? FORBIDDEN
                : rollup(repo, branch.head),
            },
          },
    issues: list('issue'),
    pullRequests: list('pr'),
  };
}

function itemNode(reader: Reader, repo: WorldRepo, item: WorldItem): Resolvers | typeof FORBIDDEN {
  if (item.refused.includes('item')) return FORBIDDEN;
  const reviewers = item.refused.includes('reviewers');
  const typeName = (name: string) =>
    name.toLowerCase().replace(/(?:^|_)(.)/g, (_, letter: string) => letter.toUpperCase());
  const node = {
    id: nodeId(reader, itemId(item)),
    number: item.number,
    title: item.title,
    author: item.author,
    closed: item.state !== 'OPEN',
    createdAt: iso(item.createdAt),
    updatedAt: iso(item.updatedAt),
    closedAt: item.closedAt === null ? null : iso(item.closedAt),
    repository: () => repositoryNode(reader, repo),
    assignees: (args: Record<string, unknown>) =>
      connection(
        item.assignees.map((login) => ({ __typename: 'User', login })),
        args
      ),
    timelineItems: (args: Record<string, unknown>) => {
      if (args.before && item.refused.includes('older events')) return FORBIDDEN;
      const types = (args.itemTypes as string[]).map(typeName);
      const events = item.events
        .filter((event) => types.includes(event.__typename))
        .map((event) => {
          if (event.__typename === 'PullRequestCommit' && !readsCode(reader, repo)) {
            return FORBIDDEN;
          }
          return reviewers && 'requestedReviewer' in event
            ? { ...event, requestedReviewer: FORBIDDEN }
            : event;
        });
      return connection(events, args);
    },
  };
  if (item.type === 'issue') return { __typename: 'Issue', ...node };
  return {
    __typename: 'PullRequest',
    ...node,
    merged: item.state === 'MERGED',
    isDraft: item.draft,
    mergeable: item.mergeable,
    reviewDecision: item.reviewDecision,
    headRefOid: item.head,
    statusCheckRollup: item.refused.includes('rollup') ? FORBIDDEN : rollup(repo, item.head),
    reviewRequests: (args: Record<string, unknown>) =>
      connection(
        item.reviewers.map((reviewer) => ({
          requestedReviewer: reviewers ? FORBIDDEN : reviewer,
        })),
        args
      ),
  };
}

function graphql(reader: Reader, document: string, variables: Record<string, unknown>) {
  const errors: GraphqlError[] = [];
  const missing = (path: (string | number)[], message: string) => {
    errors.push({ type: 'NOT_FOUND', path, message });
    return null;
  };
  const node = (id: string): Resolvers | typeof FORBIDDEN | null => {
    const wanted = id.replace(/^old:/, '');
    const repo = reader.world.repos.find((one) => repoId(one) === wanted);
    if (repo?.refused.includes('repository')) return FORBIDDEN;
    if (repo) return sees(reader, repo) ? repositoryNode(reader, repo) : null;
    const item = visibleItems(reader).find((one) => itemId(one) === wanted);
    const home = item && repoOf(reader, item);
    return item && home ? itemNode(reader, home, item) : null;
  };
  const unresolved = (id: string) => `Could not resolve to a node with the global id of '${id}'`;
  const root: Resolvers = {
    __typename: 'Query',
    viewer: { __typename: 'User', login: reader.world.me },
    node: ({ id }: { id: string }) => node(id) ?? missing(['node'], unresolved(id)),
    nodes: ({ ids }: { ids: string[] }) => {
      if (ids.length > 100) throw new Refused('You may not provide more than 100 node ids');
      return ids.map((id, index) => node(id) ?? missing(['nodes', index], unresolved(id)));
    },
    repository: (args: { owner: string; name: string }) => {
      const repo = findRepo(reader, args.owner, args.name)?.repo;
      if (repo) return repositoryNode(reader, repo);
      return missing(['repository'], 'Could not resolve to a Repository');
    },
  };
  const data = select(root, parse(document, variables).fields, { path: [], errors });
  return errors.length > 0 ? { data, errors } : { data };
}

// REST

type CommitEvent = {
  commit: { committedDate: string; author: { user: { login: string } | null } };
};

function findRepo(reader: Reader, login: string, name: string) {
  const readable = reader.world.repos.filter((repo) => sees(reader, repo));
  const repo = readable.find((one) => same(one.owner, login) && same(one.name, name));
  if (repo) return { repo, moved: false };
  const former = readable.find((one) => one.formerNames.some((n) => same(n, `${login}/${name}`)));
  return former && { repo: former, moved: true };
}

function paged<T>(list: T[], query: URLSearchParams): { slice: T[]; next: boolean } {
  const size = Math.min(100, Number(query.get('per_page') ?? 30));
  const end = Number(query.get('page') ?? 1) * size;
  return { slice: list.slice(end - size, end), next: end < list.length };
}

const RANGE = /^(?:>=(?<from>[^.]+)|(?<first>.+)\.\.(?<last>.+))$/;
function within(range: string, time: number): boolean {
  const { from, first, last } = RANGE.exec(range)?.groups ?? {};
  const [start, end] = [Date.parse(from ?? first ?? ''), last ? Date.parse(last) : Infinity];
  if (Number.isNaN(start) || Number.isNaN(end)) throw new Answer(422, 'Validation Failed');
  return time >= start && time <= end;
}

function matches(reader: Reader, item: WorldItem, word: string): boolean {
  const { me } = reader.world;
  const [, key = '', value = ''] = /^([a-z-]+):(.+)$/.exec(word) ?? [];
  const wroteOrNamed = (event: WorldItem['events'][number], types: string[], field: string) =>
    types.includes(event.__typename) && (event[field] as { login?: string } | null)?.login === me;
  const askedByName = item.reviewers.some((r) => r !== null && 'login' in r && r.login === me);
  switch (key === 'is' ? word : key) {
    case 'is:issue':
      return item.type === 'issue';
    case 'is:pull-request':
      return item.type === 'pr';
    case 'is:open':
      return item.state === 'OPEN';
    case 'user':
    case 'org':
      return same(repoOf(reader, item)?.owner ?? '', value);
    case 'updated':
      return within(value, item.updatedAt);
    case 'created':
      return within(value, item.createdAt);
    case 'involves':
      return (
        item.author?.login === me ||
        item.assignees.includes(me) ||
        item.events.some(
          (event) =>
            wroteOrNamed(event, ['IssueComment'], 'author') ||
            wroteOrNamed(event, ['MentionedEvent'], 'actor')
        )
      );
    case 'review-involves':
      return (
        askedByName ||
        item.myTeam ||
        item.events.some((event) => wroteOrNamed(event, ['PullRequestReview'], 'author'))
      );
    case 'review-requested':
      return askedByName || item.myTeam;
    case 'user-review-requested':
      return askedByName;
    default:
      throw new Error(`the fake GitHub does not know how to search ${word}`);
  }
}

function search(reader: Reader, query: URLSearchParams, incomplete: boolean): Page {
  const words = (query.get('q') ?? '').split(' ');
  if (!words.includes('is:issue') && !words.includes('is:pull-request')) {
    throw new Answer(422, "Query must include 'is:issue' or 'is:pull-request'");
  }
  // One cannot search an owner of whom nothing can be read.
  const owner = words.find((word) => /^(user|org):/.test(word))?.replace(/^\w+:/, '');
  const known = reader.world.repos.some((r) => same(r.owner, owner ?? '') && sees(reader, r));
  if (owner && !known) throw new Answer(422, 'Validation Failed');
  if (Number(query.get('page') ?? 1) * Number(query.get('per_page') ?? 30) > 1000) {
    throw new Answer(422, 'Only the first 1000 search results are available');
  }
  const by = query.get('sort') === 'created' ? 'createdAt' : 'updatedAt';
  const found = visibleItems(reader)
    .filter((item) => words.every((word) => matches(reader, item, word)))
    .sort((a, b) => b[by] - a[by]);
  const { slice, next } = paged(found.slice(0, 1000), query);
  const items = slice.map((item) => ({
    node_id: nodeId(reader, itemId(item)),
    number: item.number,
    title: item.title,
    updated_at: iso(item.updatedAt),
    repository_url: `http://fake.example/api/v3/repos/${repoOf(reader, item)?.owner}/${repoOf(reader, item)?.name}`,
  }));
  return { body: { total_count: found.length, incomplete_results: incomplete, items }, next };
}

function runs(list: WorldRun[], query: URLSearchParams): Page {
  const { head_sha, branch, status } = Object.fromEntries(query);
  const found = list
    .filter((run) => head_sha === undefined || run.sha === head_sha)
    .filter((run) => branch === undefined || run.branch === branch)
    .filter((run) => status === undefined || [run.status, run.conclusion].includes(status))
    .sort((a, b) => b.at - a.at);
  const { slice, next } = paged(found, query);
  const workflow_runs = slice.map((run) => ({
    workflow_id: run.workflow,
    head_sha: run.sha,
    head_branch: run.branch,
    event: run.event,
    status: run.status,
    conclusion: run.conclusion,
    updated_at: iso(run.at),
  }));
  return { body: { total_count: found.length, workflow_runs }, next };
}

function rest(reader: Reader, url: URL, incomplete: boolean): Page {
  const path = url.pathname.replace(/^\/api\/v3/, '');
  const query = url.searchParams;
  if (path === '/user') {
    return { body: { login: reader.token.login ?? reader.world.me, type: 'User' }, next: false };
  }
  if (path === '/user/repos') {
    const mine = reader.world.repos.filter((r) => r.permission !== null && covers(reader, r));
    const { slice, next } = paged(mine, query);
    const body = slice.map((repo) => ({
      id: repo.id,
      node_id: nodeId(reader, repoId(repo)),
      name: repo.name,
      private: repo.private,
      owner: { login: repo.owner, type: repo.ownerType },
      archived: repo.archived,
      fork: repo.fork,
      default_branch: repo.branch?.name ?? 'main', // an empty repository has the name of one too
      created_at: iso(repo.createdAt),
      permissions: { admin: repo.permission === 'ADMIN', push: repo.permission !== 'READ' },
    }));
    return { body, next };
  }
  if (path === '/search/issues') return search(reader, query, incomplete);
  return inRepository(reader, path, query);
}

function inRepository(reader: Reader, path: string, query: URLSearchParams): Page {
  const byId = /^\/repositories\/(\d+)(\/.*)$/.exec(path);
  const byName = /^\/repos\/([^/]+)\/([^/]+)(\/.*)$/.exec(path);
  let repo: WorldRepo | undefined;
  if (byId) {
    repo = reader.world.repos.find((one) => one.id === Number(byId[1]) && sees(reader, one));
  } else if (byName) {
    const found = findRepo(reader, byName[1] ?? '', byName[2] ?? '');
    if (found?.moved) {
      const location = `/api/v3/repositories/${found.repo.id}${byName[3]}?${query}`;
      throw new Answer(301, 'Moved Permanently', { location });
    }
    repo = found?.repo;
  }
  const rest = byId?.[2] ?? byName?.[3] ?? '';
  if (!repo) throw notFound();

  const refused = () => new Answer(403, 'Resource not accessible by personal access token');
  if (/^\/commits\/[^/]+\/check-runs$/.test(rest)) throw refused();
  if (rest.startsWith('/actions/') && repo.actions === 'refused') throw refused();
  if (rest === '/actions/runs') return runs(repo.runs, query);
  if (rest === '/actions/workflows') {
    const { slice, next } = paged([...new Set(repo.runs.map((run) => run.workflow))], query);
    const state = (id: number) => (repo.deletedWorkflows.includes(id) ? 'deleted' : 'active');
    return { body: { workflows: slice.map((id) => ({ id, state: state(id) })) }, next };
  }
  const workflow = /^\/actions\/workflows\/(\d+)\/runs$/.exec(rest)?.[1];
  if (workflow) {
    return runs(
      repo.runs.filter((run) => run.workflow === Number(workflow)),
      query
    );
  }
  if (rest.startsWith('/branches/') && !readsCode(reader, repo)) throw refused();
  const pull = /^\/pulls\/(\d+)\/commits$/.exec(rest)?.[1];
  if (pull) {
    if (repo.commits === 'refused') throw refused();
    const item = reader.world.items.find((i) => i.repo === repo.id && i.number === Number(pull));
    if (item?.type !== 'pr') throw notFound();
    const { slice, next } = paged(
      item.events.filter((event) => event.__typename === 'PullRequestCommit') as object[],
      query
    );
    const body = (slice as CommitEvent[]).map(({ commit }) => ({
      commit: { committer: { date: commit.committedDate } },
      author: commit.author.user,
    }));
    return { body, next };
  }
  const ref = /^\/commits\/([^/]+)\/status$/.exec(rest)?.[1];
  if (ref) {
    if (repo.commits === 'refused') throw refused();
    const name = decodeURIComponent(ref);
    const sha = name === repo.branch?.name ? repo.branch.head : name;
    const states = repo.statuses.filter((status) => status.sha === sha).map((s) => s.state);
    let state = 'success';
    if (states.length === 0 || states.includes('pending')) state = 'pending';
    if (states.includes('failure')) state = 'failure';
    return { body: { sha, state, total_count: states.length }, next: false };
  }
  throw notFound();
}

// HTTP

const BURST = 50; // calls at the same time, which GitHub takes for an abuse

async function textOf(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString();
}

export async function startFakeForge(
  world: World,
  { host, port }: { host: string; port: number } = { host: '127.0.0.1', port: 0 }
) {
  const requests: FakeRequest[] = [];
  const spent = {
    graphql: { used: 0, until: 0 },
    rest: { used: 0, until: 0 },
    search: { used: 0, until: 0 },
  };

  let atOnce = 0;

  async function answer(request: IncomingMessage, response: ServerResponse) {
    atOnce++;
    response.once('close', () => void atOnce--);
    const url = new URL(request.url ?? '/', 'http://fake.example');
    const isGraphql = url.pathname === '/api/graphql';
    const text = await textOf(request);
    const posted = isGraphql && request.method === 'POST' ? JSON.parse(text) : {};
    const operation = /^\s*query (\w+)/.exec(posted.query ?? '')?.[1] ?? null;
    const call: FakeRequest = {
      method: request.method ?? '',
      path: `${url.pathname}${url.search}`,
      operation,
      status: null,
    };
    requests.push(call);

    const kind = isGraphql ? 'graphql' : url.pathname.includes('/search/') ? 'search' : 'rest';
    const allowance = spent[kind];
    if (world.now() >= allowance.until) {
      allowance.used = 0;
      allowance.until = world.now() + (kind === 'search' ? 60_000 : 3_600_000);
    }
    const limit = kind === 'search' ? 30 : 5000;
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      // What has not changed since it was read costs nothing.
      const used = status === 304 ? allowance.used : ++allowance.used;
      response.writeHead(status, {
        date: new Date(world.now()).toUTCString(),
        'content-type': 'application/json',
        'x-ratelimit-limit': limit,
        'x-ratelimit-used': used,
        'x-ratelimit-remaining': Math.max(0, limit - used),
        'x-ratelimit-reset': Math.ceil(allowance.until / 1000),
        ...headers,
      });
      response.end(status === 304 ? undefined : JSON.stringify(body));
    };

    const fault = world.fault(call, posted.variables ?? {});
    if (fault === 'slow') return;
    try {
      if (atOnce >= BURST) throw new Answer(429, 'You have exceeded a secondary rate limit');
      if (fault === 'down') throw new Answer(502, 'Bad Gateway');
      if (fault === 'gatewayTimeout') throw new Answer(504, 'Gateway Timeout');
      if (fault === 'rateLimited') {
        throw new Answer(403, 'API rate limit exceeded', { 'x-ratelimit-remaining': '0' });
      }
      const [, given = ''] = /^Bearer (.+)$/.exec(request.headers.authorization ?? '') ?? [];
      const token = world.tokens[given];
      if (!token || token.state === 'expired') throw new Answer(401, 'Bad credentials');
      if (!request.headers['user-agent']) throw new Answer(403, 'User-Agent is required');
      const newIds = request.headers['x-github-next-global-id'] === '1';
      const reader = { world, token, newIds };

      if (isGraphql) {
        if (request.method !== 'POST') throw notFound();
        const body = graphql(reader, posted.query, posted.variables);
        if (fault === 'resourceLimit') {
          const message = 'Resource limits for this query exceeded.';
          return send(200, { ...body, errors: [{ type: 'RESOURCE_LIMITS_EXCEEDED', message }] });
        }
        if (fault === 'gaveUp') {
          const message =
            'Something went wrong while executing your query. This may be the result of a timeout, or it could be a GitHub bug.';
          return send(200, { data: null, errors: [{ message }] });
        }
        if (fault === 'forbidden') {
          return send(200, { ...body, errors: [{ type: 'FORBIDDEN', message: 'Not accessible' }] });
        }
        if (fault !== 'partial') return send(200, body);
        const message = 'Something went wrong while executing your query';
        return send(200, { ...body, errors: [{ type: 'INTERNAL', message }] });
      }
      if (request.method !== 'GET') throw notFound();
      const { body, next } = rest(reader, url, fault === 'incomplete');
      const headers: Record<string, string> = {};
      if (token.expiresAt) headers['github-authentication-token-expiration'] = token.expiresAt;
      if (token.scopes !== null) headers['x-oauth-scopes'] = token.scopes;
      if (next) {
        const following = new URL(url);
        following.searchParams.set('page', String(Number(url.searchParams.get('page') ?? 1) + 1));
        headers.link = `<${following.href}>; rel="next"`;
      }
      const etag = `W/"${createHash('sha256').update(JSON.stringify(body)).digest('hex')}"`;
      headers.etag = etag;
      const unchanged = request.headers['if-none-match'] === etag;
      call.status = unchanged ? 304 : 200;
      send(call.status, body, headers);
    } catch (error) {
      // GraphQL says what it does not understand with a 200.
      if (error instanceof Refused) send(200, { errors: [{ message: error.message }] });
      else if (error instanceof Answer) {
        send(error.status, { message: error.message }, error.headers);
      } else throw error;
    }
  }

  const server = createServer((request, response) => {
    answer(request, response).catch((error: unknown) => {
      console.error(error);
      response.destroy();
    });
  });
  await new Promise<void>((done) => server.listen(port, host, done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    world,
    requests,
    close: async () => {
      const closing = new Promise<void>((done) => server.close(() => done()));
      server.closeAllConnections();
      await closing;
    },
  };
}
export type FakeForge = Awaited<ReturnType<typeof startFakeForge>>;

if (import.meta.main) {
  const small = world({
    repos: [
      repo(1, { runs: [run('head-of-1', 'success'), run('head-1-3', 'cancelled')] }),
      repo(2, { owner: 'ann', ownerType: 'User', private: false }),
      repo(3, { archived: true, branch: null }),
    ],
    items: [
      item(1, 1, 'issue', { assignees: ['ann'] }),
      item(1, 2, 'issue'),
      item(1, 3, 'pr', { author: user('ann') }),
      item(2, 1, 'pr', { reviewers: [user('ann')] }),
    ],
  });
  await startFakeForge(small, { host: '0.0.0.0', port: Number(process.env.PORT ?? 8080) });
}
