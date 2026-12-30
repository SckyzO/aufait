import { describe, expect, test } from 'vitest';
import type { ForgeRepo } from '../../../src/server/forges/connector.ts';
import {
  commitsAnswer,
  type ItemNode,
  itemNode,
} from '../../../src/server/forges/github/queries.ts';
import {
  ciWithoutCancelled,
  lastResults,
  rollupCi,
  toCommit,
  toItem,
} from '../../../src/server/forges/github/translate.ts';
import * as fake from '../../fake-forge/world.ts';
import { robot, user, type WorldEvent } from '../../fake-forge/world.ts';

const [ME, ANN, BOB] = [user('me'), user('ann'), user('bob')];
const T = fake.NOW;
const S = 1000;
const REPO: ForgeRepo = {
  forgeId: '1',
  owner: { login: 'acme', kind: 'org' },
  name: 'widget',
  archived: false,
  fork: false,
  createdAt: 0,
  canAdmin: true,
  canMerge: true,
  branch: null,
};

/** A pull request of ann opened at T, updated an hour later. */
const pull = (events: WorldEvent[], fields: Record<string, unknown> = {}) =>
  itemNode.parse({
    __typename: 'PullRequest',
    id: 'PR_1',
    number: 1,
    title: 'A title',
    closed: false,
    merged: false,
    isDraft: false,
    createdAt: fake.iso(T),
    updatedAt: fake.iso(T + 3600 * S),
    closedAt: null,
    author: ANN,
    assignees: { nodes: [] },
    mergeable: 'MERGEABLE',
    reviewDecision: null,
    headRefOid: 'abc',
    statusCheckRollup: null,
    reviewRequests: { nodes: [] },
    timelineItems: {
      totalCount: events.length,
      pageInfo: { hasPreviousPage: false, startCursor: null },
      nodes: events,
    },
    ...fields,
  });
const translate = (node: ItemNode, mine: string[] = []) =>
  toItem(node, { repo: REPO, me: 'me', teamReviews: new Set(mine), ci: 'none' });
const read = (events: WorldEvent[], fields: Record<string, unknown> = {}, mine: string[] = []) =>
  translate(pull(events, fields), mine);
const asked = (...reviewers: fake.Reviewer[]) => ({
  reviewRequests: { nodes: reviewers.map((requestedReviewer) => ({ requestedReviewer })) },
});

describe('acts', () => {
  const at = T + 60 * S;
  test.each<[string, WorldEvent, string]>([
    ['a comment', fake.comment(at, BOB), 'message'],
    ['a review with a text', fake.review(at, BOB, 'APPROVED', { body: 'But…' }), 'message'],
    ['a review with comments', fake.review(at, BOB, 'COMMENTED', { comments: 2 }), 'message'],
    ['a bare review', fake.review(at, BOB, 'APPROVED', { body: ' \n' }), 'review'],
    ['a request for a review', fake.requested(at, BOB, ANN), 'request'],
    ['a closing', fake.closed(at, BOB), 'close'],
    ['a merge', fake.merged(at, BOB), 'close'],
    ['a reopening', fake.reopened(at, BOB), 'open'],
    ['a commit', fake.commit(at, 'bob'), 'commit'],
  ])('%s', (_, event, kind) => {
    expect(read([event]).acts).toEqual([
      { at: T, by: { login: 'ann', bot: false }, kind: 'open' },
      { at, by: { login: 'bob', bot: false }, kind },
    ]);
  });

  test('being assigned or mentioned is no act, nor is a review that is not sent', () => {
    const events = [
      fake.assigned(at, BOB),
      fake.mentioned(at, BOB),
      fake.review(null, ME, 'PENDING', { body: 'Not yet' }),
    ];
    expect(read(events).acts).toHaveLength(1);
  });

  test('a commit without an account is by the author of the pull request', () => {
    expect(read([fake.commit(at, null)]).acts[1]?.by.login).toBe('ann');
  });

  test('a commit is dated from the opening at the earliest, and from the last change at the latest', () => {
    const acts = read([
      fake.commit(T - 9 * fake.DAY, 'bob'),
      fake.commit(T + fake.DAY, 'bob'),
    ]).acts;
    expect(acts.map((act) => act.at)).toEqual([T, T, T + 3600 * S]);
    expect(acts[0]?.kind).toBe('open');
  });

  test.each(['10000-01-01T00:00:00Z', '-0001-01-01T00:00:00Z', 'yesterday', ''])(
    'a commit dated "%s" is from the opening',
    (date) => {
      const acts = read([fake.commit(date, 'bob'), fake.comment(at, BOB)]).acts;
      expect(acts.map((act) => [act.kind, act.at])).toEqual([
        ['open', T],
        ['commit', T],
        ['message', at],
      ]);
    }
  );

  test.each([
    ['a date that is none', { date: '10000-01-01T00:00:00Z' }],
    ['no date', {}],
    ['nobody who committed it', null],
  ])('a commit read apart, with %s, is from the opening', (_, committer) => {
    const [found] = commitsAnswer.parse([{ commit: { committer }, author: { login: 'bob' } }]);
    const node = pull([]);
    node.timelineItems.nodes.push(toCommit(found!));
    expect(translate(node).acts[1]).toEqual({
      at: T,
      by: { login: 'bob', bot: false },
      kind: 'commit',
    });
  });

  test('oldest first', () => {
    const acts = read([fake.comment(at + S, BOB), fake.commit(at, 'bob')]).acts;
    expect(acts.map((act) => act.kind)).toEqual(['open', 'commit', 'message']);
  });

  test('a deleted account, and a robot', () => {
    const item = read([fake.comment(at, null), fake.comment(at, robot('helper'))], {
      author: null,
    });
    expect(item.author).toEqual({ login: 'ghost', bot: false });
    expect(item.acts.map((act) => act.by)).toEqual([
      { login: 'ghost', bot: false },
      { login: 'ghost', bot: false },
      { login: 'helper', bot: true },
    ]);
  });
});

