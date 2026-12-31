/**
 * When each source is read. One clock for all of them, and what is stored says which are due: a
 * computer that wakes up, or a setting that changes, needs nothing of its own.
 */
import type { Quota } from '../../shared/sources.ts';
import { hostOf, type Source } from '../db/sources.ts';
import type { CollectDeps } from './context.ts';
import { runCycle } from './cycle.ts';

const MINUTE = 60_000;
const TICK = 15_000;

export function createCollector(deps: Omit<CollectDeps, 'signal'>, cycle = runCycle) {
  const { stores, budgets, now, log } = deps;
  const running = new Map<string, { abort: AbortController; done: Promise<void> }>();
  const asked = new Set<string>();
  const tried = new Set<string>(); // since the process started
  const failures = new Map<string, { count: number; at: number }>(); // in a row
  const removing = new Map<string, Promise<void>>();
  let clock: NodeJS.Timeout | undefined;
  let stopped = false;

  const find = (id: string) => stores.sources.all().find((source) => source.id === id);

  function dueAt({ id, problem, lastTryAt, lastSuccessAt, everyMinutes }: Source): number {
    const every = everyMinutes * MINUTE;
    const failed = failures.get(id);
    // A date in the future: the clock was set back, and would have it wait for as long.
    if (failed) {
      return failed.at > now() ? 0 : failed.at + Math.min(2 ** (failed.count - 1) * MINUTE, every);
    }
    if (problem !== null || lastTryAt === null || lastTryAt > now()) return 0;
    // The last cycle did not reach its end: what it left is read without waiting.
    if (!tried.has(id) && lastSuccessAt !== lastTryAt) return 0;
    return lastTryAt + every;
  }

  function startIfDue(source: Source): void {
    const { id, paused, resumeAt } = source;
    if (paused) asked.delete(id);
    if (paused || running.has(id) || removing.has(id) || (resumeAt ?? 0) > now()) return;
    if (asked.has(id) || now() >= dueAt(source)) start(id);
  }

  function tick(): void {
    if (stopped) return;
    try {
      for (const source of stores.sources.all()) startIfDue(source);
    } catch (error) {
      log.error('schedule_failed', { error });
    }
  }

  function start(id: string): void {
    asked.delete(id);
    tried.add(id);
    const abort = new AbortController();
    const done = run(id, abort.signal).finally(() => {
      running.delete(id);
      if (asked.has(id)) tick();
    });
    running.set(id, { abort, done });
  }

  /** One cycle. It never throws: nothing that goes wrong with a source stops the others. */
  async function run(id: string, signal: AbortSignal): Promise<void> {
    // Time spent waiting for the forge cannot serve as the delay after a failure.
    const failed = () => failures.set(id, { count: (failures.get(id)?.count ?? 0) + 1, at: now() });
    try {
      await cycle(id, { ...deps, signal });
      if ((find(id)?.problem ?? null) === null) failures.delete(id);
      else failed();
    } catch (error) {
      // Stopped on purpose: nothing went wrong.
      if (error === signal.reason) return;
      log.error('collection_crashed', { source: id, error });
      failed();
    }
  }

  return {
    start(): void {
      if (stopped || clock) return;
      clock = setInterval(tick, TICK);
      tick();
    },
    /** At once, or right after the cycle that is running: what it reads may be out of date. */
    request(id: string): void {
      asked.add(id);
      tick();
    },
    /**
     * With an id, to remove the source: whoever removes it right after the wait is sure that no
     * cycle starts in between. Without one, for good.
     */
    stop(id?: string): Promise<void> {
      if (id === undefined) {
        stopped = true;
        clearInterval(clock);
        for (const { abort } of running.values()) abort.abort();
        return Promise.all([...running.values()].map(({ done }) => done)).then(() => undefined);
      }
      // Two erases (or an erase and a removal) can wait for the same cycle. Chain their waits so
      // the first caller runs with the source still held for the next one.
      const current = running.get(id);
      const wait = removing.get(id) ?? current?.done ?? Promise.resolve();
      const done = wait.then(() => {
        // What was asked of it, before or during the wait, goes with it.
        asked.delete(id);
        // If removal fails, the stored dates decide whether to retry an interrupted cycle.
        tried.delete(id);
        failures.delete(id);
        if (removing.get(id) === done) removing.delete(id);
      });
      removing.set(id, done);
      current?.abort.abort();
      return done;
    },
    quota(id: string): Quota | null {
      const source = find(id);
      if (!source) return null;
      return budgets.of(hostOf(source.baseUrl), source.me ?? '').used();
    },
  };
}
export type Collector = ReturnType<typeof createCollector>;
