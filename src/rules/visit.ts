import type { Visit } from '../shared/model.ts';

const VISIT_ENDS_AFTER = 30 * 60_000;

/** To call for each request I cause myself: an automatic refresh must not make the visit last. */
export function nextVisit(visit: Visit, now: number): Visit {
  const { reference, lastRequestAt } = visit;
  const ended = lastRequestAt !== null && now - lastRequestAt >= VISIT_ENDS_AFTER;
  return { reference: ended ? lastRequestAt : reference, lastRequestAt: now };
}
