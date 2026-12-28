import type { Item, Mark, Repo, Snapshot } from '../shared/model.ts';
import { type Reason, reasonsFor, type RuleOptions } from './reasons.ts';

type Snooze = NonNullable<Mark['snooze']>;

/** Over for good. A date that has come is not: it still says when the item came back. */
function isOver(item: Item, snooze: Snooze, reasons: Reason[]): boolean {
  if (item.state !== 'open' || reasons.some((reason) => reason.at > snooze.at)) return true;
  if (snooze.until !== null) return false;
  return Math.max(item.myLastAt ?? 0, item.lastHuman?.at ?? 0) > snooze.at;
}

export function isSnoozed(item: Item, mark: Mark | null, reasons: Reason[], now: number): boolean {
  const snooze = mark?.snooze ?? null;
  if (snooze === null || isOver(item, snooze, reasons)) return false;
  return snooze.until === null || now < snooze.until;
}

/** When a snooze gave the item back, as long as I have not had the occasion to see it. */
export function returnDate(
  item: Item,
  mark: Mark | null,
  reasons: Reason[],
  visitRef: number | null,
  now: number
): number | null {
  const snooze = mark?.snooze ?? null;
  if (snooze === null || snooze.until === null || now < snooze.until) return null;
  if (isOver(item, snooze, reasons)) return null;
  // To act on it is to have seen it. Either record of my last act may be behind the other.
  const myLastAt = Math.max(item.myLastAt ?? 0, item.lastHuman?.byMe ? item.lastHuman.at : 0);
  const seenAt = Math.max(visitRef ?? 0, mark?.seenAt ?? 0, myLastAt);
  return snooze.until > seenAt ? snooze.until : null;
}

/**
 * The marks, without the snoozes that are over for good. To save, or a reason that goes away would
 * put the item back to sleep. A mark that does not change is returned as it is, the same object.
 */
export function endSnoozes(marks: Mark[], snapshot: Snapshot, opt: RuleOptions): Mark[] {
  const snoozed = new Set(marks.filter(({ snooze }) => snooze).map(({ itemId }) => itemId));
  if (snoozed.size === 0) return marks;
  const items = new Map(
    snapshot.items.filter(({ id }) => snoozed.has(id)).map((item) => [item.id, item])
  );
  const repos = new Map(snapshot.repos.map((repo) => [repo.id, repo]));
  return marks.map((mark) => {
    const item = items.get(mark.itemId);
    const repo = item && repos.get(item.repoId);
    if (!repo || !mark.snooze) return mark;
    return isOver(item, mark.snooze, reasonsFor(item, repo, opt))
      ? { ...mark, snooze: null }
      : mark;
  });
}

/**
 * What a snooze has to remember. The time of the click would also silence what happened just before
 * it, but was only collected after.
 */
export function lastEventAt(item: Item, repo: Repo, opt: RuleOptions): number {
  const reasons = reasonsFor(item, repo, opt).map(({ at }) => at);
  // An event can already be known while its reason is inactive, e.g. CI on my draft.
  return Math.max(
    item.createdAt,
    item.lastHuman?.at ?? 0,
    item.myLastAt ?? 0,
    item.assignedAt ?? 0,
    item.mentionedAt ?? 0,
    item.reviewRequest?.at ?? 0,
    item.pr?.changesRequestedAt ?? 0,
    item.pr?.approvedAt ?? 0,
    item.pr?.conflictSince ?? 0,
    item.pr?.ci.at ?? 0,
    ...reasons
  );
}
