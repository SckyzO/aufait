import { isIPv6 } from 'node:net';

const FREE_ATTEMPTS = 5;
const FIRST_DELAY_MS = 30_000;
const MAX_DELAY_MS = 15 * 60_000;
// Longer than the longest delay: waiting for it must not give free attempts back.
const FORGET_AFTER_MS = 60 * 60_000;

/** Counts the attempts of each address, and makes it wait longer and longer. */
export function createThrottle(maxAddresses = 10_000) {
  // From the oldest attempt to the latest.
  const attempts = new Map<string, { count: number; at: number }>();

  function find(key: string, now: number) {
    const entry = attempts.get(key);
    return entry && now - entry.at < FORGET_AFTER_MS ? entry : undefined;
  }

  return {
    /** How long the address must wait before its next attempt, in milliseconds. */
    wait(address: string, now: number): number {
      const entry = find(networkOf(address), now);
      if (!entry || entry.count < FREE_ATTEMPTS) return 0;
      const delay = Math.min(FIRST_DELAY_MS * 2 ** (entry.count - FREE_ATTEMPTS), MAX_DELAY_MS);
      return Math.max(0, entry.at + delay - now);
    },
    /**
     * To call before checking the secret, not after: checking takes time, and a
     * burst would be let through before its first failure counts.
     */
    count(address: string, now: number): void {
      const key = networkOf(address);
      const count = (find(key, now)?.count ?? 0) + 1;
      attempts.delete(key);
      attempts.set(key, { count, at: now });
      // Whoever has that many addresses is not slowed down by counting them.
      const [oldest] = attempts.keys();
      if (attempts.size > maxAddresses && oldest !== undefined) attempts.delete(oldest);
    },
    clear(address: string): void {
      attempts.delete(networkOf(address));
    },
  };
}

/** The same address, without the prefix Node gives IPv4 clients of an IPv6 socket. */
export function plainAddress(address: string): string {
  return address.replace(/^::ffff:(?=[\d.]+$)/i, '');
}

// An IPv6 client picks its address among the 2^64 of its network: count those as one.
function networkOf(address: string): string {
  const plain = plainAddress(address);
  if (!isIPv6(plain)) return plain;
  const [head = '', tail] = plain.split('::');
  const start = head ? head.split(':') : [];
  const end = tail ? tail.split(':') : [];
  const zeros = tail === undefined ? 0 : 8 - start.length - end.length;
  return [...start, ...Array<string>(zeros).fill('0'), ...end].slice(0, 4).join(':');
}

/**
 * Runs one task at a time. Each hash takes 128 MB: a few sign-ins at once would
 * otherwise bring the container down, whatever addresses they come from.
 */
export function createGate(capacity = 4) {
  let pending = 0;
  let last: Promise<unknown> = Promise.resolve();
  return {
    /** Whether the running task and those that wait leave no room for another. */
    full: (): boolean => pending >= capacity,
    run<T>(task: () => Promise<T>): Promise<T> {
      pending++;
      const result = last.then(task).finally(() => pending--);
      last = result.catch(() => {});
      return result;
    },
  };
}