describe('mentions', () => {
  const at = T + 60 * S;
  const mention = fake.mentioned(at + 2 * S, ME);
  test.each<[string, WorldEvent[], number | null]>([
    ['of mine, in my own message', [fake.comment(at, ME), mention], null],
    ['by somebody', [fake.comment(at, BOB), mention], at + 2 * S],
    [
      'by somebody, just after I wrote',
      [fake.comment(at, ME), fake.comment(at, BOB), mention],
      at + 2 * S,
    ],
    ['long after I wrote, by a change of a text', [fake.comment(at - S, ME), mention], at + 2 * S],
    ['of somebody else', [fake.comment(at, BOB), fake.mentioned(at, ANN)], null],
    [
      'the last one that counts',
      [
        fake.comment(at, BOB),
        mention,
        fake.comment(at + 9 * S, ME),
        fake.mentioned(at + 9 * S, ME),
      ],
      at + 2 * S,
    ],
  ])('%s', (_, events, mentionedAt) => expect(read(events).mentionedAt).toBe(mentionedAt));

  test('in the description I wrote myself', () => {
    expect(read([fake.mentioned(T + S, ME)], { author: ME }).mentionedAt).toBeNull();
    expect(read([fake.mentioned(T + S, ME)]).mentionedAt).toBe(T + S);
  });
});

test('assigned to me: since the last time, and only if I still am', () => {
  const events = [
    fake.assigned(T + S, ME),
    fake.assigned(T + 5 * S, ME),
    fake.assigned(T + 9 * S, BOB),
  ];
  const mine = { assignees: { nodes: [{ login: 'me' }] } };
  expect(read(events, mine).assignedAt).toBe(T + 5 * S);
  expect(read(events).assignedAt).toBeNull();
  expect(read([], mine).assignedAt).toBe(T);
});

describe('requests for my review', () => {
  const TEAM = { __typename: 'Team' } as const;
  const events = [
    fake.requested(T + S, ANN, ME),
    fake.requested(T + 2 * S, ANN, TEAM),
    fake.requested(T + 3 * S, ANN, null),
    fake.requested(T + 4 * S, ANN, BOB),
    fake.requested(T + 5 * S, ANN, robot('helper')),
  ];
  test('to me by name, before my team', () => {
    expect(read(events, asked(BOB, TEAM, ME), ['PR_1']).reviewRequest).toEqual({
      by: 'me',
      at: T + S,
    });
  });
  test('to my team, that the token may not see', () => {
    expect(read(events, asked(null), ['PR_1']).reviewRequest).toEqual({
      by: 'team',
      at: T + 3 * S,
    });
  });
  test('to the team of others, or to nobody any more', () => {
    expect(read(events, asked(TEAM)).reviewRequest).toBeNull();
    expect(read(events, asked()).reviewRequest).toBeNull();
  });
});

