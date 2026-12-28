import type { Item, Repo } from '../shared/model.ts';
import { reasonsFor, type RuleOptions } from './reasons.ts';

/**
 * What a snooze has to remember. The time of the click would also silence what happened just before
 * it, but was only collected after.
 */
export function lastEventAt(item: Item, repo: Repo, opt: RuleOptions): number {
  const reasons = reasonsFor(item, repo, opt).map(({ at }) => at);
  const acts = [item.lastHuman?.at ?? 0, item.myLastAt ?? 0];
  return Math.max(item.createdAt, ...acts, ...reasons);
}
