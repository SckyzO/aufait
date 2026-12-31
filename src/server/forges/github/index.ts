import type { z } from 'zod';
import type { CiState } from '../../../shared/model.ts';
import {
  ForgeError,
  type BranchCi,
  type Connection,
  type Connector,
  type ForgeItem,
  type ForgeRepo,
  type Http,
  type HttpResponse,
  type Identity,
  type ItemRef,
} from '../connector.ts';
import { TooHeavy } from '../http.ts';
import * as ask from './queries.ts';
import * as translate from './translate.ts';

const HOME = 'https://github.com';
const MAX_FOUND = 1000; // a search counts more, and gives no more
type GraphqlError = { type?: unknown; path?: unknown };

export const github: Connector = {
  kind: 'github',
  defaultUrl: HOME,
  connect: ({ baseUrl, token }, http) => connect(baseUrl, token, http),
  newTokenUrl(baseUrl, name, owner) {
    const query = new URLSearchParams({ name: name.slice(0, 40) });
    if (owner) query.set('target_name', owner.login);
    // An organisation can refuse a longer life.
    query.set('expires_in', owner?.kind === 'org' ? '90' : '365');
    for (const right of ['issues', 'pull_requests', 'actions', 'statuses'])
      query.set(right, 'read');
    return `${baseUrl}/settings/personal-access-tokens/new?${query}`;
  },
};

