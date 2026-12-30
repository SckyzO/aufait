import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { createBudgets } from '../../src/server/collect/budget.ts';
import type { CollectDeps } from '../../src/server/collect/context.ts';
import { createCollector } from '../../src/server/collect/scheduler.ts';
import { createSnapshot } from '../../src/server/collect/snapshot.ts';
import { openDatabase } from '../../src/server/db/database.ts';
import type { Run } from '../../src/server/db/sources.ts';
import { createStores, type Stores } from '../../src/server/db/stores.ts';
import { ForgeError } from '../../src/server/forges/connector.ts';
import { createHttp } from '../../src/server/forges/http.ts';
import { createLogger } from '../../src/server/log.ts';
import type { Vault } from '../../src/server/secrets.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const NOW = Date.UTC(2026, 0, 15, 12);

/** What one cycle does. By default it succeeds, as the real one says it in the database. */
type Behaviour = (id: string, deps: CollectDeps) => unknown;

let stores: Stores;
let budgets: ReturnType<typeof createBudgets>;
let logged: { level: string; event: string; source?: string }[];
let calls: { id: string; at: number; signal: AbortSignal }[];
let behaviour: Behaviour;

const now = () => Date.now();

const saveRun = (id: string, run: Partial<Run>) => stores.sources.saveRun(id, run);
const succeed: Behaviour = (id) =>
  saveRun(id, { lastTryAt: now(), lastSuccessAt: now(), problem: null, resumeAt: null });
const failWith =
  (problem: NonNullable<Run['problem']>, resumeIn?: number): Behaviour =>
  (id) =>
    saveRun(id, {
      lastTryAt: now(),
      problem,
      resumeAt: resumeIn === undefined ? null : now() + resumeIn,
    });

/** A cycle that lasts until the test ends it, or until it is stopped. */
function hang() {
  const pending: (() => void)[] = [];
  const behaviour: Behaviour = (id, { signal }) => {
    const startedAt = now();
    saveRun(id, { lastTryAt: startedAt });
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    signal.addEventListener('abort', () => reject(signal.reason));
    pending.push(() => {
      saveRun(id, { lastSuccessAt: startedAt, problem: null, resumeAt: null });
      resolve();
    });
    return promise;
  };
  const end = async () => {
    pending.shift()!();
    await vi.advanceTimersByTimeAsync(0);
  };
  return { behaviour, end };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  const db = openDatabase(':memory:');
  onTestFinished(() => db.close());
  stores = createStores(db);
  budgets = createBudgets(now);
  logged = [];
  calls = [];
  behaviour = succeed;
});
afterEach(() => {
  vi.useRealTimers();
});

function addSource({ name = 'Work', everyMinutes = 10, run = {} as Partial<Run> } = {}) {
  const baseUrl = 'https://code.example.com';
  const { id } = stores.sources.add({
    kind: 'github',
    name,
    baseUrl,
    publicUrl: baseUrl,
    everyMinutes,
    warnDays: 30,
    addedAt: NOW,
    owners: [],
    sealToken: () => new Uint8Array(),
  });
  saveRun(id, run);
  return id;
}

function start() {
  const collector = createCollector(
    {
      stores,
      snapshot: createSnapshot(stores, now),
      vault: {} as Vault,
      connectors: {},
      budgets,
      now,
      log: createLogger('debug', (line) => void logged.push(JSON.parse(line))),
    },
    async (id, deps) => {
      calls.push({ id, at: now(), signal: deps.signal });
      await behaviour(id, deps);
    }
  );
  onTestFinished(() => collector.stop());
  collector.start();
  return collector;
}

const pass = (time: number) => vi.advanceTimersByTimeAsync(time);
const read = (id?: string) => calls.filter((call) => id === undefined || call.id === id).length;
const minutes = () => calls.map((call) => (call.at - NOW) / MINUTE);
const events = () => logged.map(({ event }) => event);

