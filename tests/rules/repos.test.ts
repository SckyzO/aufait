import { expect, test } from 'vitest';
import { place } from '../../src/rules/lists.ts';
import { repoState } from '../../src/rules/repos.ts';
import type { RepoReason, RepoState } from '../../src/shared/api.ts';
import type { Mark, Repo } from '../../src/shared/model.ts';
import { D, type ItemFields, mine, mk, NOW, OPT, pull } from './build.ts';

const RED = { state: 'failure', at: NOW - D } as const;
const todo: ItemFields = { assignedAt: NOW - D };
const quiet: ItemFields = {};
const blocked: ItemFields = { type: 'pr', pr: pull({ ci: RED }) };
/** I answered last, so it is not in "todo", and nothing moved since. */
const idle = (age: number): ItemFields => ({
  createdAt: NOW - 200 * D,
  myLastAt: NOW - age,
  lastHuman: { at: NOW - age, byMe: true, kind: 'message' },
  updatedAt: NOW - age,
});

type Case = {
  repo?: Partial<Repo>;
  tickets?: ItemFields[];
  bots?: ItemFields[];
  snooze?: Mark['snooze'];
};
type Expected = [RepoState, [RepoReason, number][], { ciUnknown: boolean }?];

function stateOf({ repo: fields = {}, tickets = [], bots = [], snooze = null }: Case) {
  const [, repo] = mk({}, fields);
  const mark = { itemId: '', snooze, seenAt: null, hiddenAt: null };
  const placed = tickets.map((ticket) => {
    const [item] = mk(ticket);
    return { item, placement: place(item, repo, mark, null, OPT) };
  });
  const updates = bots.map((bot) => mk({ type: 'pr', authorIsBot: true, ...bot })[0]);
  return repoState(repo, placed, updates, OPT);
}

// One case per line: this is a table to compare with the design.
// prettier-ignore
test.each<[string, Case, Expected]>([
  // In order of priority: each case also holds what comes below it
  ['an item waits for me', { repo: { defaultCi: RED }, tickets: [todo, todo, blocked, idle(90 * D), idle(90 * D)], bots: [{ pr: pull({ ci: RED }) }] },
    ['todo', [['todo', 2], ['ci_failed', 1], ['pr_blocked', 1], ['bot_failed', 1], ['idle', 2]]]],
  ['the default branch is red', { repo: { defaultCi: RED }, tickets: [blocked, quiet] }, ['ci_failed', [['ci_failed', 1], ['pr_blocked', 1]]]],
  ['a pull request blocked by its CI', { tickets: [blocked, blocked, quiet] }, ['watch', [['pr_blocked', 2]]]],
  ['a failed update', { bots: [{ pr: pull({ ci: RED }) }, { pr: pull() }] }, ['watch', [['bot_failed', 1]]]],
  ['two items idle for 90 days', { tickets: [idle(90 * D), idle(90 * D)] }, ['watch', [['idle', 2]]]],
  ['one item is open', { tickets: [quiet] }, ['open', []]],
  ['only an update is open', { bots: [{ pr: pull() }] }, ['open', []]],
  ['nothing is open', {}, ['calm', []]],

  // Limits
  ['one idle item is not enough', { tickets: [idle(90 * D), quiet] }, ['open', []]],
  ['one millisecond before 90 days', { tickets: [idle(90 * D), idle(90 * D - 1)] }, ['open', []]],
  ['a draft is not blocked by its CI', { tickets: [{ ...blocked, draft: true }] }, ['open', []]],
  ['a pull request still running its CI', { tickets: [{ type: 'pr', pr: pull({ ci: { state: 'pending', at: null } }) }] }, ['open', []]],
  ['a snoozed item is not waiting for me', { tickets: [todo], snooze: { at: NOW, until: null } }, ['open', []]],
  ['my snoozed pull request is still blocked', { tickets: [{ ...mine, ...blocked }], snooze: { at: NOW, until: null } }, ['watch', [['pr_blocked', 1]]]],

  // CI of the default branch
  ['unknown CI is neither red nor green', { repo: { defaultCi: { state: 'unknown', at: null } } }, ['calm', [], { ciUnknown: true }]],
  ['unreadable, last known as red: still red', { repo: { readable: false, defaultCi: RED } }, ['ci_failed', [['ci_failed', 1]], { ciUnknown: true }]],
  ['unreadable, last known as green: not green any more', { repo: { readable: false } }, ['calm', [], { ciUnknown: true }]],
  ['no CI is not unknown', { repo: { defaultCi: { state: 'none', at: null } } }, ['calm', []]],
  ['a running CI is not red', { repo: { defaultCi: { state: 'pending', at: null } } }, ['calm', []]],
  ['followed for my items only: red does not count', { repo: { follow: 'mine', defaultCi: RED }, tickets: [quiet] }, ['open', []]],
  ['followed for my items only: unknown does not count', { repo: { follow: 'mine', defaultCi: { state: 'unknown', at: null } }, tickets: [quiet] }, ['open', []]],
  ['followed for my items only, unreadable', { repo: { follow: 'mine', readable: false }, tickets: [quiet] }, ['open', [], { ciUnknown: true }]],
])('%s', (_name, input, [state, reasons, { ciUnknown } = { ciUnknown: false }]) => {
  expect(stateOf(input)).toEqual({
    state,
    reasons: reasons.map(([code, count]) => ({ code, count })),
    ciUnknown,
  });
});

test('the delay before an item is idle is an option', () => {
  const [item, repo] = mk(idle(10 * D));
  const opt = { ...OPT, watchDays: 10 };
  const tickets = [item, item].map((it) => ({
    item: it,
    placement: place(it, repo, null, null, opt),
  }));
  expect(repoState(repo, tickets, [], opt).state).toBe('watch');
  expect(repoState(repo, tickets, [], OPT).state).toBe('open');
});
