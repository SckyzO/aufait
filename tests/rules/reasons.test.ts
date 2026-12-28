import { expect, test } from 'vitest';
import { isBot, reasonsFor } from '../../src/rules/reasons.ts';
import type { ReasonCode, Repo } from '../../src/shared/model.ts';
import { D, type ItemFields, mine, mk, NOW, OPT, other, pull } from './build.ts';

// One case per line: these are tables to compare with the design.
// prettier-ignore
test.each<[string, ItemFields, Partial<Repo>, ReasonCode[]]>([
  ['fresh issue from a stranger', {}, {}, []],
  ['no reply after 3 days', { createdAt: NOW - 3 * D }, {}, ['no_reply']],
  ['no reply, not my repository', { createdAt: NOW - 9 * D }, { canAdmin: false }, []],
  ['no reply, only my items are followed', { createdAt: NOW - 9 * D }, { follow: 'mine' }, []],
  ['review asked to me', { type: 'pr', pr: pull(), reviewRequest: { by: 'me', at: NOW - D } }, {}, ['review_requested']],
  ['review asked on a draft', { type: 'pr', pr: pull(), draft: true, reviewRequest: { by: 'me', at: NOW - D } }, {}, []],
  ['review asked to a team, setting off', { type: 'pr', pr: pull(), reviewRequest: { by: 'team', at: NOW - D } }, {}, []],
  ['assigned', { assignedAt: NOW - D }, {}, ['assigned']],
  ['mentioned after my last word', { ...other(1), mentionedAt: NOW - D, myLastAt: NOW - 2 * D }, { canAdmin: false }, ['mentioned']],
  ['mentioned before my last word', { mentionedAt: NOW - 3 * D, myLastAt: NOW - 2 * D, lastHuman: { at: NOW - 2 * D, byMe: true, kind: 'message' } }, {}, []],
  ['answer on my issue', { ...mine, ...other(1) }, { canAdmin: false }, ['replied']],
  ['answer where I took part, my repository', { myLastAt: NOW - 4 * D, ...other(1) }, {}, ['replied']],
  ['answer where I took part, not mine', { myLastAt: NOW - 4 * D, ...other(1) }, { canAdmin: false }, []],
  ['a commit is not an answer', { ...mine, ...other(1, 'commit') }, {}, []],
  ['changes requested', { ...mine, type: 'pr', pr: pull({ changesRequestedAt: NOW - D, reviewPending: true }) }, {}, ['changes_requested']],
  ['changes requested, then I pushed', { ...mine, type: 'pr', myLastAt: NOW, pr: pull({ changesRequestedAt: NOW - D, reviewPending: true }) }, {}, []],
  ['my pull request, red CI', { ...mine, type: 'pr', pr: pull({ ci: { state: 'failure', at: NOW - D } }) }, {}, ['ci_failed']],
  ['my pull request, conflict', { ...mine, type: 'pr', pr: pull({ conflictSince: NOW - D }) }, {}, ['conflict']],
  ['solo maintainer, green', { ...mine, type: 'pr', pr: pull() }, {}, ['ready']],
  ['green, no CI at all', { ...mine, type: 'pr', pr: pull({ ci: { state: 'none', at: null } }) }, {}, ['ready']],
  ['CI unknown is not green', { ...mine, type: 'pr', pr: pull({ ci: { state: 'unknown', at: null } }) }, {}, []],
  ['CI running', { ...mine, type: 'pr', pr: pull({ ci: { state: 'pending', at: null } }) }, {}, []],
  ['review still required', { ...mine, type: 'pr', pr: pull({ reviewRequired: true }) }, {}, []],
  ['approved', { ...mine, type: 'pr', pr: pull({ reviewRequired: true, approvedAt: NOW - D }) }, {}, ['ready']],
  ['green, cannot merge', { ...mine, type: 'pr', pr: pull() }, { canMerge: false }, []],
  ['my draft never shows', { ...mine, type: 'pr', draft: true, assignedAt: NOW, pr: pull({ conflictSince: NOW }) }, {}, []],
  ['a bot never shows', { authorIsBot: true, createdAt: NOW - 9 * D }, {}, []],
  ['closed never shows', { state: 'closed', closedAt: NOW, assignedAt: NOW }, {}, []],
  ['several reasons keep the table order', { ...mine, ...other(1), type: 'pr', assignedAt: NOW, pr: pull({ conflictSince: NOW }) }, {}, ['assigned', 'replied', 'conflict']],

  ['no reply, one millisecond before 3 days', { createdAt: NOW - 3 * D + 1 }, {}, []],
  ['no reply, but I took part without a word', { createdAt: NOW - 9 * D, myLastAt: NOW - 8 * D }, {}, []],
  ['my own issue does not wait for my reply', { ...mine, createdAt: NOW - 9 * D, myLastAt: null }, {}, []],
  ['a talk between others in my repository', other(1), {}, []],
  ['mentioned where I never took part', { mentionedAt: NOW - D }, {}, ['mentioned']],
  ['mentioned by my own message', { mentionedAt: NOW - D, myLastAt: NOW - D }, {}, []],
  ['my issue, no human activity known', { ...mine, lastHuman: null }, {}, []],
  ['a review is not a message', { ...mine, ...other(1, 'review'), type: 'pr', pr: pull({ reviewPending: true }) }, {}, []],
  ['changes requested at the very time of my last activity', { ...mine, type: 'pr', myLastAt: NOW - D, pr: pull({ changesRequestedAt: NOW - D, reviewPending: true }) }, {}, ['changes_requested']],
  ['changes requested, no activity of mine known', { ...mine, type: 'pr', myLastAt: null, pr: pull({ changesRequestedAt: NOW - D, reviewPending: true }) }, {}, ['changes_requested']],
  ['red CI without a date', { ...mine, type: 'pr', pr: pull({ ci: { state: 'failure', at: null } }) }, {}, ['ci_failed']],
  ['review pending, not required', { ...mine, type: 'pr', pr: pull({ reviewPending: true }) }, {}, []],
  ['approved, another review pending', { ...mine, type: 'pr', pr: pull({ reviewPending: true, approvedAt: NOW - D }) }, {}, ['ready']],
  ['changes requested after the approval, then I pushed', { ...mine, type: 'pr', myLastAt: NOW, pr: pull({ approvedAt: NOW - 2 * D, changesRequestedAt: NOW - D }) }, {}, []],
  ['changes requested at the very time of the approval, then I pushed', { ...mine, type: 'pr', myLastAt: NOW, pr: pull({ approvedAt: NOW - D, changesRequestedAt: NOW - D }) }, {}, []],
  ['changes requested, no review required, then I pushed', { ...mine, type: 'pr', myLastAt: NOW, pr: pull({ changesRequestedAt: NOW - D }) }, {}, []],
  ['changes requested, then approved before I did anything', { ...mine, type: 'pr', pr: pull({ changesRequestedAt: NOW - 2 * D, approvedAt: NOW - D }) }, {}, ['ready']],
  ['changes requested, then approved', { ...mine, type: 'pr', myLastAt: NOW, pr: pull({ changesRequestedAt: NOW - 2 * D, approvedAt: NOW - D }) }, {}, ['ready']],
  ['review of my own pull request', { ...mine, type: 'pr', pr: pull({ reviewPending: true }), reviewRequest: { by: 'me', at: NOW - D } }, {}, []],
  ['approved, but in conflict', { ...mine, type: 'pr', pr: pull({ approvedAt: NOW - D, conflictSince: NOW - D }) }, {}, ['conflict']],
  ['the state of a pull request of someone else is theirs', { type: 'pr', pr: pull({ ci: { state: 'failure', at: NOW }, conflictSince: NOW, changesRequestedAt: NOW }) }, {}, []],
  ['green pull request of someone else', { type: 'pr', pr: pull() }, {}, []],
  ['draft of someone else, assigned to me', { type: 'pr', draft: true, assignedAt: NOW - D, pr: pull() }, {}, ['assigned']],
  ['merged never shows', { ...mine, type: 'pr', state: 'merged', closedAt: NOW, assignedAt: NOW, pr: pull() }, {}, []],
])('%s', (_, item, repo, codes) => {
  const [i, r] = mk(item, repo);
  expect(reasonsFor(i, r, OPT).map((x) => x.code)).toEqual(codes);
});