describe('when a source is read', () => {
  test('a new one at once, then each time its delay is over', async () => {
    addSource();
    start();
    await pass(10 * MINUTE - SECOND);
    expect(minutes()).toEqual([0]);
    await pass(11 * MINUTE);
    expect(minutes()).toEqual([0, 10, 20]);
  });

  test('one added later, without being asked for', async () => {
    start();
    await pass(MINUTE);
    const id = addSource();
    await pass(30 * SECOND);
    expect(read(id)).toBe(1);
  });

  test('after a restart, when what is stored says so', async () => {
    const at = NOW - 3 * MINUTE;
    addSource({ run: { lastTryAt: at, lastSuccessAt: at } });
    start();
    await pass(7 * MINUTE - SECOND);
    expect(read()).toBe(0);
    await pass(30 * SECOND);
    expect(minutes()).toEqual([7]);
  });

  test.each<[string, Partial<Run>]>([
    ['was never tried', {}],
    [
      'was tried in the future: the clock was set back',
      { lastTryAt: NOW + HOUR, lastSuccessAt: NOW + HOUR },
    ],
    ['was stopped in its first cycle', { lastTryAt: NOW - MINUTE }],
    [
      'was stopped in the middle of a cycle',
      { lastTryAt: NOW - MINUTE, lastSuccessAt: NOW - 11 * MINUTE },
    ],
    ['failed before', { lastTryAt: NOW - MINUTE, problem: 'unreachable' }],
  ])('at once at the start when it %s', async (_, run) => {
    addSource({ run });
    start();
    await pass(0);
    expect(read()).toBe(1);
  });

  // A first collection can take hours: that is not a failure.
  test('not sooner because its first collection goes on', async () => {
    behaviour = (id) => saveRun(id, { lastTryAt: now() });
    addSource();
    start();
    await pass(30 * MINUTE);
    expect(minutes()).toEqual([0, 10, 20, 30]);
  });

  test('once for each source after eight hours of sleep', async () => {
    const [one, two] = [addSource(), addSource({ name: 'Home' })];
    start();
    await pass(0);
    vi.setSystemTime(NOW + 8 * HOUR);
    await pass(MINUTE);
    expect([read(one), read(two)]).toEqual([2, 2]);
  });

  test('after 1, 2, 4… minutes when it fails, never more than its delay', async () => {
    behaviour = failWith('unreachable');
    addSource();
    start();
    await pass(65 * MINUTE);
    expect(minutes()).toEqual([0, 1, 3, 7, 15, 25, 35, 45, 55, 65]);
    behaviour = succeed;
    await pass(10 * MINUTE);
    behaviour = failWith('unreachable');
    await pass(14 * MINUTE);
    // A success started the count again.
    expect(minutes().slice(10)).toEqual([75, 85, 86, 88]);
  });

  test('a new interval applies to the cycle in progress, without overlap or catch-up', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    behaviour = async (id) => {
      const at = now();
      await promise;
      saveRun(id, { lastTryAt: at, lastSuccessAt: at });
    };
    const id = addSource();
    start();
    stores.sources.update(id, { everyMinutes: 5 });
    await pass(12 * MINUTE);
    expect(read()).toBe(1);
    resolve();
    await pass(15 * SECOND);
    stores.sources.update(id, { everyMinutes: 30 });
    await pass(30 * MINUTE);
    expect(minutes()).toEqual([0, 12.25, 42.25]);
  });

  test('two sources sharing an allowance wait through a restart, even on demand', async () => {
    const one = addSource({ run: { me: 'Ann' } });
    const two = addSource({ run: { me: 'ann' } });
    budgets.of('code.example.com', 'Ann').report('rest', 0, NOW + 50 * MINUTE);
    behaviour = async (id, deps) => {
      const account = stores.sources.all().find((source) => source.id === id)!.me!;
      try {
        await deps.budgets.of('code.example.com', account).take('rest', 1);
        succeed(id, deps);
      } catch (error) {
        if (!(error instanceof ForgeError)) throw error;
        saveRun(id, { lastTryAt: now(), problem: error.problem, resumeAt: error.resumeAt });
      }
    };
    const first = start();
    await pass(MINUTE);
    await first.stop();
    budgets = createBudgets(now);
    const second = start();
    second.request(one);
    await pass(49 * MINUTE - SECOND);
    expect([read(one), read(two)]).toEqual([1, 1]);
    await pass(MINUTE);
    expect(minutes()).toEqual([0, 0, 50, 50]);
  });

  test('at once when the clock is set back while it fails', async () => {
    behaviour = failWith('unreachable');
    addSource();
    start();
    await pass(0);
    vi.setSystemTime(NOW - HOUR);
    await pass(15 * SECOND);
    expect(read()).toBe(2);
  });

  test('a slow failure still leaves a minute before the first retry', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    behaviour = async (id) => {
      const lastTryAt = now();
      await promise;
      saveRun(id, { lastTryAt, problem: 'unreachable' });
    };
    addSource();
    start();
    await pass(12 * MINUTE);
    resolve();
    await pass(MINUTE - SECOND);
    expect(minutes()).toEqual([0]);
    await pass(SECOND);
    expect(minutes()).toEqual([0, 13]);
  });

  test('never before the forge says so, and then once', async () => {
    behaviour = failWith('rate_limited', 40 * MINUTE);
    const id = addSource();
    const collector = start();
    await pass(0);
    behaviour = succeed;
    collector.request(id);
    collector.request(id);
    collector.request(id);
    await pass(40 * MINUTE - SECOND);
    expect(read()).toBe(1);
    await pass(5 * MINUTE);
    expect(minutes()).toEqual([0, 40]);
  });

  test('never while it is paused', async () => {
    const id = addSource();
    stores.sources.update(id, { paused: true });
    const collector = start();
    collector.request(id);
    await pass(HOUR);
    expect(read()).toBe(0);
  });

  test('not for what was asked while it was paused', async () => {
    const at = NOW - MINUTE;
    const id = addSource({ run: { lastTryAt: at, lastSuccessAt: at } });
    stores.sources.update(id, { paused: true });
    const collector = start();
    collector.request(id);
    stores.sources.update(id, { paused: false });
    await pass(5 * MINUTE);
    expect(read()).toBe(0);
  });
});

