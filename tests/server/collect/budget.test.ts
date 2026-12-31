import { getEventListeners } from 'node:events';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createBudgets, type AccountBudget } from '../../../src/server/collect/budget.ts';
import { ForgeError } from '../../../src/server/forges/connector.ts';

const NOW = Date.UTC(2026, 0, 15, 12);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

let budget: AccountBudget;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  budget = createBudgets(Date.now).of('forge.example', 'ann');
});
afterEach(() => {
  vi.useRealTimers();
});

async function spend(kind: 'graphql' | 'rest' | 'search', times: number, within = 0) {
  for (let n = 0; n < times; n++) {
    vi.setSystemTime(Date.now() + within / times);
    await budget.take(kind, 1);
  }
}
const refusal = (call: Promise<void>) =>
  call.then(
    () => expect.fail('it was allowed'),
    (error: unknown) => {
      if (!(error instanceof ForgeError)) throw error;
      return { problem: error.problem, resumeAt: error.resumeAt };
    }
  );

test.each(['graphql', 'rest'] as const)(
  'a fifth of the hour spent in thirty minutes stops %s until the first call is an hour old',
  async (kind) => {
    const first = NOW + (30 * MINUTE) / 1000;
    await spend(kind, 1000, 30 * MINUTE);
    expect(await refusal(budget.take(kind, 1))).toEqual({
      problem: 'rate_limited',
      resumeAt: first + HOUR,
    });
    vi.setSystemTime(first + HOUR);
    await budget.take(kind, 1);
    // The hour slides: only the first call has left it.
    expect(budget.used()[kind].used).toBe(1000);
  }
);

test('the two allowances of the hour are apart, and searches count in neither', async () => {
  await spend('graphql', 1000);
  await budget.take('rest', 1);
  await budget.take('search', 1);
  expect(budget.used()).toEqual({
    graphql: { used: 1000, limit: 1000 },
    rest: { used: 1, limit: 1000 },
    resetAt: NOW + HOUR,
  });
});

test('nothing spent has nothing to wait for', async () => {
  expect(budget.used().resetAt).toBe(NOW);
  await budget.take('rest', 1);
  vi.setSystemTime(NOW + HOUR);
  expect(budget.used()).toEqual({
    graphql: { used: 0, limit: 1000 },
    rest: { used: 0, limit: 1000 },
    resetAt: NOW + HOUR,
  });
});

test('a call that turns out to be free is given back', async () => {
  await spend('rest', 1000);
  budget.giveBack('rest');
  expect(budget.used().rest.used).toBe(999);
  await budget.take('rest', 1);
});

test('twenty-five searches in ten seconds make the next one wait for its minute', async () => {
  await spend('search', 25, 10 * SECOND); // the first one 0.4 s after NOW
  let allowed = false;
  const waiting = budget.take('search', 1).then(() => (allowed = true));
  await vi.advanceTimersByTimeAsync(50 * SECOND);
  expect(allowed).toBe(false);
  await vi.advanceTimersByTimeAsync(400);
  expect(allowed).toBe(true);
  await waiting;
});

test('two calls that wait for the same place do not both take it', async () => {
  await budget.take('search', 1);
  vi.setSystemTime(NOW + 30 * SECOND);
  await spend('search', 24);
  const allowed: number[] = [];
  const waiting = [1, 2].map((n) => budget.take('search', 1).then(() => allowed.push(n)));
  await vi.advanceTimersByTimeAsync(30 * SECOND);
  expect(allowed).toEqual([1]);
  await vi.advanceTimersByTimeAsync(30 * SECOND);
  expect(allowed).toEqual([1, 2]);
  await Promise.all(waiting);
});

test('waiting does not keep the process alive', async () => {
  const timer = vi.spyOn(globalThis, 'setTimeout');
  await spend('search', 25);
  const waiting = budget.take('search', 1);
  expect((timer.mock.results[0]?.value as NodeJS.Timeout).hasRef()).toBe(false);
  await vi.advanceTimersByTimeAsync(MINUTE);
  await waiting;
});

test('what another tool has taken stops the calls until the forge starts again', async () => {
  const resetAt = NOW + 40 * MINUTE;
  budget.report('graphql', 4000, resetAt);
  await budget.take('graphql', 1);
  budget.report('graphql', 100, resetAt);
  expect(await refusal(budget.take('graphql', 1))).toEqual({
    problem: 'rate_limited',
    resumeAt: resetAt,
  });
  await budget.take('rest', 1);
  vi.setSystemTime(resetAt);
  await budget.take('graphql', 1);
});

test('the last search of a minute is allowed', async () => {
  budget.report('search', 1, NOW + MINUTE);
  await budget.take('search', 1);
  budget.report('search', 0, NOW + MINUTE);
  let allowed = false;
  const waiting = budget.take('search', 1).then(() => (allowed = true));
  await vi.advanceTimersByTimeAsync(MINUTE - 1);
  expect(allowed).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await waiting;
});

test('an older response from another source cannot reopen a spent allowance', async () => {
  budget.report('graphql', 0, NOW + HOUR);
  budget.report('graphql', 251, NOW + HOUR);
  expect(await refusal(budget.take('graphql', 1))).toEqual({
    problem: 'rate_limited',
    resumeAt: NOW + HOUR,
  });
});

test('an account has one budget for each forge, whatever the case of its login', async () => {
  const budgets = createBudgets(Date.now);
  await budgets.of('forge.example', 'Ann').take('rest', 1);
  expect(budgets.of('forge.example', 'ann').used().rest.used).toBe(1);
  expect(budgets.of('forge.example', '').used().rest.used).toBe(0);
  expect(budgets.of('forge.example', 'bob').used().rest.used).toBe(0);
  expect(budgets.of('other.example', 'ann').used().rest.used).toBe(0);
});

test('a stop ends the wait for a search at once, as one asked before the call', async () => {
  await spend('search', 25);
  const stop = new AbortController();
  let ended: unknown;
  void budget.take('search', 1, stop.signal).catch((error: unknown) => (ended = error));
  await vi.advanceTimersByTimeAsync(SECOND);
  stop.abort();
  await vi.advanceTimersByTimeAsync(0);
  expect(ended).toBe(stop.signal.reason);
  await expect(budget.take('search', 1, stop.signal)).rejects.toBe(stop.signal.reason);
});

test('a stopped wait has spent nothing and leaves nothing behind', async () => {
  await budget.take('search', 1);
  vi.setSystemTime(NOW + 30 * SECOND);
  await spend('search', 24);
  const [stopped, other] = [new AbortController(), new AbortController()];
  const gone = budget.take('search', 1, stopped.signal).catch(() => 'stopped');
  let allowed = false;
  const waiting = budget.take('search', 1, other.signal).then(() => (allowed = true));

  stopped.abort();
  await vi.advanceTimersByTimeAsync(0);
  // One timer for the call that still waits, and none for the other.
  expect(vi.getTimerCount()).toBe(1);
  expect(getEventListeners(stopped.signal, 'abort')).toEqual([]);

  // The one place that opens goes to the call that was not stopped.
  await vi.advanceTimersByTimeAsync(30 * SECOND);
  expect(allowed).toBe(true);
  // A whole cycle waits on one signal, hundreds of times.
  expect(getEventListeners(other.signal, 'abort')).toEqual([]);
  expect(await gone).toBe('stopped');
  await waiting;
});
