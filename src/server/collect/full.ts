/** The complete readings of repositories, spread over the day. */
import { DAY } from '../../rules/reasons.ts';
import type { Quota } from '../../shared/sources.ts';
import type { StoredRepo } from '../db/forge-data.ts';
import { ForgeError } from '../forges/connector.ts';
import { type Cycle, KEPT, orUnreadable, readableRepos, wake } from './context.ts';
import { toStored } from './items.ts';

export async function readInFull(cycle: Cycle, failed: ReadonlySet<string>): Promise<void> {
  const { deps, source, connection, budget, full, startedAt } = cycle;
  const { stores, now } = deps;
  const repos = readableRepos(cycle).filter(({ id }) => full.has(id) && !failed.has(id));
  const due = dueReadings(repos, source.everyMinutes, startedAt);
  if (due.length === 0) return;
  const known = Map.groupBy(stores.forge.items(), ({ repoId }) => repoId);
  for (const repo of due) {
    if (stores.forge.isHidden(repo.id)) continue;
    if (isNearlySpent(budget.used())) return;
    const readAt = now();
    const previous = known.get(repo.id) ?? [];
    const items = await orUnreadable(cycle, repo, async () => {
      const since = startedAt + cycle.clockOffset - KEPT;
      const found = await connection.everything(repo, since);
      // A reopening can fall between the two lists, and a moving page can skip a neighbour.
      const numbers = new Set(found.map(({ number }) => number));
      const missing = previous.filter((item) => !numbers.has(item.number));
      if (missing.length === 0) return found;
      const checked = await connection.items(missing.map(({ ref }) => ref));
      if ([...checked.values()].includes(null)) await connection.confirmAccess(repo);
      for (const { ref } of missing) {
        const item = checked.get(ref);
        if (item === undefined) throw new ForgeError('no_access', null, 'item refused');
        if (!item || item.repo.forgeId !== repo.forgeId) continue;
        if (item.state === 'open' || (item.closedAt ?? item.updatedAt) >= since) found.push(item);
      }
      return found;
    });
    if (items === null) continue;
    stores.atomic(() => {
      const current = stores.forge.repos().find(({ id }) => id === repo.id);
      if (current?.sourceId !== source.id) return; // another source has taken it since
      if (current.choice.follow === 'hidden') return;
      const before = new Map(previous.map((item) => [item.id, item]));
      const read = toStored(cycle, items, before, new Map([[repo.id, current]]));
      stores.forge.replaceItems(repo.id, read, readAt);
      for (const { id } of read) cycle.tally.items.add(id);
      wake(deps, read);
    });
  }
}

/**
 * Those never read, then the oldest readings of more than a day. Not all of these at once: after a
 * first collection they would come back together each day. What failed is last, and tried each time.
 */
export function dueReadings(repos: StoredRepo[], everyMinutes: number, now: number): StoredRepo[] {
  const share = Math.ceil((repos.length * everyMinutes * 60_000) / DAY);
  const readable = repos.filter((repo) => repo.readable);
  const old = readable
    .filter(({ readAt }) => readAt !== null && now - readAt >= DAY)
    .sort((a, b) => (a.readAt ?? 0) - (b.readAt ?? 0));
  return [
    ...readable.filter(({ readAt }) => readAt === null),
    ...old.slice(0, share),
    ...repos.filter((repo) => !repo.readable),
  ];
}

/** The last quarter is for the ordinary cycles of the hour. */
const isNearlySpent = ({ graphql, rest }: Quota): boolean =>
  [graphql, rest].some(({ used, limit }) => limit - used < limit / 4);