describe('asked for', () => {
  test('at once', async () => {
    const id = addSource();
    const collector = start();
    await pass(MINUTE);
    collector.request(id);
    expect(read()).toBe(2);
  });

  test('during a cycle, one other follows, whatever the number of requests', async () => {
    const cycle = hang();
    behaviour = cycle.behaviour;
    const id = addSource();
    const collector = start();
    for (let i = 0; i < 50; i++) collector.request(id);
    await pass(HOUR);
    expect(read()).toBe(1);
    await cycle.end();
    expect(read()).toBe(2);
    await cycle.end();
    await pass(MINUTE);
    expect(read()).toBe(2);
  });

  test('during a cycle that fails, the other follows all the same', async () => {
    const id = addSource();
    const collector = start();
    behaviour = (given, deps) => {
      behaviour = succeed;
      collector.request(given);
      return failWith('unauthorized')(given, deps);
    };
    await pass(10 * MINUTE);
    expect(minutes()).toEqual([0, 10, 10]);
    expect(read(id)).toBe(3);
  });

  test('of a source paused since, nothing follows the cycle', async () => {
    const cycle = hang();
    behaviour = cycle.behaviour;
    const id = addSource();
    const collector = start();
    collector.request(id);
    stores.sources.update(id, { paused: true });
    await cycle.end();
    await pass(HOUR);
    expect(read()).toBe(1);
    expect(calls[0]!.signal.aborted).toBe(false);
  });

  test('of a source that does not exist, nothing happens', async () => {
    const collector = start();
    collector.request('404');
    await pass(MINUTE);
    expect(read()).toBe(0);
  });
});

test('sources do not wait for each other', async () => {
  behaviour = hang().behaviour;
  for (let i = 0; i < 12; i++) addSource({ name: `Source ${i}` });
  start();
  await pass(0);
  expect(read()).toBe(12);
});

test('a silent forge times out, gets a retry and recovers', async () => {
  const id = addSource({ run: { me: 'ann' } });
  const budget = budgets.of('code.example.com', 'ann');
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementationOnce(async (_, init) => {
    const signal = init!.signal!;
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    });
  });
  fetch.mockResolvedValueOnce(Response.json({}));
  behaviour = async (given, deps) => {
    const http = createHttp({ fetch, budget, now, signal: deps.signal });
    try {
      await http.get('https://code.example.com/user', {});
      succeed(given, deps);
    } catch (error) {
      if (!(error instanceof ForgeError)) throw error;
      saveRun(given, { problem: error.problem });
    }
  };
  start();
  await pass(30 * SECOND);
  expect(stores.sources.all()[0]?.problem).toBe('unreachable');
  await pass(MINUTE - SECOND);
  expect(read(id)).toBe(1);
  await pass(SECOND);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(stores.sources.all()[0]?.problem).toBeNull();
  await pass(10 * MINUTE - SECOND);
  expect(read(id)).toBe(2);
});

test('a cycle that breaks leaves the others, and is tried again', async () => {
  const broken = addSource();
  const fine = addSource({ name: 'Home' });
  behaviour = (id, deps) => {
    if (id === broken) throw new Error('disk full');
    return succeed(id, deps);
  };
  start();
  await pass(10 * MINUTE);
  expect(calls.filter(({ id }) => id === broken).map(({ at }) => (at - NOW) / MINUTE)).toEqual([
    0, 1, 3, 7,
  ]);
  expect(read(fine)).toBe(2);
  expect(logged[0]).toMatchObject({ level: 'error', event: 'collection_crashed', source: broken });
});

