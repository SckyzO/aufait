/**
 * The only place that calls a forge. It reads, waits for the allowance, and turns every way of
 * failing into a ForgeError. Its messages end up in the log: they name the call and the status, never
 * the address, the answer nor what a library quotes.
 */
import { ForgeError, type Http, type HttpResponse } from './connector.ts';

export type CallKind = 'graphql' | 'rest' | 'search';
/** What may be asked of a forge. `take` waits until the call is allowed. */
export type Budget = {
  take(kind: CallKind, cost: number, signal?: AbortSignal): Promise<void>;
  giveBack(kind: CallKind): void; // the last call, which the forge does not count
  report(kind: CallKind, remaining: number, resetAt: number): void;
};

type Call = { kind: CallKind; name: string; init: { method: string; body?: string } };

const TIMEOUT = 30_000;
const PAUSE = 60_000; // what GitHub asks for when it limits without saying until when
const MAX_REDIRECTS = 3;
const MAX_MEGABYTES = 32;
const SECONDARY = /secondary rate limit/i;

export function createHttp(deps: {
  fetch: typeof fetch;
  budget: Budget;
  signal: AbortSignal;
  now: () => number;
}): Http & { clockOffset(): number } {
  const { budget, signal, now } = deps;
  let offset = 0;

  function resetAt(headers: Headers): number | null {
    const reset = numberIn(headers, 'x-ratelimit-reset');
    if (reset === null) return null;
    return reset * 1000 - offset;
  }

  async function call({ kind, name, init }: Call, address: string, headers: HeadersInit) {
    let url = address;
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      signal.throwIfAborted();
      await unlessAborted(budget.take(kind, 1, signal), signal);
      const response = await send(name, url, { ...init, headers, redirect: 'manual' });
      const date = Date.parse(response.headers.get('date') ?? '');
      if (Number.isFinite(date)) offset = date - now();
      const remaining = numberIn(response.headers, 'x-ratelimit-remaining');
      const reset = resetAt(response.headers);
      if (remaining !== null && reset !== null) budget.report(kind, remaining, reset);

      if (response.status === 304) budget.giveBack(kind);
      const location = response.headers.get('location');
      if (response.status < 300 || response.status > 399 || location === null) {
        return read(name, response);
      }
      // The token goes with the request: only to where it was meant for.
      const next = URL.parse(location, url);
      if (next === null || next.origin !== new URL(url).origin) {
        throw new ForgeError('forge_error', null, `${name}: redirected to another address`);
      }
      url = next.href;
    }
    throw new ForgeError('forge_error', null, `${name}: redirected too many times`);
  }

  /** The whole answer: a body that stops halfway is a failed call, like no answer at all. */
  async function send(name: string, url: string, init: RequestInit) {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), TIMEOUT);
    try {
      const response = await deps.fetch(url, {
        ...init,
        signal: AbortSignal.any([signal, timeout.signal]),
      });
      const text = await textOf(name, response);
      return { status: response.status, headers: response.headers, text };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ForgeError) throw error;
      const reason = timeout.signal.aborted ? 'no answer in time' : 'the connection failed';
      throw new ForgeError('unreachable', null, `${name}: ${reason}`);
    } finally {
      clearTimeout(timer);
    }
  }

  function read(
    name: string,
    { status, headers, text }: { status: number; headers: Headers; text: string }
  ): HttpResponse {
    const answered = `${name}: the forge answered ${status}`;
    if (status === 401) throw new ForgeError('unauthorized', null, answered);
    if (status === 429 || (status === 403 && isLimit(headers, text))) throw limited(name, headers);
    // The token is accepted, and does not go that far.
    if (status === 403 || status === 404) throw new ForgeError('no_access', null, answered);
    if (status === 304) return { body: undefined, headers };
    if (status !== 200) throw new ForgeError('forge_error', null, answered);
    try {
      return { body: JSON.parse(text), headers };
    } catch {
      throw new ForgeError('forge_error', null, `${name}: the answer is not JSON`);
    }
  }

  function limited(name: string, headers: Headers): ForgeError {
    const delay = numberIn(headers, 'retry-after');
    const reset = resetAt(headers);
    const spent = numberIn(headers, 'x-ratelimit-remaining') === 0;
    let resumeAt = now() + PAUSE;
    if (delay !== null) resumeAt = now() + delay * 1000;
    else if (spent && reset !== null) resumeAt = reset;
    return new ForgeError('rate_limited', resumeAt, `${name}: too many calls`);
  }

  return {
    clockOffset: () => offset,
    async get(url, headers) {
      const { pathname } = new URL(url);
      const kind = /(^|\/api\/v\d+)\/search\//.test(pathname) ? 'search' : 'rest';
      // The end of the path says what is read. The rest of it names a repository.
      const name = pathname.slice(pathname.lastIndexOf('/') + 1);
      return call({ kind, name, init: { method: 'GET' } }, url, headers);
    },
    async query(url, document, variables, headers) {
      const name = /^query (\w+)/.exec(document)?.[1];
      if (name === undefined) throw new Error('only queries that have a name are sent');
      const init = { method: 'POST', body: JSON.stringify({ query: document, variables }) };
      const response = await call({ kind: 'graphql', name, init }, url, headers);
      // GraphQL also refuses with a 200.
      if (limitedByGraphql(response.body)) throw limited(name, response.headers);
      return response;
    },
  };
}

/**
 * Counted as it comes out, since a small compressed answer can hold more than the memory. Leaving the
 * loop closes the connection.
 */
async function textOf(name: string, { body }: Response): Promise<string> {
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for await (const chunk of body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_MEGABYTES * 1024 * 1024) {
      const message = `${name}: the answer is larger than ${MAX_MEGABYTES} MB`;
      throw new ForgeError('forge_error', null, message);
    }
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

function numberIn(headers: Headers, name: string): number | null {
  const value = headers.get(name);
  return value !== null && /^\d+$/.test(value) ? Number(value) : null;
}

function isLimit(headers: Headers, text: string): boolean {
  const spent = numberIn(headers, 'x-ratelimit-remaining') === 0;
  return spent || headers.has('retry-after') || SECONDARY.test(text);
}

function limitedByGraphql(body: unknown): boolean {
  const { errors } = (body ?? {}) as { errors?: { type?: unknown; message?: unknown }[] };
  if (!Array.isArray(errors)) return false;
  return errors.some((e) => e?.type === 'RATE_LIMITED' || SECONDARY.test(String(e?.message)));
}

/** A budget can make a call wait for an hour: stopping must not. */
async function unlessAborted(waiting: Promise<void>, signal: AbortSignal): Promise<void> {
  const { promise, reject } = Promise.withResolvers<never>();
  const abort = () => reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    await Promise.race([waiting, promise]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
