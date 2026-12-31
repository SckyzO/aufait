/** The issues and the pull requests: what changed since the last cycle, and how it is stored. */
import { mergeActs } from '../../rules/acts.ts';
import { followOf } from '../../rules/follow.ts';
import type { PullState } from '../../shared/model.ts';
import { repoIdOf, type StoredCheck, type StoredItem, type StoredRepo } from '../db/forge-data.ts';
import type { ForgeItem, ItemRef, Owner, PullCheck } from '../forges/connector.ts';
import { canSave, type Cycle, fold, KEPT, orUnreadable, readableRepos, wake } from './context.ts';
import { involvesMe } from './snapshot.ts';

/** Searches lag behind the forge, and its clock is not mine. */
const OVERLAP = 15 * 60_000;
/** What a forge gives in one answer: fewer would cost more calls, more would show later. */
const AT_ONCE = 25;

export async function readItems(cycle: Cycle): Promise<void> {
  const { deps, source, connection, startedAt } = cycle;
  const { stores } = deps;
  const repos = readableRepos(cycle);
  const readable = new Set(repos.map(({ id }) => id));
  // Another forge may give the same references.
  const host = repoIdOf(source.baseUrl, '');
  const stored = () => stores.forge.items().filter(({ repoId }) => repoId.startsWith(host));

  // Before any item: it also tells the connector which reviews my teams are asked for.
  // For a newly accessible repository followed for my items, only this search reads its history.
  const settings = stores.settings.get().repos;
  const needsHistory = repos.some((repo) => {
    if (!repo.firstReading || cycle.full.has(repo.id)) return false;
    const owner = source.owners.find(({ login }) => fold(login) === fold(repo.owner.login));
    return followOf(repo, owner ?? null, repo.choice, settings, source.addedAt, true) === 'mine';
  });
  const since = Math.max(startedAt - KEPT, needsHistory ? 0 : (source.readUntil ?? 0) - OVERLAP);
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
  // What is open first, as `mine` gives it.
  await readAndSave(cycle, [...requested], mine);
  const mineNow = [...known.values()].filter(
    (item) =>
      !item.mine &&
      mine.has(item.ref) &&
      !requested.has(item.ref) &&
      readable.has(item.repoId) &&
      canSave(cycle, item.repoId)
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
  await readAndSave(
    cycle,
    left.map(({ ref }) => ref),
    mine
  );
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

/**
 * Stores each answer as it comes: a first collection is long, and its figures are worth showing
 * before its end. What the token was refused is in none of them, and stays as it is.
 */
export async function readAndSave(
  cycle: Cycle,
  refs: string[],
  mine: ReadonlySet<string>
): Promise<void> {
  const gone = new Set<string>();
  for (let from = 0; from < refs.length; from += AT_ONCE) {
    const read = await cycle.connection.items(refs.slice(from, from + AT_ONCE));
    for (const [ref, item] of read) if (item === null) gone.add(ref);
    saveItems(
      cycle,
      [...read.values()].filter((item) => item !== null),
      mine
    );
  }
  // Last: a conversion gives the same number another reference, which another answer may hold.
  // Erased before it is saved again, the item would lose its marks.
  await forgetGone(cycle, gone);
}

function saveItems(cycle: Cycle, read: ForgeItem[], mine: ReadonlySet<string>): void {
  if (read.length === 0) return;
  const { deps, source, full } = cycle;
  const { stores } = deps;
  stores.atomic(() => {
    if (!stores.sources.all().some(({ id }) => id === source.id)) return;
    const repos = new Map(stores.forge.repos().map((repo) => [repo.id, repo]));
    const known = new Map(stores.forge.items().map((item) => [item.id, item]));
    const kept = read.filter((item) => {
      const repoId = repoIdOf(source.baseUrl, item.repo.forgeId);
      const repo = repos.get(repoId);
      // The other source reads it too.
      if (repo && repo.sourceId !== source.id) return false;
      // A search can bring the first item of a repository I hid before adding the source.
      if (stores.forge.isHidden(repoId)) return false;
      return mine.has(item.ref) || full.has(repoId) || known.has(itemId(repoId, item));
    });
    // Leaves the listed ones as they are.
    stores.forge.saveOutside(
      source.id,
      kept.map(({ repo }) => repo)
    );
    const items = toStored(cycle, kept, known, repos);
    stores.forge.saveItems(items.map((item) => ({ ...item, mine: mine.has(item.ref) })));
    for (const { id } of items) cycle.tally.items.add(id);
    wake(deps, items);
  });
}

/** What the forge no longer has, once it has said that the token still reads the repository. */
async function forgetGone(cycle: Cycle, refs: ReadonlySet<string>): Promise<void> {
  const { hasLost } = cycle;
  const { stores } = cycle.deps;
  // To a token that has lost an owner, what is private is gone too.
  if (hasLost || refs.size === 0) return;
  const gone = () => stores.forge.items().filter(({ ref }) => refs.has(ref));
  const missing = new Set(gone().map(({ repoId }) => repoId));
  const confirmed = new Set<string>();
  for (const repo of readableRepos(cycle)) {
    if (!missing.has(repo.id)) continue;
    const access = await orUnreadable(cycle, repo, () => cycle.connection.confirmAccess(repo));
    if (access !== null) confirmed.add(repo.id);
  }
  stores.atomic(() => {
    const ids = gone()
      .filter(({ repoId }) => confirmed.has(repoId) && canSave(cycle, repoId))
      .map(({ id }) => id);
    if (ids.length > 0) stores.forge.forgetItems(ids);
  });
}

const itemId = (repoId: string, { number }: ForgeItem): string => `${repoId}#${number}`;

/**
 * To call in the transaction that writes them: an act is known from then on, and not before. A page
 * shown while the forge was answering did not have it.
 */
export function toStored(
  { deps, source, startedAt, clockOffset, full }: Cycle,
  read: ForgeItem[],
  known: ReadonlyMap<string, StoredItem>,
  repos: ReadonlyMap<string, StoredRepo>
): Omit<StoredItem, 'mine'>[] {
  const { stores, now } = deps;
  const at = now();
  // Erasing clears seen marks but keeps the visit: in the first reading of a source, even a recent
  // act is history for that visit. Later, a repository can stay unread for long, and what happens
  // there meanwhile is news. The date of the act itself stays, for the charts and the rules.
  const { reference, lastRequestAt } = stores.visit.get();
  const visit = source.readUntil === null ? (reference ?? lastRequestAt) : null;
  const historyUntil = Math.min(at, visit ?? at);
  const marks = new Map(stores.marks.all().map((mark) => [mark.itemId, mark]));
  return read.map((item) => {
    const { repo, acts, pr, ...rest } = item;
    const repoId = repoIdOf(source.baseUrl, repo.forgeId);
    const id = itemId(repoId, item);
    const before = known.get(id);
    // What was there before I followed the repository is history, and not news.
    const first = full.has(repoId)
      ? (repos.get(repoId)?.readAt ?? null) === null
      : source.readUntil === null || repos.get(repoId)?.firstReading === true;
    const history = !before && first;
    const learnt = mergeActs(before?.acts ?? [], acts, history ? null : at);
    if (history) for (const act of learnt) act.knownAt = Math.min(historyUntil, act.knownAt);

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