describe('reviews', () => {
  const pr = (events: WorldEvent[], fields = {}) => read(events, fields).pr;
  const [at, later] = [T + S, T + 9 * S];

  test('one opinion for each person: the last one', () => {
    const changed = [
      fake.review(at, BOB, 'CHANGES_REQUESTED'),
      fake.review(later, BOB, 'APPROVED'),
    ];
    expect(pr(changed)).toMatchObject({ changesRequestedAt: null, approvedAt: later });
    const commented = [
      fake.review(at, BOB, 'CHANGES_REQUESTED'),
      fake.review(later, BOB, 'COMMENTED'),
    ];
    expect(pr(commented)).toMatchObject({ changesRequestedAt: at, approvedAt: null });
  });
  test('the most recent request that still holds', () => {
    const events = [
      fake.review(at, BOB, 'CHANGES_REQUESTED'),
      fake.review(at + S, ME, 'CHANGES_REQUESTED'),
      fake.review(later, null, 'DISMISSED'),
    ];
    expect(pr(events)).toMatchObject({ changesRequestedAt: at + S, approvedAt: null });
  });
  test('a dismissed review counts no more', () => {
    const none = { changesRequestedAt: null, approvedAt: null };
    expect(pr([fake.review(at, BOB, 'DISMISSED')])).toMatchObject(none);
    const events = [fake.review(at, BOB, 'APPROVED'), fake.review(later, BOB, 'DISMISSED')];
    expect(pr(events)).toMatchObject(none);
  });
  test('required, and pending', () => {
    expect(pr([])).toMatchObject({ reviewRequired: false, reviewPending: false });
    expect(pr([], { reviewDecision: 'REVIEW_REQUIRED', ...asked(BOB) })).toMatchObject({
      reviewRequired: true,
      reviewPending: true,
    });
  });
});

test.each([
  ['MERGEABLE', false],
  ['CONFLICTING', true],
  ['UNKNOWN', null],
])('mergeable: %s', (mergeable, conflict) => {
  expect(read([], { mergeable }).pr).toMatchObject({ head: 'abc', conflict });
});

test('open, closed or merged', () => {
  const over = { closed: true, closedAt: fake.iso(T + S) };
  expect(read([])).toMatchObject({ state: 'open', closedAt: null });
  expect(read([], over)).toMatchObject({ state: 'closed', closedAt: T + S });
  expect(read([], { ...over, merged: true })).toMatchObject({ state: 'merged' });
});

test('a date that cannot be read is refused', () => {
  expect(() => read([], { updatedAt: 'yesterday' })).toThrow();
  expect(() => read([{ ...fake.comment(T, BOB), createdAt: null }])).toThrow();
});

describe('CI', () => {
  test.each([
    ['SUCCESS', 'success'],
    ['FAILURE', 'failure'],
    ['ERROR', 'failure'],
    ['PENDING', 'pending'],
    ['EXPECTED', 'pending'],
    ['SOMETHING_NEW', 'unknown'],
  ])('%s', (state, ci) => expect(rollupCi({ state })).toBe(ci));
  test('nothing', () => expect(rollupCi(null)).toBe('none'));

  const run = (workflow_id: number, conclusion: string | null, updated_at = T) => ({
    workflow_id,
    conclusion,
    updated_at,
    status: conclusion === null ? 'queued' : 'completed',
    event: 'push',
    head_sha: 'abc',
  });

  test.each([
    ['a run that succeeded', ['cancelled', 'success'], 'none', 'success'],
    ['nothing else', ['cancelled', 'skipped'], 'none', 'none'],
    ['a status that failed', ['cancelled', 'success'], 'failure', 'failure'],
    ['a status that succeeded', ['cancelled'], 'success', 'success'],
    ['a run that goes on', ['cancelled', 'success', null], 'none', 'pending'],
    ['a status that is awaited', ['cancelled', 'success'], 'pending', 'pending'],
  ] as const)('cancelled, and %s', (_, conclusions, status, ci) => {
    expect(
      ciWithoutCancelled(
        conclusions.map((c, i) => run(i, c)),
        status
      )
    ).toBe(ci);
  });

  test('the last result of each workflow, without what gives none', () => {
    const runs = [
      run(1, null, T + 9),
      run(1, 'cancelled', T + 8),
      run(2, 'success', T + 7),
      run(1, 'timed_out', T + 6),
      run(2, 'failure', T + 5),
      run(3, 'skipped', T + 4),
      run(1, 'success', T + 3),
    ];
    expect([...lastResults(runs)].map(([id, { conclusion }]) => [id, conclusion])).toEqual([
      [2, 'success'],
      [1, 'timed_out'],
    ]);
  });
});
