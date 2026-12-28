import type { Item, Repo } from '../shared/model.ts';
import { reasonsFor, type RuleOptions } from './reasons.ts';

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
