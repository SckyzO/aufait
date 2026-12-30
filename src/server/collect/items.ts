/** The issues and the pull requests: what changed since the last cycle, and how it is stored. */
import { mergeActs } from '../../rules/acts.ts';
import type { PullState } from '../../shared/model.ts';
import { repoIdOf, type StoredCheck, type StoredItem, type StoredRepo } from '../db/forge-data.ts';
import type { ForgeItem, ItemRef, Owner, PullCheck } from '../forges/connector.ts';
import { type Cycle, fold, KEPT, orUnreadable, readableRepos, wake } from './context.ts';
import { involvesMe } from './snapshot.ts';

/** Searches lag behind the forge, and its clock is not mine. */
const OVERLAP = 15 * 60_000;

export async function readItems(cycle: Cycle): Promise<void> {
  const { deps, source, connection, startedAt } = cycle;
  const { stores } = deps;
  const readable = new Set(readableRepos(cycle).map(({ id }) => id));
  // Another forge may give the same references.
  const host = repoIdOf(source.baseUrl, '');
  const stored = () => stores.forge.items().filter(({ repoId }) => repoId.startsWith(host));

  // Before any item: it also tells the connector which reviews my teams are asked for.
  const since = Math.max(startedAt - KEPT, (source.readUntil ?? 0) - OVERLAP);
  const search = await connection.mine(since + cycle.clockOffset);
  const { items: involved, teamReviews, directReviews } = search;
  const found: ItemRef[] = [...involved];
  for (const { owner, readAt } of ownersInFull(cycle)) {
    // A complete reading knows all that came before it, however long ago the last success is.
    const from = Math.max(readAt, source.readUntil ?? 0) - OVERLAP;
    found.push(...(await connection.changed(owner, from + cycle.clockOffset)));
  }

  const mine = new Set(involved.map(({ ref }) => ref));
  const known = new Map(stored().map((item) => [item.ref, item]));
  const wanted = found.filter(({ ref, updatedAt }) => {
    const item = known.get(ref);
    if (!item) return true;
    if (!readable.has(item.repoId)) return false;
    // GitHub timestamps are only precise to the second. A mention may share the last edit's date.
    if (mine.has(ref) && !involvesMe(item, source.me)) return true;
    const request = directReviews.has(ref) ? 'me' : teamReviews.has(ref) ? 'team' : undefined;
    return (
      item.updatedAt !== updatedAt || (item.state === 'open' && item.reviewRequest?.by !== request)
    );
  });
  const requested = new Set(wanted.map(({ ref }) => ref));
  await saveItems(cycle, await connection.items([...requested]), mine);
  const mineNow = [...known.values()].filter(
    (item) =>
      !item.mine &&
      mine.has(item.ref) &&
      !requested.has(item.ref) &&
      readable.has(item.repoId) &&
      stores.forge.belongsTo(item.repoId, source.id)
  );
  if (mineNow.length > 0) {
    stores.forge.setMine(
      mineNow.map(({ id }) => id),
      true
    );
  }

  // Closed without a word of mine, or no longer about me: the search does not say which.
  const left = stored().filter(
    (item) => item.mine && item.state === 'open' && !mine.has(item.ref) && readable.has(item.repoId)
  );
  await saveItems(cycle, await connection.items(left.map(({ ref }) => ref)), mine);
}

/** The owners of what has been read in full, and since when all of it is known. */
function ownersInFull(cycle: Cycle): { owner: Owner; readAt: number }[] {
  const owners = new Map<string, { owner: Owner; readAt: number }>();
  for (const { id, owner, readAt } of readableRepos(cycle)) {
    if (!cycle.full.has(id) || readAt === null) continue;
    const before = owners.get(fold(owner.login))?.readAt ?? readAt;
    owners.set(fold(owner.login), { owner, readAt: Math.min(before, readAt) });
  }
  return [...owners.values()];
}

