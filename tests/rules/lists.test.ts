import { expect, test } from 'vitest';
import { place, type Placement } from '../../src/rules/lists.ts';
import type { Mark, Repo } from '../../src/shared/model.ts';
import { D, type ItemFields, mine, mk, NOW, OPT, other, pull } from './build.ts';

const seen = (seenAt: number) => ({ snooze: null, seenAt, hiddenAt: null });
const snooze = (at: number, until: number | null) => ({
  snooze: { at, until },
  seenAt: null,
  hiddenAt: null,
});
const lastWord = (days: number): ItemFields => ({
  myLastAt: NOW - days * D,
  lastHuman: { at: NOW - days * D, byMe: true, kind: 'message' },
});
const myPull = (days: number, p: Parameters<typeof pull>[0] = {}): ItemFields => ({
  ...mine,
  ...lastWord(days),
  type: 'pr',
  pr: pull(p),
});
const inReview = (days: number) => myPull(days, { reviewPending: true });
const merged: ItemFields = {
  ...other(1, 'close'),
  type: 'pr',
  pr: pull(),
  state: 'merged',
  closedAt: NOW - D,
};
// Written at 10:00, collected at 10:05: at 10:02, I could not have seen it.
const MINUTE = 60_000;
const late: ItemFields['lastHuman'] = {
  at: NOW - 10 * MINUTE,
  knownAt: NOW - 5 * MINUTE,
  byMe: false,
  kind: 'message',
};

type Case = {
  item?: ItemFields;
  repo?: Partial<Repo>;
  mark?: Omit<Mark, 'itemId'>;
  visitRef?: number | null;
};

