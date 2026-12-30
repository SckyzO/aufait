/**
 * Tells a service outside that all is well. The dashboard cannot say that it has stopped: that
 * service does, when the calls no longer come. The address it is given is a secret.
 */
import { isLate } from '../rules/view.ts';
import type { HeartbeatTry } from '../shared/api.ts';
import type { Snapshot } from '../shared/model.ts';
import type { Stores } from './db/stores.ts';
import type { Logger } from './log.ts';

const EVERY = 5 * 60_000;
const TIMEOUT = 10_000;

export async function callHeartbeat(url: string, signal?: AbortSignal): Promise<HeartbeatTry> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), TIMEOUT);
  try {
    const response = await fetch(url, {
      signal: signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal,
    });
    // Nothing of the answer is wanted.
    await response.body?.cancel();
    return response.ok ? { ok: true } : { ok: false, reason: 'refused', status: response.status };
  } catch {
    // Not a word of the error: it quotes the address.
    return { ok: false, reason: 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

/** Calls only while no active source is late: the service and the banner then say the same. */
export function startHeartbeat(deps: {
  stores: Stores;
  snapshot: () => Snapshot;
  now: () => number;
  log: Logger;
  demo: boolean;
}): { stop(): void } {
  const { stores, snapshot, now, log } = deps;
  // Its sources are made up: they say nothing of the health of anything.
  if (deps.demo) return { stop() {} };
  const stopping = new AbortController();

  async function beat(): Promise<void> {
    const { heartbeatUrl, lateMinutes } = stores.settings.get().alerts;
    if (heartbeatUrl === '') return;
    const active = snapshot().sources.filter(({ paused }) => !paused);
    if (active.length === 0 || active.some((source) => isLate(source, now(), lateMinutes))) return;
    const answer = await callHeartbeat(heartbeatUrl, stopping.signal);
    if (answer.ok || stopping.signal.aborted) return;
    log.warn('heartbeat_failed', { reason: answer.reason, status: answer.status ?? null });
  }

  const check = () =>
    void beat().catch((error: unknown) => log.error('heartbeat_check_failed', { error }));
  check();
  const clock = setInterval(check, EVERY);
  return {
    stop() {
      clearInterval(clock);
      stopping.abort();
    },
  };
}
