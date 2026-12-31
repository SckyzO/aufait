import type { Item, PullState, ReasonCode, Repo } from '../shared/model.ts';
import type { Settings } from '../shared/settings.ts';

export type Reason = { code: ReasonCode; at: number };
export type RuleOptions = Settings['rules'] & { now: number };

export const DAY = 86_400_000;
export const WEEK = 7 * DAY;

/** Rolling weeks, so that no time zone matters. The clock of a forge may be ahead of mine. */
export const weeksAgo = (at: number, now: number): number =>
  Math.max(0, Math.floor((now - at) / WEEK));

export function isBot(item: Item, opt: RuleOptions): boolean {
  const author = item.author.toLowerCase();
  return item.authorIsBot || opt.botNames.some((name) => name.toLowerCase() === author);
}

/** Approved, or free of any review to wait for. Only a newer approval lifts a request for changes. */
export function isReviewed(pr: PullState): boolean {
  if (pr.changesRequestedAt !== null) {
    return pr.approvedAt !== null && pr.approvedAt > pr.changesRequestedAt;
  }
  return pr.approvedAt !== null || (!pr.reviewRequired && !pr.reviewPending);
}

/** Date of the event that creates the reason, or null when the reason does not apply. */
type Rule = (item: Item, repo: Repo, opt: RuleOptions) => number | null;

const reviewRequested: Rule = ({ authorIsMe, draft, reviewRequest }, _repo, opt) => {
  // On my own pull request, a request to my team is for the others.
  if (authorIsMe || draft || reviewRequest === null) return null;
  return reviewRequest.by === 'me' || opt.teamReviews ? reviewRequest.at : null;
};

const mentioned: Rule = ({ mentionedAt, myLastAt }) =>
  mentionedAt !== null && (myLastAt === null || mentionedAt > myLastAt) ? mentionedAt : null;

const replied: Rule = ({ authorIsMe, myLastAt, lastHuman }, repo) => {
  // A review that contains text has to come in as a 'message': a bare 'review' asks for no answer.
  if (lastHuman === null || lastHuman.byMe || lastHuman.kind !== 'message') return null;
  if (myLastAt !== null && myLastAt > lastHuman.at) return null;
  return authorIsMe || (myLastAt !== null && repo.canAdmin) ? lastHuman.at : null;
};

const noReply: Rule = ({ authorIsMe, myLastAt, createdAt }, repo, opt) => {
  if (authorIsMe || myLastAt !== null) return null;
  if (repo.follow !== 'full' || !repo.canAdmin) return null;
  return opt.now - createdAt >= opt.replyDays * DAY ? createdAt : null;
};

const changesRequested: Rule = ({ authorIsMe, myLastAt, pr }) => {
  if (!authorIsMe || pr === null || pr.changesRequestedAt === null || isReviewed(pr)) return null;
  return myLastAt === null || myLastAt <= pr.changesRequestedAt ? pr.changesRequestedAt : null;
};

const ciFailed: Rule = ({ authorIsMe, createdAt, pr }) => {
  if (!authorIsMe || pr?.ci.state !== 'failure') return null;
  // A failure without a date still has to show, but must not pass for a recent event.
  return pr.ci.at ?? createdAt;
};

const conflict: Rule = ({ authorIsMe, pr }) => (authorIsMe && pr ? pr.conflictSince : null);

const ready: Rule = ({ authorIsMe, createdAt, pr }, repo) => {
  if (!authorIsMe || pr === null || !repo.canMerge) return null;
  const ciPassed = pr.ci.state === 'success' || pr.ci.state === 'none';
  if (!ciPassed || pr.conflictSince !== null || !isReviewed(pr)) return null;
  return Math.max(createdAt, pr.ci.at ?? createdAt, pr.approvedAt ?? createdAt);
};

// The first reason is the one on screen: this order is part of the rules.
const RULES: [ReasonCode, Rule][] = [
  ['review_requested', reviewRequested],
  ['assigned', (item) => item.assignedAt],
  ['mentioned', mentioned],
  ['replied', replied],
  ['no_reply', noReply],
  ['changes_requested', changesRequested],
  ['ci_failed', ciFailed],
  ['conflict', conflict],
  ['ready', ready],
];

/** Why the item is waiting for me, main reason first. */
export function reasonsFor(item: Item, repo: Repo, opt: RuleOptions): Reason[] {
  const myDraft = item.authorIsMe && item.draft;
  if (item.state !== 'open' || myDraft || isBot(item, opt)) return [];
  // My last act can be known through either record while collection catches up.
  const { lastHuman, myLastAt } = item;
  if (lastHuman?.byMe && (myLastAt === null || lastHuman.at > myLastAt)) {
    item = { ...item, myLastAt: lastHuman.at };
  }
  return RULES.flatMap(([code, rule]) => {
    const at = rule(item, repo, opt);
    return at === null ? [] : [{ code, at }];
  });
}