/** `read`: null for what is gone. What the token was refused is not in it, and stays as it is. */
export async function saveItems(
  cycle: Cycle,
  read: Map<string, ForgeItem | null>,
  mine: ReadonlySet<string>
): Promise<void> {
  if (read.size === 0) return;
  const { deps, source, full, hasLost } = cycle;
  const { stores } = deps;
  const confirmed = new Set<string>();
  if (!hasLost && [...read.values()].includes(null)) {
    const missing = new Set(
      stores.forge
        .items()
        .filter((item) => read.get(item.ref) === null)
        .map((item) => item.repoId)
    );
    for (const repo of readableRepos(cycle)) {
      if (!missing.has(repo.id)) continue;
      const access = await orUnreadable(cycle, repo, () => cycle.connection.confirmAccess(repo));
      if (access !== null) confirmed.add(repo.id);
    }
  }
  stores.atomic(() => {
    if (!stores.sources.all().some(({ id }) => id === source.id)) return;
    const repos = new Map(stores.forge.repos().map((repo) => [repo.id, repo]));
    const known = new Map(stores.forge.items().map((item) => [item.id, item]));
    const kept: ForgeItem[] = [];
    for (const item of read.values()) {
      if (item === null) continue;
      const repoId = repoIdOf(source.baseUrl, item.repo.forgeId);
      const repo = repos.get(repoId);
      // The other source reads it too.
      if (repo && repo.sourceId !== source.id) continue;
      if (mine.has(item.ref) || full.has(repoId) || known.has(itemId(repoId, item))) {
        kept.push(item);
      }
    }
    // Leaves the listed ones as they are.
    stores.forge.saveOutside(
      source.id,
      kept.map(({ repo }) => repo)
    );
    const items = toStored(cycle, kept, known, repos);
    stores.forge.saveItems(items.map((item) => ({ ...item, mine: mine.has(item.ref) })));
    wake(deps, items);

    // To a token that has lost an owner, what is private is gone too.
    if (hasLost) return;
    // Conversion replaces the node under the same repository and number.
    const saved = new Set(items.map(({ id }) => id));
    const gone = [...known.values()].filter(
      (item) =>
        read.get(item.ref) === null &&
        !saved.has(item.id) &&
        confirmed.has(item.repoId) &&
        repos.get(item.repoId)?.sourceId === source.id
    );
    if (gone.length > 0) stores.forge.forgetItems(gone.map(({ id }) => id));
  });
}

const itemId = (repoId: string, { number }: ForgeItem): string => `${repoId}#${number}`;

/**
 * To call in the transaction that writes them: an act is known from then on, and not before. A page
 * shown while the forge was answering did not have it.
 */
export function toStored(
  { deps, source, startedAt, clockOffset, full, previous, listed }: Cycle,
  read: ForgeItem[],
  known: ReadonlyMap<string, StoredItem>,
  repos: ReadonlyMap<string, StoredRepo>
): Omit<StoredItem, 'mine'>[] {
  const { stores, now } = deps;
  const at = now();
  const marks = new Map(stores.marks.all().map((mark) => [mark.itemId, mark]));
  return read.map((item) => {
    const { repo, acts, pr, ...rest } = item;
    const repoId = repoIdOf(source.baseUrl, repo.forgeId);
    const id = itemId(repoId, item);
    const before = known.get(id);
    // What was there before I followed the repository is history, and not news.
    const first = full.has(repoId)
      ? (repos.get(repoId)?.readAt ?? null) === null
      : source.readUntil === null || (listed.has(repoId) && !previous.has(repoId));
    const history = !before && first;
    const learnt = mergeActs(before?.acts ?? [], acts, history ? null : at);
    if (history) for (const act of learnt) act.knownAt = Math.min(at, act.knownAt);

    // Closed, then opened again since the last reading: nothing else would tell.
    const mark = marks.get(id);
    const { snooze } = mark ?? {};
    if (mark && snooze && acts.some((act) => act.kind === 'close' && act.at > snooze.at)) {
      stores.marks.restore([{ ...mark, snooze: null }]);
    }
    return {
      ...rest,
      id,
      repoId,
      acts: learnt,
      pr: pr && toPull(before?.pr ?? null, pr, startedAt + clockOffset),
    };
  });
}

function toPull(
  before: StoredItem['pr'],
  { conflict, ci, head, ...reviews }: NonNullable<ForgeItem['pr']>,
  seenAt: number
): NonNullable<StoredItem['pr']> {
  return { ...reviews, ...toCheck(before, { head, ci, conflict }, seenAt) };
}

/**
 * The forge does not date these states: the date is that of the first cycle that saw them, for this
 * commit. Its start, and not the time of the answer: a snooze remembers the latest date it knows,
 * and would silence what was said in between, which only the next cycle finds.
 */
export function toCheck(
  before: (Pick<PullState, 'ci' | 'conflictSince'> & { head: string }) | null,
  { head, ci, conflict }: Omit<PullCheck, 'ref'>,
  seenAt: number
): Omit<StoredCheck, 'id'> {
  const same = before?.head === head ? before : null;
  let conflictSince = same?.conflictSince ?? null; // only this commit can keep a known conflict
  if (conflict !== null) conflictSince = conflict ? (same?.conflictSince ?? seenAt) : null;
  const at = same?.ci.state === ci ? same.ci.at : seenAt;
  return { head, ci: { state: ci, at }, conflictSince };
}
