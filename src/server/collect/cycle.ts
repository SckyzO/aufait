/**
 * Reads one source and stores what it found. Two things hold it together: only a complete reading
 * erases anything, and what a token is no longer shown is not taken for deleted.
 */
import type { SourceStatus } from '../../shared/model.ts';
import { repoIdOf, type StoredRepo } from '../db/forge-data.ts';
import { hostOf, type Source, tokenContext } from '../db/sources.ts';
import type { Stores } from '../db/stores.ts';
import { ForgeError, type ForgeRepo } from '../forges/connector.ts';
import { type Budget, createHttp } from '../forges/http.ts';
import { currentMarks } from '../marks.ts';
import { VaultError } from '../secrets.ts';
import { readBranches, readChecks } from './ci.ts';
import { type CollectDeps, fold, KEPT, readableRepos, type Tally } from './context.ts';
import { readInFull } from './full.ts';
import { readItems } from './items.ts';
import { missingRepos } from './snapshot.ts';

/**
 * Never throws for a forge that fails: the source says what happened. Stopped by the signal, it
 * throws its reason, and the next cycle asks again for the same time.
 */
export async function runCycle(sourceId: string, deps: CollectDeps): Promise<void> {
  const { stores, now, log } = deps;
  const startedAt = now();
  let source = sourceOf(stores, sourceId);
  if (!source || (source.resumeAt ?? 0) > startedAt) return;
  // Even an interruption on the first request must be visible to the scheduler at restart.
  stores.sources.saveRun(sourceId, { lastTryAt: startedAt });
  const tally: Tally = { repos: 0, items: new Set(), calls: { graphql: 0, rest: 0, search: 0 } };
  // First of all: the token in place may be the one that no longer works.
  await tryNextToken(source, tally, deps);
  source = sourceOf(stores, sourceId);
  if (!source) return;
  let problem: SourceStatus['problem'];
  try {
    problem = await collect(source, startedAt, tally, deps);
  } catch (error) {
    if (!(error instanceof ForgeError || error instanceof VaultError)) throw error;
    log.warn('collection_failed', { source: sourceId, error });
    const failure =
      error instanceof ForgeError
        ? error
        : { problem: 'token_unreadable' as const, resumeAt: null };
    problem = failure.problem;
    stores.sources.saveRun(sourceId, { problem, resumeAt: failure.resumeAt });
  }
  logCycle(sourceId, startedAt, problem, tally, deps);
}

/** A line that cannot be written is not worth a collection. */
function logCycle(
  sourceId: string,
  startedAt: number,
  problem: SourceStatus['problem'],
  { repos, items, calls: { graphql, rest, search: searches } }: Tally,
  { stores, now, log }: CollectDeps
): void {
  try {
    // It may have been removed while it was read, and its lines with it.
    if (!sourceOf(stores, sourceId)) return;
    const read = { repos, items: items.size, graphql, rest, searches };
    stores.cycles.add(sourceId, { startedAt, endedAt: now(), problem, ...read });
  } catch (error) {
    log.warn('cycle_not_logged', { source: sourceId, error });
  }
}

const sourceOf = (stores: Stores, id: string): Source | undefined =>
  stores.sources.all().find((source) => source.id === id);

/** The budget is that of the account, which other sources and cycles share: this one counts apart. */
function counting(budget: Budget, calls: Tally['calls']): Budget {
  return {
    async take(kind, cost, signal) {
      await budget.take(kind, cost, signal);
      calls[kind]++;
    },
    giveBack(kind) {
      calls[kind]--;
      budget.giveBack(kind);
    },
    report: (kind, remaining, resetAt) => budget.report(kind, remaining, resetAt),
  };
}

function connect(
  source: Source,
  token: string,
  login: string,
  { calls }: Tally,
  deps: CollectDeps
) {
  const { connectors, budgets, signal, now } = deps;
  const connector = connectors[source.kind];
  if (!connector) throw new Error(`no connector for ${source.kind}`);
  const budget = budgets.of(hostOf(source.baseUrl), login);
  const http = createHttp({ fetch, budget: counting(budget, calls), signal, now });
  const connection = connector.connect({ baseUrl: source.baseUrl, token }, http);
  return { budget, connection, http };
}

/** Those of its owners only: another source may read the others with the same account. */
function ofSource(source: Source, repos: ForgeRepo[]): ForgeRepo[] {
  const owners = new Set(source.owners.map(({ login }) => fold(login)));
  return repos.filter(({ owner }) => owners.has(fold(owner.login)));
}

/** Puts the next token in place as soon as it reads all that the current one does. */
async function tryNextToken(source: Source, tally: Tally, deps: CollectDeps): Promise<void> {
  const { stores, snapshot, vault, log } = deps;
  const { id, me, nextToken } = source;
  if (nextToken === null) return;
  try {
    const token = vault.open(nextToken, tokenContext(source));
    const { connection } = connect(source, token, me ?? '', tally, deps);
    const { login } = await connection.identify();
    if (me !== null && fold(login) !== fold(me)) {
      log.warn('next_token_of_another_account', { source: id });
      return;
    }
    const repos = ofSource(source, await connection.repos());
    const read = new Set(repos.map(({ forgeId }) => repoIdOf(source.baseUrl, forgeId)));
    stores.atomic(() => {
      // Another one may have been pasted in the meantime, of which nothing is known.
      const waiting = sourceOf(stores, id)?.nextToken;
      if (!waiting || !Buffer.from(waiting).equals(nextToken)) return;
      const missing = missingRepos(stores, snapshot(), id, read);
      // One that waits for its approval reads nothing: it would only stop the source.
      if (missing === 0 && read.size > 0) stores.sources.promoteNextToken(id);
      else stores.sources.saveRun(id, { nextMissing: missing });
    });
  } catch (error) {
    if (!(error instanceof ForgeError || error instanceof VaultError)) throw error;
    log.warn('next_token_failed', { source: id, error });
  }
}

