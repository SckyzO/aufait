import type { Item, Mark, Repo } from '../shared/model.ts';
import { DAY, isBot, isReviewed, reasonsFor, type Reason, type RuleOptions } from './reasons.ts';

export type Placement = {
  list: 'todo' | 'waiting' | 'new' | null;
  snoozed: boolean;
  reasons: Reason[];
  since: number;
  nudge: boolean;
};

export function isSnoozed(item: Item, mark: Mark | null, reasons: Reason[], now: number): boolean {
  const snooze = mark?.snooze ?? null;
  if (snooze === null || item.state !== 'open') return false;
  if (reasons.some((reason) => reason.at > snooze.at)) return false;
  if (snooze.until !== null) return now < snooze.until;
  if (item.myLastAt !== null && item.myLastAt > snooze.at) return false;
  return item.lastHuman === null || item.lastHuman.at <= snooze.at;
}

/** Only for an item without a reason: what is waiting for me does not wait for someone else. */
function isWaiting(item: Item, repo: Repo): boolean {
  if (item.state !== 'open') return false;
  if (!item.authorIsMe) {
    const { lastHuman, myLastAt } = item;
    if (lastHuman === null) return myLastAt !== null;
    return lastHuman.byMe || (myLastAt !== null && myLastAt > lastHuman.at);
  }
  // On what I opened, the last act may be someone else's: had it asked for an answer, it would be a reason.
  if (item.pr === null) return !repo.canAdmin;
  return !item.draft && (!isReviewed(item.pr) || !repo.canMerge);
}

function isNews(item: Item, repo: Repo, mark: Mark | null, visitRef: number | null): boolean {
  if (visitRef === null || item.lastHuman === null || item.lastHuman.byMe) return false;
  const followed = item.involvesMe || (item.state === 'open' && repo.follow === 'full');
  return followed && item.lastHuman.knownAt > Math.max(visitRef, mark?.seenAt ?? visitRef);
}

/** The one list an item belongs to. `visitRef` is the end of my previous visit, null on the first. */
export function place(
  item: Item,
  repo: Repo,
  mark: Mark | null,
  visitRef: number | null,
  opt: RuleOptions
): Placement {
  const reasons = reasonsFor(item, repo, opt);
  const lastActivity = item.lastHuman?.at ?? item.createdAt;
  const unlisted: Placement = {
    list: null,
    snoozed: false,
    reasons,
    since: reasons[0]?.at ?? lastActivity,
    nudge: false,
  };

  if (isBot(item, opt)) return unlisted;
  if (isSnoozed(item, mark, reasons, opt.now)) {
    return { ...unlisted, snoozed: repo.follow === 'full' || item.involvesMe };
  }
  if (reasons.length > 0) return { ...unlisted, list: 'todo' };
  if (isWaiting(item, repo)) {
    const since = Math.max(lastActivity, item.myLastAt ?? 0, mark?.seenAt ?? 0);
    const nudge = opt.now - since >= opt.nudgeDays * DAY;
    return { ...unlisted, list: 'waiting', since, nudge };
  }
  return isNews(item, repo, mark, visitRef) ? { ...unlisted, list: 'new' } : unlisted;
}