const myPull = (p: Parameters<typeof pull>[0]): ItemFields => ({
  ...mine,
  createdAt: NOW - 6 * D,
  type: 'pr',
  pr: pull(p),
});

// The date sorts the list, and wakes a snoozed item when it is newer than the snooze.
// prettier-ignore
test.each<[string, ItemFields, ReasonCode, number]>([
  ['the request', { type: 'pr', pr: pull(), reviewRequest: { by: 'me', at: NOW - 2 * D } }, 'review_requested', NOW - 2 * D],
  ['the assignment', { assignedAt: NOW - 2 * D }, 'assigned', NOW - 2 * D],
  ['the mention', { mentionedAt: NOW - 2 * D }, 'mentioned', NOW - 2 * D],
  ['the answer', { ...mine, ...other(2) }, 'replied', NOW - 2 * D],
  ['the opening', { createdAt: NOW - 9 * D }, 'no_reply', NOW - 9 * D],
  ['the review', myPull({ changesRequestedAt: NOW - 2 * D, reviewPending: true }), 'changes_requested', NOW - 2 * D],
  ['the failure', myPull({ ci: { state: 'failure', at: NOW - 2 * D } }), 'ci_failed', NOW - 2 * D],
  ['the opening, for a failure without a date', myPull({ ci: { state: 'failure', at: null } }), 'ci_failed', NOW - 6 * D],
  ['the conflict', myPull({ conflictSince: NOW - 2 * D }), 'conflict', NOW - 2 * D],
  ['the approval, after the CI', myPull({ ci: { state: 'success', at: NOW - 3 * D }, approvedAt: NOW - 2 * D }), 'ready', NOW - 2 * D],
  ['the end of the CI, after the approval', myPull({ ci: { state: 'success', at: NOW - 2 * D }, approvedAt: NOW - 3 * D }), 'ready', NOW - 2 * D],
  ['the opening, without CI or approval', myPull({ ci: { state: 'none', at: null } }), 'ready', NOW - 6 * D],
])('dated by %s', (_, item, code, at) => {
  const [i, r] = mk(item);
  expect(reasonsFor(i, r, OPT)).toEqual([{ code, at }]);
});

test('team reviews when the setting is on', () => {
  const [i, r] = mk({ type: 'pr', pr: pull(), reviewRequest: { by: 'team', at: NOW - D } }, {});
  expect(reasonsFor(i, r, { ...OPT, teamReviews: true }).map((x) => x.code)).toEqual([
    'review_requested',
  ]);
});

test('a name listed in the settings is a bot', () => {
  const [i] = mk({ author: 'Dep-Bot' }, {});
  expect([isBot(i, OPT), isBot(i, { ...OPT, botNames: ['dep-bot'] })]).toEqual([false, true]);
});

test('a bot named in the settings with another case never shows', () => {
  const [i, r] = mk({ author: 'dep-bot', assignedAt: NOW });
  expect(reasonsFor(i, r, { ...OPT, botNames: ['Dep-Bot'] })).toEqual([]);
});

test('my team cannot make me review my own pull request', () => {
  const [i, r] = mk({
    ...mine,
    type: 'pr',
    pr: pull({ reviewPending: true }),
    reviewRequest: { by: 'team', at: NOW - D },
  });
  expect(reasonsFor(i, r, { ...OPT, teamReviews: true })).toEqual([]);
});