test('a database that cannot be read does not stop the clock', async () => {
  const id = addSource();
  const all = stores.sources.all;
  let broken = true;
  stores.sources.all = () => {
    if (broken) throw new Error('disk I/O error');
    return all();
  };
  start();
  await pass(MINUTE);
  expect(events()).toContain('schedule_failed');
  broken = false;
  await pass(MINUTE);
  expect(read(id)).toBe(1);
});

describe('a source that is removed', () => {
  test('does not spend the other source’s allowance after its wait was cancelled', async () => {
    const id = addSource({ run: { me: 'ann' } });
    const other = addSource({ run: { me: 'Ann' } });
    const budget = budgets.of('code.example.com', 'ann');
    budget.report('rest', 0, NOW + MINUTE);
    const fetch = vi.fn<typeof globalThis.fetch>();
    behaviour = (given, deps) => {
      if (given === other) return succeed(given, deps);
      const http = createHttp({ fetch, budget, now, signal: deps.signal });
      return http.get('https://code.example.com/user', {});
    };
    const collector = start();
    await pass(SECOND);
    await collector.stop(id);
    stores.sources.remove(id);
    await pass(MINUTE);
    expect(fetch).not.toHaveBeenCalled();
    expect(collector.quota(other)?.rest.used).toBe(0);
  });

  test('has its cycle interrupted, and none starts before it is gone', async () => {
    behaviour = hang().behaviour;
    const id = addSource();
    const collector = start();
    await pass(0);
    collector.request(id);
    // As the route does: what follows the wait runs before any timer or request.
    const removed = collector.stop(id).then(() => {
      expect(read()).toBe(1);
      stores.sources.remove(id);
    });
    collector.request(id);
    await removed;
    await pass(HOUR);
    expect(read()).toBe(1);
    expect(calls[0]!.signal.aborted).toBe(true);
    expect(logged).toEqual([]);
  });

  test('starts no cycle while the old one takes its time to end', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    behaviour = () => promise;
    const id = addSource();
    const collector = start();
    collector.request(id);
    let stopped = false;
    const stopping = collector.stop(id).then(() => (stopped = true));
    collector.request(id);
    await pass(HOUR);
    expect(stopped).toBe(false);
    resolve();
    await stopping;
    expect(read()).toBe(1);
  });

  test('goes on being read if it could not be removed', async () => {
    behaviour = hang().behaviour;
    const id = addSource();
    const collector = start();
    await collector.stop(id);
    behaviour = succeed;
    await pass(15 * SECOND);
    expect(read()).toBe(2);
  });

  test('keeps nothing of what was asked for it while it was stopping', async () => {
    // The cycle is finishing successfully when removal starts. An interrupted one would
    // itself need a retry, hiding whether the extra request was dropped.
    const { promise, resolve } = Promise.withResolvers<void>();
    behaviour = async (id, deps) => {
      await promise;
      succeed(id, deps);
    };
    const id = addSource();
    const collector = start();
    collector.request(id);
    const stopping = collector.stop(id);
    collector.request(id);
    resolve();
    await stopping;
    await pass(MINUTE);
    expect(read()).toBe(1);
  });
});

describe('a stop', () => {
  test('interrupts every cycle, says nothing, and ends the clock', async () => {
    behaviour = hang().behaviour;
    const id = addSource();
    addSource({ name: 'Home' });
    const collector = start();
    collector.request(id);
    await collector.stop();
    expect(calls.map(({ signal }) => signal.aborted)).toEqual([true, true]);
    collector.request(id);
    collector.start();
    await pass(HOUR);
    expect(read()).toBe(2);
    expect(logged).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('waits for the cycles to end', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    behaviour = () => promise;
    addSource();
    const collector = start();
    let stopped = false;
    const stopping = collector.stop().then(() => (stopped = true));
    await pass(MINUTE);
    expect(stopped).toBe(false);
    resolve();
    await stopping;
  });
});

test('the quota is that of the account of the source', async () => {
  const id = addSource({ run: { me: 'ann' } });
  const collector = start();
  await budgets.of('code.example.com', 'Ann').take('rest', 3);
  expect(collector.quota(id)).toMatchObject({ rest: { used: 3 }, graphql: { used: 0 } });
  expect(collector.quota('404')).toBeNull();
});