/** Gives the problem that the source is left with, when nothing was thrown. */
async function collect(
  source: Source,
  startedAt: number,
  tally: Tally,
  deps: CollectDeps
): Promise<SourceStatus['problem']> {
  const { stores, vault, snapshot, now, log } = deps;
  const token = vault.open(source.token, tokenContext(source));
  const first = connect(source, token, source.me ?? '', tally, deps);
  const identity = await first.connection.identify();
  const { login: me, rights, expiresAt } = identity;
  stores.sources.saveRun(source.id, { me, rights, expiresAt });
  const { connection, budget, http } = connect(source, token, me, tally, deps);

  const repos = await connection.repos();
  if (!sourceOf(stores, source.id)) return null;
  const listing = saveListing(source, repos, stores);
  const { hasLost } = listing;
  tally.repos = listing.listed.size;
  const full = new Set(
    snapshot()
      .repos.filter((repo) => repo.sourceId === source.id && repo.follow === 'full')
      .map(({ id }) => id)
  );
  const clockOffset = http.clockOffset();
  const cycle = {
    deps,
    source,
    startedAt,
    clockOffset,
    connection,
    budget,
    ...listing,
    full,
    tally,
  };
  // Those followed in full are only readable again once they have been read.
  for (const repo of readableRepos(cycle)) {
    if (!repo.readable && !full.has(repo.id)) stores.forge.setReadable(repo.id, true);
  }

  await readItems(cycle);
  stores.forge.endFirstReading(source.id, [...listing.listed]);
  await readChecks(cycle);
  const failed = await readBranches(cycle);
  const problem = hasLost ? 'no_access' : null;
  stores.sources.saveRun(source.id, {
    problem,
    resumeAt: null,
    // Include closures that will only be searchable again when access returns.
    ...(!hasLost && !listing.missing && { readUntil: startedAt }),
  });

  let stopped: ForgeError | null = null;
  try {
    await readInFull(cycle, failed);
  } catch (error) {
    if (!(error instanceof ForgeError)) throw error;
    stopped = error;
  }
  const waiting = readableRepos(cycle).some(
    ({ id, readable, readAt }) => full.has(id) && readable && readAt === null
  );
  stores.atomic(() => {
    if (!hasLost && (source.lastSuccessAt !== null || !waiting)) {
      stores.sources.saveRun(source.id, { lastSuccessAt: startedAt });
    }
    currentMarks(stores, snapshot(), now());
    const read = readableRepos(cycle).filter((repo) => repo.readable);
    stores.forge.purge(
      startedAt + clockOffset - KEPT,
      read.map(({ id }) => id)
    );
  });
  if (stopped) throw stopped;
  log.info('collected', { source: source.id, ms: now() - startedAt });
  return problem;
}

/**
 * A list that moves while its pages are read can hide a repository: one that is missing is
 * unreadable first, and erased if the next cycle does not find it either.
 */
function saveListing(source: Source, all: ForgeRepo[], stores: Stores) {
  const repos = ofSource(source, all);
  const listed = new Set(repos.map(({ forgeId }) => repoIdOf(source.baseUrl, forgeId)));
  const kinds = new Map(repos.map(({ owner }) => [fold(owner.login), owner.kind]));
  const lost = new Set(source.owners.map(({ login }) => fold(login)).filter((l) => !kinds.has(l)));
  const previous = stores.forge.repos().filter((repo) => repo.sourceId === source.id);
  const missing = previous.filter((repo) => repo.listed && !listed.has(repo.id));
  // Before aufait knew that a branch can be refused, it took these for empty and lost their items.
  // They start again as if they were new: what was there all along is no news.
  const refused = new Set(
    repos
      .filter(({ branch }) => branch?.head === null)
      .map(({ forgeId }) => repoIdOf(source.baseUrl, forgeId))
  );
  const again = new Set(
    previous
      .filter(({ branch, branchUnavailable }) => !branch && !branchUnavailable)
      .map(({ id }) => id)
      .filter((id) => refused.has(id))
  );
  const known = new Set(previous.map(({ id }) => id)).difference(again);
  stores.atomic(() => {
    const isLost = ({ owner }: StoredRepo) => lost.has(fold(owner.login));
    const kept = missing.filter((repo) => isLost(repo) || !repo.missing);
    stores.forge.saveRepos(source.id, [...repos, ...kept]);
    for (const repo of kept) if (!isLost(repo)) stores.forge.setMissing(repo.id);
    for (const id of again) stores.forge.forgetReading(id);
    // With the list itself: a cycle that ends early must not lose which ones are new.
    stores.forge.beginFirstReading([...listed.difference(known)]);

    // Read again: they can be changed in the settings while the forge answers.
    const owners = sourceOf(stores, source.id)?.owners ?? [];
    const right = owners.map((one) => ({ ...one, kind: kinds.get(fold(one.login)) ?? one.kind }));
    if (right.some(({ kind }, n) => kind !== owners[n]?.kind)) {
      stores.sources.update(source.id, { owners: right });
    }
  });
  return {
    listed,
    hasLost: lost.size > 0,
    missing: missing.some((repo) => !repo.missing && kinds.has(fold(repo.owner.login))),
  };
}