function connect(baseUrl: string, token: string, http: Http): Connection {
  const rest = baseUrl === HOME ? 'https://api.github.com' : `${baseUrl}/api/v3`;
  const graphql = baseUrl === HOME ? 'https://api.github.com/graphql' : `${baseUrl}/api/graphql`;
  const headers = {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'user-agent': 'aufait',
    'x-github-api-version': '2022-11-28',
    // Old objects have two identifiers. Without this, REST and GraphQL could each give another one
    // than the one that is stored.
    'x-github-next-global-id': '1',
  };
  let teamReviews: Set<string> | null = null; // the pull requests that wait for one of my teams

  // Calls

  /** `tag`: of an answer known already. What has not changed since has no body, and is free. */
  const get = (
    path: string,
    query: Record<string, string> = {},
    tag?: string
  ): Promise<HttpResponse> => {
    const search = new URLSearchParams(query).toString();
    const asked = tag === undefined ? headers : { ...headers, 'if-none-match': tag };
    return http.get(`${rest}${path}${search && `?${search}`}`, asked);
  };

  async function* pages<T>(path: string, query: Record<string, string>, answer: z.ZodType<T>) {
    for (let page = 1; ; page++) {
      const { body, headers } = await get(path, { ...query, per_page: '100', page: String(page) });
      yield parse(answer, body, path.slice(path.lastIndexOf('/') + 1));
      if (!headers.get('link')?.includes('rel="next"')) return;
    }
  }

  /**
   * What is gone is null, and what the token may not read is told by its place among the nodes: a
   * refusal is about one thing, and never stops the rest. Any other error is a failure.
   */
  async function query<T>(
    document: string,
    variables: Record<string, unknown>,
    answer: z.ZodType<T>
  ): Promise<{ data: T; gone: number; refused: Set<number> }> {
    const name = document.slice('query '.length, document.indexOf('('));
    const response = await http.query(graphql, document, variables, headers);
    const { data, errors: said } = (response.body ?? {}) as { data?: unknown; errors?: unknown };
    const errors: GraphqlError[] = Array.isArray(said) ? said : [];
    const refused = new Set<number>();
    let gone = 0;
    for (const error of errors) {
      if (isGone(error)) gone++;
      else if (error.type === 'FORBIDDEN' && Array.isArray(error.path)) {
        const index = refusedNode(name, data, error.path);
        if (index !== null) refused.add(index);
      } else {
        const code = /^[A-Z_]+$/.exec(String(error.type))?.[0] ?? 'an error';
        throw new ForgeError('forge_error', null, `${name}: GraphQL answered with ${code}`);
      }
    }
    return { data: parse(answer, data, name), gone, refused };
  }

  /** The nodes in the order of their identifiers, `most` at a time. */
  async function* nodes<N, A extends { nodes: (N | null)[] }>(
    document: string,
    refs: string[],
    most: number,
    answer: z.ZodType<A>
  ) {
    for (let from = 0, size = most; from < refs.length; from += size) {
      const page = await shrinking(Math.min(size, refs.length - from), (count) =>
        query(document, { ids: refs.slice(from, from + count) }, answer)
      );
      size = page.size;
      const ids = refs.slice(from, from + size);
      const { data, gone, refused } = page.read;
      // One that is missing without a word is not known to be gone.
      const missing = data.nodes.filter((node) => node === null).length;
      if (data.nodes.length !== ids.length || missing !== gone + refused.size) {
        throw new ForgeError('forge_error', null, 'nodes: some are missing');
      }
      yield { ids, data, refused };
    }
  }

  // Searches

  /**
   * All that a search finds. GitHub gives a thousand results at most: beyond, the period is cut in
   * two, down to a second. The oldest half is read first, and the last one has no end: what changes in
   * the meantime moves to it, and is not missed.
   */
  async function search(
    words: string,
    by: 'created' | 'updated',
    from: number,
    to: number | null = null
  ): Promise<ItemRef[]> {
    let period = '';
    if (to !== null) period = ` ${by}:${toDate(from)}..${toDate(to)}`;
    else if (from > 0) period = ` ${by}:>=${toDate(from)}`;
    const found: ItemRef[] = [];
    let total: number | undefined;
    const asked = { q: words + period, sort: by, order: 'desc' };
    for await (const page of pages('/search/issues', asked, ask.searchAnswer)) {
      total ??= page.total_count;
      if (page.incomplete_results || page.total_count !== total) {
        throw new ForgeError('forge_error', null, 'issues: the search was not complete');
      }
      if (page.total_count > MAX_FOUND) {
        const end = to ?? Math.max(Date.now(), ...page.items.map((item) => item.updated_at));
        const start = Math.floor(from / 1000);
        const last = Math.floor(end / 1000);
        if (last <= start) {
          throw new ForgeError('forge_error', null, 'issues: too many results for one second');
        }
        const middle = Math.floor((start + last) / 2) * 1000;
        const older = await search(words, by, from, middle);
        return [...older, ...(await search(words, by, middle + 1000, to))];
      }
      for (const item of page.items) found.push({ ref: item.node_id, updatedAt: item.updated_at });
    }
    if (new Set(found.map(({ ref }) => ref)).size !== total) {
      throw new ForgeError('forge_error', null, 'issues: missing search results');
    }
    return found;
  }

  const open = (words: string) => search(`is:open ${words}`, 'created', 0);

  /** `review-requested` also finds what is asked of my teams: the difference is theirs. */
  async function readTeamReviews() {
    const asked = await open('is:pull-request review-requested:@me');
    const byName = await open('is:pull-request user-review-requested:@me');
    const named = new Set(byName.map(({ ref }) => ref));
    teamReviews = new Set(asked.map(({ ref }) => ref).filter((ref) => !named.has(ref)));
    return { asked: [...asked, ...byName], ofTeams: teamReviews, directReviews: named };
  }

  // CI

  const repoPath = (owner: string, name: string) =>
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

  /**
   * GitHub sums up a cancelled run as a failure: a failure is looked into. What cannot be explained
   * is the check of another application, which the token is not allowed to read.
   */
  async function settle(path: string, head: string, state: CiState): Promise<CiState> {
    if (state !== 'failure') return state;
    const runs: ask.Run[] = [];
    try {
      const sha = { head_sha: head, exclude_pull_requests: 'true' };
      for await (const page of pages(`${path}/actions/runs`, sha, ask.runsAnswer)) {
        runs.push(...page.workflow_runs);
      }
      const cancelled = runs.some((run) => run.conclusion === 'cancelled');
      if (!cancelled || runs.some(translate.failed)) return 'failure';
      const { body } = await get(`${path}/commits/${head}/status`);
      const status = translate.statusCi(parse(ask.statusAnswer, body, 'status'));
      return translate.ciWithoutCancelled(runs, status);
    } catch (error) {
      if (isRefusal(error)) return 'failure';
      throw error;
    }
  }

  /**
   * The workflows of a branch whose last result is a failure, and whether any other succeeded. Null
   * when no run is newer than those of `tag`.
   */
  async function results(path: string, branch: string, tag?: string) {
    const asked = { branch, exclude_pull_requests: 'true' };
    const first = await get(`${path}/actions/runs`, { ...asked, per_page: '100' }, tag);
    if (first.body === undefined) return null;
    const recent = parse(ask.runsAnswer, first.body, 'runs');
    const last = translate.lastResults(recent.workflow_runs.filter(ofBranch));
    const more = recent.total_count > recent.workflow_runs.length;
    if (more || [...last.values()].some(translate.failed)) {
      // A deleted or disabled workflow would stay red for ever.
      const active = new Set<number>();
      for await (const page of pages(`${path}/actions/workflows`, {}, ask.workflowsAnswer)) {
        for (const { id, state } of page.workflows) if (state === 'active') active.add(id);
      }
      for (const id of last.keys()) if (!active.has(id)) last.delete(id);
      // Even a page of failures can be from a single busy workflow, since repaired.
      for (const id of active) {
        if (!more || last.has(id)) continue;
        const own = `${path}/actions/workflows/${id}/runs`;
        for await (const page of pages(own, asked, ask.runsAnswer)) {
          const result = translate.lastResults(page.workflow_runs.filter(ofBranch)).get(id);
          if (!result) continue;
          last.set(id, result);
          break;
        }
      }
    }
    const red = [...last.values()].filter(translate.failed);
    const green = [...last.values()].some((run) => run.conclusion === 'success');
    return { red, green, recent: recent.workflow_runs, tag: first.headers.get('etag') };
  }

  const failedAt = (red: ask.Run[]) => Math.max(...red.map((run) => run.updated_at));

  /**
   * The branch of a private repository, whose commit is refused in GraphQL. Nothing tells that it has
   * moved: it is asked for each time, for free as long as nothing has changed.
   */
  async function privateCi(
    path: string,
    branch: string,
    before: BranchCi | null
  ): Promise<BranchCi> {
    const [runsTag, statusTag] = before?.tags ?? [];
    let actions: Awaited<ReturnType<typeof results>> | 'refused';
    try {
      actions = await results(path, branch, runsTag);
      // No status can make a failed workflow any better.
      if (before && !actions && statusTag === undefined) return before;
    } catch (error) {
      if (!isRefusal(error)) throw error;
      actions = 'refused';
    }
    // With one that is missing, the others cannot tell that nothing has changed.
    const tags = (...found: (string | null)[]) =>
      found.includes(null) ? [] : found.filter((tag) => tag !== null);
    const failure = ({ red, tag }: { red: ask.Run[]; tag: string | null }): BranchCi => ({
      state: 'failure',
      at: failedAt(red),
      tags: tags(tag),
    });
    if (actions && actions !== 'refused' && actions.red.length > 0) return failure(actions);

    let read: HttpResponse;
    try {
      const status = `${path}/commits/${encodeURIComponent(branch)}/status`;
      read = await get(status, {}, actions ? undefined : statusTag);
    } catch (error) {
      if (!isRefusal(error)) throw error;
      return { state: 'unknown', at: null };
    }
    if (before && read.body === undefined) return before;
    const { sha: head, ...status } = parse(ask.statusAnswer, read.body, 'status');
    const statuses = translate.statusCi(status);
    if (actions === 'refused') {
      return { state: statuses === 'failure' ? 'failure' : 'unknown', at: null, head };
    }
    // Only the statuses have changed: the runs are needed too.
    actions ??= await results(path, branch);
    if (!actions) throw new ForgeError('forge_error', null, 'runs: no answer');
    if (actions.red.length > 0) return failure(actions);
    const own = actions.recent.filter((run) => run.head_sha === head);
    const state = translate.ciWithoutCancelled(own, statuses);
    return {
      // The last commit may have started no workflow: the result of the one before still holds.
      state: state === 'none' && actions.green ? 'success' : state,
      at: null,
      head,
      tags: tags(actions.tag, read.headers.get('etag')),
    };
  }

  // Items

  /** Refused here too, they are only missing: the rest of the discussion still counts. */
  async function commitsOf(path: string, number: number): Promise<ask.Event[]> {
    const commits: ask.Event[] = [];
    try {
      for await (const page of pages(`${path}/pulls/${number}/commits`, {}, ask.commitsAnswer)) {
        commits.push(...page.map(translate.toCommit));
      }
    } catch (error) {
      if (!isRefusal(error)) throw error;
    }
    return commits;
  }

  async function toItem(
    node: ask.ItemNode,
    repo: ForgeRepo,
    me: string,
    teams: Set<string>
  ): Promise<ForgeItem> {
    const { timelineItems } = node;
    let { pageInfo } = timelineItems;
    // All of them: missing my own words would tell that I never answered.
    let size = 100;
    while (pageInfo.hasPreviousPage) {
      const asked = { id: node.id, before: pageInfo.startCursor };
      const page = await shrinking(size, (last) =>
        query(ask.OLDER_EVENTS, { ...asked, last }, ask.olderEventsAnswer)
      );
      size = page.size;
      const older = page.read.data.node;
      if (!older) throw new ForgeError('forge_error', null, 'OlderEvents: gone while it was read');
      if (older.timelineItems.totalCount !== timelineItems.totalCount) {
        throw new ForgeError('forge_error', null, 'OlderEvents: the discussion changed');
      }
      timelineItems.nodes.unshift(...older.timelineItems.nodes);
      ({ pageInfo } = older.timelineItems);
    }
    let ci: CiState = 'none';
    if (node.__typename === 'PullRequest') {
      ci = translate.rollupCi(node.statusCheckRollup);
      // Neither the CI nor the commits of what is closed tell anything that is worth a call.
      if (!node.closed) {
        const path = repoPath(repo.owner.login, repo.name);
        ci = await settle(path, node.headRefOid, ci);
        // GraphQL refuses the commits of a private repository. Mine may answer a review.
        if (timelineItems.nodes.some((event) => event.__typename === ask.refused.value)) {
          timelineItems.nodes.push(...(await commitsOf(path, node.number)));
        }
      }
    }
    return translate.toItem(node, { repo, me, teamReviews: teams, ci });
  }

  /** The issues or the pull requests of a repository, page by page. */
  async function* inRepository(
    repo: ForgeRepo,
    { document, most }: { document: string; most: number },
    states: string[],
    order: { field: string; direction: string }
  ) {
    let size = most;
    let after: string | null = null;
    let total: number | undefined;
    const seen = new Set<string>();
    do {
      const variables = { owner: repo.owner.login, name: repo.name, states, order, after };
      const page: { size: number; read: { data: ask.RepositoryAnswer } } = await shrinking(
        size,
        (first) => query(document, { ...variables, first }, ask.repositoryAnswer)
      );
      size = page.size;
      const { data } = page.read;
      if (!data.repository || String(data.repository.databaseId) !== repo.forgeId) {
        throw new ForgeError('no_access', null, 'repository: no longer at this address');
      }
      const { nodes, pageInfo, totalCount } = data.repository.items;
      total ??= totalCount;
      const expected = seen.size + nodes.length;
      for (const node of nodes) seen.add(node.id);
      if (
        total !== totalCount ||
        seen.size !== expected ||
        (pageInfo.hasNextPage ? !pageInfo.endCursor : seen.size !== total)
      ) {
        throw new ForgeError('forge_error', null, 'repository: inconsistent pages');
      }
      yield { me: data.viewer.login, nodes };
      after = pageInfo.hasNextPage ? pageInfo.endCursor : null;
    } while (after !== null);
  }

  return {
    async identify(): Promise<Identity> {
      const { body, headers } = await get('/user');
      const { login } = parse(ask.userAnswer, body, 'user');
      const expiry = headers.get('github-authentication-token-expiration');
      const expiresAt = expiry === null ? null : Date.parse(expiry);
      if (Number.isNaN(expiresAt)) {
        throw new ForgeError('forge_error', null, 'user: the expiry of the token cannot be read');
      }
      return { login, rights: rightsOf(headers.get('x-oauth-scopes')), expiresAt };
    },

    async repos() {
      const found: ask.RestRepo[] = [];
      // From the oldest: one created in the meantime goes to the last page, and shifts no other.
      const order = { sort: 'created', direction: 'asc' };
      for await (const page of pages('/user/repos', order, ask.reposAnswer)) found.push(...page);
      const byNode = new Map(found.map((repo) => [repo.node_id, repo]));
      const repos: ForgeRepo[] = [];
      for await (const { ids, data } of nodes(
        ask.BRANCHES,
        [...byNode.keys()],
        100,
        ask.branchesAnswer
      )) {
        ids.forEach((id, index) => {
          const node = data.nodes[index];
          // Deleted since the list was read, which the next one tells, or refused.
          const repo = translate.fromRest(byNode.get(id)!, node);
          if (!node) repo.branchUnavailable = true;
          repos.push(repo);
        });
      }
      return repos;
    },

    async confirmAccess({ owner, name, forgeId }) {
      const { data } = await query(ask.ACCESS, { owner: owner.login, name }, ask.accessAnswer);
      if (!data.repository || String(data.repository.databaseId) !== forgeId) {
        throw new ForgeError('no_access', null, 'repository: no longer at this address');
      }
    },

    async mine(since) {
      const involved = [
        'is:issue involves:@me',
        'is:pull-request involves:@me',
        'is:pull-request review-involves:@me',
      ];
      const { asked, ofTeams, directReviews } = await readTeamReviews();
      const items = [...asked];
      for (const words of involved) items.push(...(await open(words)));
      for (const words of involved) items.push(...(await search(words, 'updated', since)));
      return { items: unique(items), teamReviews: ofTeams, directReviews };
    },

    async changed({ login, kind }, since) {
      const owned = `${kind === 'org' ? 'org' : 'user'}:${login}`;
      const issues = await search(`is:issue ${owned}`, 'updated', since);
      return unique([...issues, ...(await search(`is:pull-request ${owned}`, 'updated', since))]);
    },

    async items(refs) {
      const items = new Map<string, ForgeItem | null>();
      if (refs.length === 0) return items;
      const teams = teamReviews ?? (await readTeamReviews()).ofTeams;
      const wanted = [...new Set(refs)];
      for await (const { ids, data, refused } of nodes(ask.ITEMS, wanted, 25, ask.itemsAnswer)) {
        for (const [index, ref] of ids.entries()) {
          const node = data.nodes[index];
          if (refused.has(index)) continue;
          if (!node) {
            items.set(ref, null);
            continue;
          }
          const repo = translate.fromGraphql(node.repository);
          try {
            items.set(ref, await toItem(node, repo, data.viewer.login, teams));
          } catch (error) {
            if (!isRefusal(error)) throw error; // the beginning of a long discussion can be refused
          }
        }
      }
      return items;
    },

    async everything(repo, closedSince) {
      const teams = teamReviews ?? (await readTeamReviews()).ofTeams;
      const items = new Map<string, ForgeItem>();
      const oldest = { field: 'CREATED_AT', direction: 'ASC' };
      const latest = { field: 'UPDATED_AT', direction: 'DESC' };
      // Larger pages of pull requests take GitHub close to the ten seconds it allows itself.
      for (const [list, over] of [
        [{ document: ask.REPOSITORY_ISSUES, most: 50 }, ['CLOSED']],
        [{ document: ask.REPOSITORY_PULLS, most: 25 }, ['CLOSED', 'MERGED']],
      ] as const) {
        for await (const { me, nodes } of inRepository(repo, list, ['OPEN'], oldest)) {
          for (const node of nodes) items.set(node.id, await toItem(node, repo, me, teams));
        }
        // After what is open: what is closed in the meantime is read twice, and not missed.
        for await (const { me, nodes } of inRepository(repo, list, [...over], latest)) {
          for (const node of nodes) {
            if ((node.closedAt ?? 0) < closedSince) continue;
            items.set(node.id, await toItem(node, repo, me, teams));
          }
          // Closing is a change: past this one, all were closed before.
          if (nodes.some((node) => node.updatedAt < closedSince)) break;
        }
      }
      return [...items.values()];
    },

    async checks(refs) {
      const checks = [];
      for await (const { ids, data } of nodes(ask.CHECKS, refs, 100, ask.checksAnswer)) {
        for (const [index, ref] of ids.entries()) {
          const node = data.nodes[index];
          if (!node) continue;
          const { headRefOid: head, repository } = node;
          const path = repoPath(repository.owner.login, repository.name);
          const ci = await settle(path, head, translate.rollupCi(node.statusCheckRollup));
          checks.push({ ref, head, ci, conflict: translate.toConflict(node.mergeable) });
        }
      }
      return checks;
    },

    async branchCi({ owner, name, branch }, before) {
      if (branch === null) return { state: 'none', at: null };
      const path = repoPath(owner.login, name);
      if (branch.head === null) return privateCi(path, branch.name, before);
      let actions: Awaited<ReturnType<typeof results>> = null;
      try {
        actions = await results(path, branch.name);
      } catch (error) {
        if (!isRefusal(error)) throw error;
        if (branch.ci !== 'failure') return { state: 'unknown', at: null };
      }
      if (actions && actions.red.length > 0) {
        return { state: 'failure', at: failedAt(actions.red) };
      }
      // The last commit may have started no workflow: the result of the one before still holds.
      const state = await settle(path, branch.head, branch.ci);
      return { state: state === 'none' && actions?.green ? 'success' : state, at: null };
    },
  };
}

