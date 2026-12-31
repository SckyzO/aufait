/**
 * How much each account may ask of its forge. It is counted by account and not by token: that is how
 * a forge counts, and two sources of the same person share what they have.
 */
import type { Quota } from '../../shared/sources.ts';
import { ForgeError } from '../forges/connector.ts';
import type { Budget, CallKind } from '../forges/http.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A cycle that sleeps longer refreshes nothing: it had better stop, and say until when. */
const MAX_WAIT = MINUTE;

// A fifth of what GitHub allows for an hour, and a little less than its thirty searches a minute.
// `spared`: when the forge says that no more is left, the rest is for the other tools of the account.
const ALLOWED: Record<CallKind, { most: number; per: number; spared: number }> = {
  graphql: { most: 1000, per: HOUR, spared: 250 },
  rest: { most: 1000, per: HOUR, spared: 250 },
  search: { most: 25, per: MINUTE, spared: 0 },
};

/**
 * Ends with the reason of the signal as soon as it aborts, and leaves nothing on it: a whole cycle
 * waits on one signal.
 */
function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((done, stop) => {
    const wake = () => {
      signal?.removeEventListener('abort', give);
      done();
    };
    const timer = setTimeout(wake, ms).unref();
    const give = () => {
      clearTimeout(timer);
      stop(signal!.reason as Error);
    };
    signal?.addEventListener('abort', give, { once: true });
  });
}

export type AccountBudget = Budget & { used(): Quota };
export type Budgets = {
  /** `login`: empty as long as the forge has not said whose token it is. */
  of(host: string, login: string): AccountBudget;
};

export function createBudgets(now: () => number): Budgets {
  const budgets = new Map<string, AccountBudget>();
  return {
    of(host, login) {
      const key = `${host}/${login.toLowerCase()}`;
      const budget = budgets.get(key) ?? createBudget(now);
      budgets.set(key, budget);
      return budget;
    },
  };
}

function createBudget(now: () => number): AccountBudget {
  const spent: Record<CallKind, { at: number; cost: number }[]> = {
    graphql: [],
    rest: [],
    search: [],
  };
  const closedUntil: Record<CallKind, number> = { graphql: 0, rest: 0, search: 0 };

  function recent(kind: CallKind) {
    const start = now() - ALLOWED[kind].per;
    spent[kind] = spent[kind].filter(({ at }) => at > start);
    return spent[kind];
  }
  const sum = (kind: CallKind) => recent(kind).reduce((total, { cost }) => total + cost, 0);

  /** When a call fits, now included. */
  function opensAt(kind: CallKind, cost: number): number {
    const { most, per } = ALLOWED[kind];
    let excess = sum(kind) + cost - most;
    let at = Math.max(now(), closedUntil[kind]);
    for (const call of spent[kind]) {
      if (excess <= 0) break;
      excess -= call.cost;
      at = Math.max(at, call.at + per);
    }
    return at;
  }

  return {
    async take(kind, cost, signal) {
      // Again after each wait: another call may have taken the place.
      for (;;) {
        signal?.throwIfAborted();
        const at = opensAt(kind, cost);
        const wait = at - now();
        if (wait <= 0) break;
        if (wait > MAX_WAIT) {
          throw new ForgeError('rate_limited', at, `${kind}: the allowance is spent`);
        }
        await sleep(wait, signal);
      }
      spent[kind].push({ at: now(), cost });
    },
    giveBack(kind) {
      spent[kind].pop();
    },
    report(kind, remaining, resetAt) {
      if (remaining <= ALLOWED[kind].spared) {
        closedUntil[kind] = Math.max(closedUntil[kind], resetAt);
      }
    },
    used() {
      const hourly = (kind: 'graphql' | 'rest') => ({ used: sum(kind), limit: ALLOWED[kind].most });
      const [graphql, rest] = [hourly('graphql'), hourly('rest')];
      const last = [...spent.graphql, ...spent.rest].map(({ at }) => at + HOUR);
      const resetAt = last.reduce((a, b) => Math.max(a, b), now());
      return { graphql, rest, resetAt };
    },
  };
}
