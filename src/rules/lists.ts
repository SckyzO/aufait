import type { Item, Mark, Repo } from '../shared/model.ts';
import { DAY, isBot, isReviewed, reasonsFor, type Reason, type RuleOptions } from './reasons.ts';
import { isSnoozed, returnDate } from './snooze.ts';

export type Placement = {
  list: 'todo' | 'waiting' | 'new' | null;
  snoozed: boolean;
  reasons: Reason[];
  since: number;
  nudge: boolean;
  returnedAt: number | null; // in the news only because a snooze ended then
};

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
    returnedAt: null,
  };
  const mayShow = repo.follow === 'full' || item.involvesMe;

  if (isBot(item, opt)) return unlisted;
  if (isSnoozed(item, mark, reasons, opt.now)) {
    return { ...unlisted, snoozed: mayShow };
  }
  if (reasons.length > 0) return { ...unlisted, list: 'todo' };
  if (isWaiting(item, repo)) {
    const since = Math.max(lastActivity, item.myLastAt ?? 0, mark?.seenAt ?? 0);
    const nudge = opt.now - since >= opt.nudgeDays * DAY;
    return { ...unlisted, list: 'waiting', since, nudge };
  }
  const returnedAt = mayShow ? returnDate(item, mark, reasons, visitRef, opt.now) : null;
  const newsAt = isNews(item, repo, mark, visitRef) ? (item.lastHuman?.knownAt ?? null) : null;
  // What I learnt after the return says more than the return itself.
  if (returnedAt !== null && (newsAt === null || newsAt <= returnedAt)) {
    return { ...unlisted, list: 'new', since: returnedAt, returnedAt };
  }
  return newsAt === null ? unlisted : { ...unlisted, list: 'new' };
}