/**
 * What is too heavy for GitHub or for us is asked again for half as many, down to one. One alone
 * that still is fails as any reading does: nothing is ever left out. `size` is what got through, for
 * the pages that follow.
 */
async function shrinking<T>(
  size: number,
  read: (size: number) => Promise<T>
): Promise<{ size: number; read: T }> {
  for (;;) {
    try {
      return { size, read: await read(size) };
    } catch (error) {
      if (!(error instanceof TooHeavy) || size === 1) throw error;
      size = Math.floor(size / 2);
    }
  }
}

function parse<T>(answer: z.ZodType<T>, body: unknown, name: string): T {
  const { data, error } = answer.safeParse(body);
  if (!error) return data;
  // The place, and never what was read there.
  const place = error.issues[0]?.path.join('.');
  throw new ForgeError('forge_error', null, `${name}: not the answer expected, at ${place}`);
}

/** One thing that was asked for by its identifier or its name, and is not there. */
function isGone({ type, path }: GraphqlError): boolean {
  if (type !== 'NOT_FOUND' || !Array.isArray(path)) return false;
  return path.length === (path[0] === 'nodes' ? 2 : 1);
}

/**
 * Which node a refusal takes away, or null when the rest of it still says enough. A reviewer that is
 * null is a team the token cannot see. A CI or a branch that is null would be none at all: they are
 * marked, like the commits of a private pull request among its events.
 */