// One case per line: this is a table to compare with the design.
// prettier-ignore
test.each<[string, Case, Partial<Placement>]>([
  // Waiting
  ['my pull request waits for a review', { item: inReview(5) }, { list: 'waiting', nudge: false, since: NOW - 5 * D }],
  ['nudge after 14 days', { item: inReview(14) }, { list: 'waiting', nudge: true }],
  ['no nudge one millisecond before', { item: inReview(20), mark: seen(NOW - 14 * D + 1) }, { list: 'waiting', nudge: false }],
  ['seen restarts the nudge delay', { item: inReview(14), mark: seen(NOW - D) }, { list: 'waiting', nudge: false, since: NOW - D }],
  ['seen before my last word changes nothing', { item: inReview(14), mark: seen(NOW - 20 * D) }, { list: 'waiting', nudge: true, since: NOW - 14 * D }],
  ['I answered someone', { item: lastWord(1) }, { list: 'waiting' }],
  ['my own issue in my repository is stock', { item: mine }, { list: null }],
  ['my issue elsewhere waits', { item: mine, repo: { canAdmin: false } }, { list: 'waiting' }],
  ['green, but I cannot merge', { item: myPull(5), repo: { canMerge: false } }, { list: 'waiting' }],
  ['changes requested, then I pushed', { item: myPull(1, { changesRequestedAt: NOW - 2 * D }) }, { list: 'waiting' }],
  ['my pull request only waits for its CI', { item: myPull(1, { ci: { state: 'pending', at: null } }) }, { list: null }],
  ['my draft waits for nobody', { item: { ...inReview(14), draft: true } }, { list: null, nudge: false }],
  ['approved by someone, I cannot merge', { item: { ...myPull(20, { reviewRequired: true, approvedAt: NOW - D }), ...other(1, 'review') }, repo: { canMerge: false }, visitRef: NOW - 2 * D }, { list: 'waiting', nudge: false, since: NOW - D }],
  ['approved by someone 14 days ago, still not merged', { item: { ...myPull(20, { approvedAt: NOW - 14 * D }), ...other(14, 'review') }, repo: { canMerge: false } }, { list: 'waiting', nudge: true }],
  ['a commit of someone else while I wait for a review', { item: { ...inReview(20), ...other(1, 'commit') } }, { list: 'waiting', nudge: false, since: NOW - D }],
  ['seen after the approval', { item: { ...myPull(20, { approvedAt: NOW - 15 * D }), ...other(15, 'review') }, repo: { canMerge: false }, mark: seen(NOW - D) }, { list: 'waiting', nudge: false, since: NOW - D }],
  ['my last activity is newer than the last known human one', { item: { ...inReview(20), myLastAt: NOW - D } }, { list: 'waiting', nudge: false, since: NOW - D }],
  ['a commit of someone else on my issue elsewhere', { item: { ...mine, ...other(1, 'commit') }, repo: { canAdmin: false } }, { list: 'waiting', since: NOW - D }],
  ['waits for a review, no human activity known', { item: { ...inReview(5), lastHuman: null } }, { list: 'waiting' }],
  ['closed after my last word', { item: { ...lastWord(1), state: 'closed', closedAt: NOW, involvesMe: true } }, { list: null }],
  ['my last activity is only known as the last human one', { item: { ...lastWord(5), myLastAt: null }, repo: { canAdmin: false } }, { list: 'waiting', since: NOW - 5 * D }],

  // News
  ['new issue since the last visit', { visitRef: NOW - 2 * D }, { list: 'new', since: NOW - D }],
  ['already there at the last visit', { visitRef: NOW - D / 2 }, { list: null }],
  ['activity at the very end of the last visit', { visitRef: NOW - D }, { list: null }],
  ['first visit has no news', { visitRef: null }, { list: null }],
  ['my own activity is not news', { item: mine, visitRef: NOW - 9 * D }, { list: null }],
  ['seen removes news', { visitRef: NOW - 2 * D, mark: seen(NOW) }, { list: null }],
  ['seen at the very time of the activity', { visitRef: NOW - 2 * D, mark: seen(NOW - D) }, { list: null }],
  ['activity after I marked it seen', { visitRef: NOW - 3 * D, mark: seen(NOW - 2 * D) }, { list: 'new' }],
  ['known after the last visit, though older', { item: { lastHuman: late }, visitRef: NOW - 8 * MINUTE }, { list: 'new', since: NOW - 10 * MINUTE }],
  ['known after I marked it seen, though older', { item: { lastHuman: late }, visitRef: NOW - D, mark: seen(NOW - 8 * MINUTE) }, { list: 'new' }],
  ['merged by someone, mine', { item: { ...merged, involvesMe: true }, visitRef: NOW - 2 * D }, { list: 'new' }],
  ['merged by someone, then a word', { item: { ...merged, ...other(0), involvesMe: true }, visitRef: NOW - 2 * D }, { list: 'new', since: NOW }],
  ['closed, not my business', { item: merged, visitRef: NOW - 2 * D }, { list: null }],
  ['open, not my business, only my items are followed', { repo: { follow: 'mine' }, visitRef: NOW - 2 * D }, { list: null }],
  ['involves me, only my items are followed', { item: { involvesMe: true }, repo: { follow: 'mine' }, visitRef: NOW - 2 * D }, { list: 'new' }],
  ['involves me, repository not followed', { item: { involvesMe: true }, repo: { follow: 'elsewhere' }, visitRef: NOW - 2 * D }, { list: 'new' }],
  ['a word on my draft', { item: { ...inReview(5), ...other(1), draft: true }, visitRef: NOW - 2 * D }, { list: 'new' }],
  ['no human activity known', { item: { lastHuman: null }, visitRef: NOW - 2 * D }, { list: null }],

  // To do
  ['todo wins over news', { item: { ...mine, ...other(1) }, visitRef: NOW - 2 * D }, { list: 'todo', since: NOW - D }],
  ['todo wins over waiting', { item: { ...lastWord(5), assignedAt: NOW - 9 * D } }, { list: 'todo', since: NOW - 9 * D, nudge: false }],
  ['seen does not answer a request', { item: { assignedAt: NOW - D }, mark: seen(NOW) }, { list: 'todo', since: NOW - D }],
  ['the first reason gives the date', { item: { assignedAt: NOW - D, mentionedAt: NOW - 2 * D } }, { list: 'todo', since: NOW - D }],

  // Snoozed
  ['snoozed until tomorrow', { item: { assignedAt: NOW - D }, mark: snooze(NOW, NOW + D) }, { list: null, snoozed: true, reasons: [{ code: 'assigned', at: NOW - D }] }],
  ['the date has come', { item: { assignedAt: NOW - D }, mark: snooze(NOW, NOW) }, { list: 'todo', snoozed: false }],
  ['one millisecond before the date', { item: { assignedAt: NOW - D }, mark: snooze(NOW - D, NOW + 1) }, { list: null, snoozed: true }],
  ['a second mention wakes it', { item: { mentionedAt: NOW }, mark: snooze(NOW - D, NOW + D) }, { list: 'todo', snoozed: false }],
  ['a newer reason behind an older one wakes it', { item: { assignedAt: NOW - 9 * D, mentionedAt: NOW }, mark: snooze(NOW - D, NOW + D) }, { list: 'todo', snoozed: false }],
  ['a reason as old as the snooze does not wake it', { item: { assignedAt: NOW - D }, mark: snooze(NOW - D, null) }, { list: null, snoozed: true }],
  ['a comment that asks nothing does not wake a dated snooze', { item: other(0), repo: { canAdmin: false }, mark: snooze(NOW - D, NOW + D), visitRef: NOW - 2 * D }, { list: null, snoozed: true }],
  ['a merge ends a dated snooze', { item: { ...merged, involvesMe: true }, mark: snooze(NOW - 2 * D, NOW + D), visitRef: NOW - 2 * D }, { list: 'new', snoozed: false }],
  ['closed before the snooze', { item: { ...merged, involvesMe: true }, mark: snooze(NOW, null) }, { list: null, snoozed: false }],
  ['snoozed while waiting, no nudge', { item: inReview(14), mark: snooze(NOW - D, NOW + D) }, { list: null, snoozed: true, nudge: false }],
  ['nothing to do wakes on the next human activity', { item: other(0), mark: snooze(NOW - D, null) }, { snoozed: false }],
  ['nothing to do wakes on my own activity', { item: lastWord(0), mark: snooze(NOW - D, null) }, { list: 'waiting', snoozed: false }],
  ['nothing to do sleeps through an activity as old as the snooze', { item: other(1), mark: snooze(NOW - D, null) }, { list: null, snoozed: true }],
  ['nothing to do wakes on a red CI', { item: myPull(5, { ci: { state: 'failure', at: NOW } }), mark: snooze(NOW - D, null) }, { list: 'todo', snoozed: false }],
  ['nothing to do, no human activity known', { item: { lastHuman: null }, mark: snooze(NOW - D, null) }, { list: null, snoozed: true }],

  // Back at its date, in no other list: in the news, dated from the return
  ['the date has come, nothing else to say', { mark: snooze(NOW - D, NOW), visitRef: NOW - D / 2 }, { list: 'new', snoozed: false, since: NOW, returnedAt: NOW }],
  ['one millisecond before the return', { mark: snooze(NOW - D, NOW + 1), visitRef: NOW - D / 2 }, { list: null, snoozed: true, returnedAt: null }],
  ['back on the first visit', { mark: snooze(NOW - D, NOW - D / 2) }, { list: 'new', since: NOW - D / 2, returnedAt: NOW - D / 2 }],
  ['back at the very end of the last visit', { mark: snooze(NOW - D, NOW - MINUTE), visitRef: NOW - MINUTE }, { list: null, snoozed: false, returnedAt: null }],
  ['back just after the last visit', { mark: snooze(NOW - D, NOW - MINUTE), visitRef: NOW - MINUTE - 1 }, { list: 'new', returnedAt: NOW - MINUTE }],
  ['seen before the return', { mark: { ...snooze(NOW - D, NOW - MINUTE), seenAt: NOW - MINUTE - 1 } }, { list: 'new', returnedAt: NOW - MINUTE }],
  ['seen at the very time of the return', { mark: { ...snooze(NOW - D, NOW - MINUTE), seenAt: NOW - MINUTE } }, { list: null, returnedAt: null }],
  ['back to do', { item: { assignedAt: NOW - D }, mark: snooze(NOW - D, NOW - MINUTE) }, { list: 'todo', since: NOW - D, returnedAt: null }],
  ['back to waiting', { item: inReview(14), mark: snooze(NOW - 9 * D, NOW - MINUTE) }, { list: 'waiting', nudge: true, since: NOW - 14 * D, returnedAt: null }],
  ['my own issue comes back too', { item: mine, mark: snooze(NOW - 5 * D, NOW - MINUTE) }, { list: 'new', returnedAt: NOW - MINUTE }],
  ['no human activity known, back', { item: { lastHuman: null }, mark: snooze(NOW - D, NOW - MINUTE) }, { list: 'new', returnedAt: NOW - MINUTE }],
  ['a word while it was snoozed: the return is the latest', { item: { ...mine, ...other(1, 'commit') }, mark: snooze(NOW - 5 * D, NOW - MINUTE), visitRef: NOW - 2 * D }, { list: 'new', since: NOW - MINUTE, returnedAt: NOW - MINUTE }],
  ['news after the return', { item: { ...mine, ...other(0, 'commit') }, mark: snooze(NOW - 5 * D, NOW - MINUTE), visitRef: NOW - 2 * D }, { list: 'new', since: NOW, returnedAt: null }],
  ['news learnt after the return, though older', { item: { ...mine, lastHuman: { ...late, kind: 'commit' } }, mark: snooze(NOW - 5 * D, NOW - 8 * MINUTE), visitRef: NOW - D }, { list: 'new', since: NOW - 10 * MINUTE, returnedAt: null }],
  ['my own act after the return: I have seen it', { item: { ...mine, ...lastWord(0) }, mark: snooze(NOW - 5 * D, NOW - MINUTE) }, { list: null, returnedAt: null }],
  ['my own act after the return, only myLastAt knows', { item: { ...mine, myLastAt: NOW }, mark: snooze(NOW - 5 * D, NOW - MINUTE) }, { list: null, returnedAt: null }],
  ['my own act after the return, only lastHuman knows', { item: { ...mine, ...lastWord(0), myLastAt: null }, mark: snooze(NOW - 5 * D, NOW - MINUTE) }, { list: null, returnedAt: null }],
  ['my own act before the return', { item: { ...mine, ...lastWord(1) }, mark: snooze(NOW - 5 * D, NOW - MINUTE) }, { list: 'new', returnedAt: NOW - MINUTE }],
  ['closed while it was snoozed', { item: { ...merged, involvesMe: true }, mark: snooze(NOW - 2 * D, NOW - MINUTE) }, { list: null, returnedAt: null }],
  ['nothing to do has no date to come back at', { item: other(0, 'commit'), mark: snooze(NOW - D, null) }, { list: null, snoozed: false, returnedAt: null }],
  ['back, only my items are followed', { repo: { follow: 'mine' }, mark: snooze(NOW - D, NOW - MINUTE) }, { list: null, returnedAt: null }],
  ['back from elsewhere, not my business', { repo: { follow: 'elsewhere' }, mark: snooze(NOW - D, NOW - MINUTE) }, { list: null, returnedAt: null }],
  ['back from elsewhere, involves me', { item: { involvesMe: true }, repo: { follow: 'elsewhere' }, mark: snooze(NOW - D, NOW - MINUTE) }, { list: 'new', returnedAt: NOW - MINUTE }],
  ['a bot does not come back', { item: { authorIsBot: true }, mark: snooze(NOW - D, NOW - MINUTE) }, { list: null, returnedAt: null }],

  // Bots
  ['a bot is in no list', { item: { authorIsBot: true, assignedAt: NOW } }, { list: null, snoozed: false }],
  ['a bot is not news', { item: { authorIsBot: true }, visitRef: NOW - 2 * D }, { list: null }],
  ['I answered a bot', { item: { ...lastWord(20), authorIsBot: true } }, { list: null, nudge: false }],
  ['a snoozed bot is not in the snoozed list', { item: { authorIsBot: true }, mark: snooze(NOW, NOW + D) }, { list: null, snoozed: false }],
  // The two records of my activity may not have caught up with each other yet.
  ['I answered an old issue, only lastHuman knows', { item: { createdAt: NOW - 20 * D, ...lastWord(14), myLastAt: null } }, { list: 'waiting', nudge: true, since: NOW - 14 * D }],
  ['my answer covers a mention even if myLastAt lags', { item: { createdAt: NOW - 5 * D, ...lastWord(1), myLastAt: NOW - 3 * D, mentionedAt: NOW - D } }, { list: 'waiting' }],
  ['my push after requested changes is only in lastHuman', { item: { ...inReview(1), createdAt: NOW - 5 * D, myLastAt: null, lastHuman: { at: NOW - D, byMe: true, kind: 'commit' }, pr: pull({ changesRequestedAt: NOW - D - 1 }) } }, { list: 'waiting' }],
  ['my answer is newer than the cached message', { item: { createdAt: NOW - 5 * D, ...other(2), myLastAt: NOW - 2 * D + 1 } }, { list: 'waiting', since: NOW - 2 * D + 1 }],
  ['my answer is only in myLastAt', { item: { createdAt: NOW - 20 * D, lastHuman: null, myLastAt: NOW - 14 * D } }, { list: 'waiting', nudge: true, since: NOW - 14 * D }],
  ['my answer known only by date ends nothing to do', { item: { createdAt: NOW - 3 * D, lastHuman: null, myLastAt: NOW - D + 1 }, mark: snooze(NOW - D, null) }, { list: 'waiting', snoozed: false }],
  ['a message at the same millisecond as my act is last if the forge says so', { item: { ...other(1), myLastAt: NOW - D } }, { list: 'todo', reasons: [{ code: 'replied', at: NOW - D }] }],
  ['my activity at the snooze boundary does not wake it', { item: { lastHuman: null, myLastAt: NOW - D }, mark: snooze(NOW - D, null) }, { snoozed: true }],
  ['my activity alone does not end a dated snooze', { item: { lastHuman: null, myLastAt: NOW }, mark: snooze(NOW - D, NOW + D) }, { snoozed: true }],
])('%s', (_, { item, repo, mark, visitRef = null }, expected) => {
  const [i, r] = mk(item, repo);
  const placement = place(i, r, mark ? { itemId: i.id, ...mark } : null, visitRef, OPT);
  expect(placement).toMatchObject(expected);
});