function refusedNode(name: string, data: unknown, path: unknown[]): number | null {
  if (path.at(-1) === 'requestedReviewer') return null;
  const mark = (end: number, value: unknown) => {
    let parent = data as Record<PropertyKey, unknown> | null | undefined;
    for (const key of path.slice(0, end)) parent = parent?.[key as string] as typeof parent;
    if (parent) parent[path[end] as string] = value;
    return null;
  };
  const ci = path.indexOf('statusCheckRollup');
  if (ci >= 0) return mark(ci, { state: ask.refused.value });
  const branch = path.indexOf('defaultBranchRef');
  if (branch >= 0) return mark(branch, ask.refused.value);
  const events = path.indexOf('timelineItems');
  if (events >= 0 && typeof path[events + 2] === 'number') {
    return mark(events + 2, { __typename: ask.refused.value });
  }
  if (path[0] === 'nodes' && typeof path[1] === 'number') {
    const { nodes } = (data ?? {}) as { nodes?: unknown[] };
    if (nodes) nodes[path[1]] = null; // what is left of it is not worth more
    return path[1];
  }
  if (path[0] === 'repository' || path[0] === 'node') {
    throw new ForgeError('no_access', null, `${name}: a part is refused to the token`);
  }
  throw new ForgeError('forge_error', null, `${name}: GraphQL answered with FORBIDDEN`);
}

const isRefusal = (error: unknown): boolean =>
  error instanceof ForgeError && error.problem === 'no_access';

/** The branch of a fork can bear the same name. */
const ofBranch = (run: ask.Run): boolean => !run.event.startsWith('pull_request');

const toDate = (time: number): string => `${new Date(time).toISOString().slice(0, 19)}Z`;

const unique = (items: ItemRef[]): ItemRef[] => [
  ...new Map(items.map((item) => [item.ref, item])).values(),
];

/** Only the classic tokens say what they may do. */
function rightsOf(scopes: string | null): Identity['rights'] {
  if (scopes === null) return 'unverifiable';
  const reads = (scope: string) => scope.startsWith('read:') || scope === 'user:email';
  return scopes
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .every(reads)
    ? 'read_only'
    : 'can_write';
}
