import { createServer as createHttpServer } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ForgeError } from '../../../src/server/forges/connector.ts';
import { createHttp, TooHeavy, type Budget } from '../../../src/server/forges/http.ts';

const NOW = Date.UTC(2026, 0, 15, 12);
const RESET = NOW / 1000 + 1800;
const TOKEN = 'secret-token';
const HEADERS = { authorization: `Bearer ${TOKEN}` };
const REPOS = 'https://forge.example/api/v3/repos/acme/widget/actions/runs?page=2';
const GRAPHQL = 'https://forge.example/api/graphql';

type Answer = Response | Error | ((init: RequestInit) => Promise<Response>);

function setup(...answers: Answer[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const spent: string[] = [];
  const reports: unknown[][] = [];
  const controller = new AbortController();
  const budget: Budget = {
    take: async (kind, cost) => void spent.push(`${kind} ${cost}`),
    giveBack: (kind) => void spent.push(`${kind} back`),
    report: (...args) => void reports.push(args),
  };
  const fakeFetch = async (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    const answer = answers.shift();
    if (answer === undefined) throw new Error('one call too many');
    if (answer instanceof Error) throw answer;
    return typeof answer === 'function' ? answer(init) : answer;
  };
  const http = createHttp({
    fetch: fakeFetch,
    budget,
    signal: controller.signal,
    now: () => NOW,
  });
  return { http, budget, calls, spent, reports, controller };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const redirect = (location: string) => new Response(null, { status: 301, headers: { location } });

async function failure(promise: Promise<unknown>): Promise<ForgeError> {
  const error = await promise.then(
    () => expect.fail('it did not fail'),
    (thrown: unknown) => thrown
  );
  if (!(error instanceof ForgeError)) throw error;
  expect(`${error.message} ${error.stack}`).not.toContain(TOKEN);
  expect(error.message).not.toMatch(/forge\.example|acme|widget|private words/);
  return error;
}

test('what has not changed has no body, and costs nothing', async () => {
  const { http, spent } = setup(new Response(null, { status: 304, headers: { etag: 'W/"1"' } }));
  const { body, headers } = await http.get(REPOS, { ...HEADERS, 'if-none-match': 'W/"1"' });
  expect(body).toBeUndefined();
  expect(headers.get('etag')).toBe('W/"1"');
  expect(spent).toEqual(['rest 1', 'rest back']);
});

test('gives the parsed body and the headers', async () => {
  const { http, calls } = setup(json({ login: 'ann' }, 200, { 'x-test': 'yes' }));
  const { body, headers } = await http.get('https://forge.example/api/v3/user', HEADERS);
  expect(body).toEqual({ login: 'ann' });
  expect(headers.get('x-test')).toBe('yes');
  expect(calls[0]?.init).toMatchObject({ method: 'GET', redirect: 'manual', headers: HEADERS });
});

test('a query is the only thing it posts', async () => {
  const { http, calls } = setup(json({ data: { viewer: { login: 'ann' } } }));
  await http.query(GRAPHQL, 'query Me($a: Int) { viewer { login } }', { a: 1 }, HEADERS);
  expect(calls[0]?.init.method).toBe('POST');
  expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
    query: 'query Me($a: Int) { viewer { login } }',
    variables: { a: 1 },
  });
  await expect(http.query(GRAPHQL, 'mutation { x }', {}, HEADERS)).rejects.toThrow(/only queries/);
  expect(calls).toHaveLength(1);
});

describe('budget', () => {
  test('a forge clock behind ours still suspends calls for the indicated duration', async () => {
    const { http, reports } = setup(
      json({}, 403, {
        date: new Date(NOW - 3600_000).toUTCString(),
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(RESET - 3600),
      })
    );
    expect((await failure(http.get(REPOS, HEADERS))).resumeAt).toBe(RESET * 1000);
    expect(reports).toEqual([['rest', 0, RESET * 1000]]);
  });

  test('a search below an Enterprise base path uses the search allowance', async () => {
    const { http, spent } = setup(json({}));
    await http.get('https://forge.example/git/api/v3/search/issues', HEADERS);
    expect(spent).toEqual(['search 1']);
  });

  test('is taken before each call and told what is left after it', async () => {
    const left = { 'x-ratelimit-remaining': '4321', 'x-ratelimit-reset': String(RESET) };
    const { http, spent, reports } = setup(json([], 200, left), json({ data: {} }), json({}));
    await http.get(REPOS, HEADERS);
    await http.query(GRAPHQL, 'query A { viewer { login } }', {}, HEADERS);
    await http.get('https://api.forge.example/search/issues?q=is:issue', HEADERS);
    expect(spent).toEqual(['rest 1', 'graphql 1', 'search 1']);
    expect(reports).toEqual([['rest', 4321, RESET * 1000]]);
  });

  test('a repository named search is no search', async () => {
    const { http, spent } = setup(json({}));
    await http.get('https://forge.example/api/v3/repos/acme/search/issues', HEADERS);
    expect(spent).toEqual(['rest 1']);
  });

  test('waiting for it stops with the collection, and nothing is sent', async () => {
    const { http, budget, controller, calls } = setup();
    budget.take = () => new Promise(() => {});
    const reading = http.get(REPOS, HEADERS);
    const stopped = new Error('stopped');
    controller.abort(stopped);
    await expect(reading).rejects.toBe(stopped);
    expect(calls).toEqual([]);
  });
});

const wait = (seconds: number) => NOW + seconds * 1000;

describe('refusals', () => {
  test.each<[string, Response, string, number | null]>([
    ['a refused token', json({}, 401), 'unauthorized', null],
    [
      'no allowance left',
      json({}, 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(RESET) }),
      'rate_limited',
      RESET * 1000,
    ],
    [
      'no allowance left, said by 429',
      json({}, 429, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(RESET) }),
      'rate_limited',
      RESET * 1000,
    ],
    ['a delay', json({}, 429, { 'retry-after': '30' }), 'rate_limited', wait(30)],
    [
      'a delay said by 403',
      json({}, 403, { 'retry-after': '30', 'x-ratelimit-remaining': '12' }),
      'rate_limited',
      wait(30),
    ],
    [
      'a secondary limit, without a header',
      json({ message: 'You have exceeded a secondary rate limit.' }, 403),
      'rate_limited',
      wait(60),
    ],
    ['too many requests, without a header', json({}, 429), 'rate_limited', wait(60)],
    ['a right that is missing', json({ message: 'private words' }, 403), 'no_access', null],
    ['nothing there', json({ message: 'Not Found' }, 404), 'no_access', null],
    ['a search it does not take', json({ message: 'private words' }, 422), 'forge_error', null],
    ['a broken forge', json({ message: 'private words' }, 502), 'forge_error', null],
    ['a page instead of JSON', new Response('<p>private words</p>'), 'forge_error', null],
  ])('%s', async (_, answer, problem, resumeAt) => {
    const { http } = setup(answer);
    expect(await failure(http.get(REPOS, HEADERS))).toMatchObject({ problem, resumeAt });
  });

  test('GraphQL says it with a 200', async () => {
    const limited = { errors: [{ type: 'RATE_LIMITED', message: 'private words' }] };
    const secondary = { errors: [{ message: 'You have exceeded a secondary rate limit' }] };
    const { http } = setup(
      json(limited, 200, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(RESET) }),
      json(limited),
      json(secondary, 200, { 'retry-after': '30' })
    );
    const ask = () => failure(http.query(GRAPHQL, 'query A { viewer { login } }', {}, HEADERS));
    expect(await ask()).toMatchObject({ problem: 'rate_limited', resumeAt: RESET * 1000 });
    expect(await ask()).toMatchObject({ problem: 'rate_limited', resumeAt: wait(60) });
    expect(await ask()).toMatchObject({ problem: 'rate_limited', resumeAt: wait(30) });
  });

  test('says which call failed, and how', async () => {
    const { http } = setup(json({}, 502), json({}, 502));
    expect((await failure(http.get(REPOS, HEADERS))).message).toBe('runs: the forge answered 502');
    const query = http.query(GRAPHQL, 'query Items($ids: [ID!]!) { x }', {}, HEADERS);
    expect((await failure(query)).message).toBe('Items: the forge answered 502');
  });
});

describe('a query that asks too much', () => {
  const QUERY = 'query Items($ids: [ID!]!) { x }';
  const gaveUp = 'Something went wrong while executing your query. private words';
  const limit = { type: 'RESOURCE_LIMITS_EXCEEDED', message: 'private words' };

  test.each<[string, Response, string]>([
    ['502', json({}, 502), 'Items: the forge answered 502'],
    ['504', new Response('<p>private words</p>', { status: 504 }), 'Items: the forge answered 504'],
    [
      'resources spent, next to a part of the answer',
      json({ data: { nodes: [null] }, errors: [limit] }),
      'Items: the forge gave up on the query',
    ],
    [
      'a timeout told with a 200',
      json({ errors: [{ message: gaveUp }] }),
      'Items: the forge gave up on the query',
    ],
  ])('is told apart from a failure: %s', async (_, answer, message) => {
    const { http } = setup(answer);
    const error = await failure(http.query(GRAPHQL, QUERY, {}, HEADERS));
    expect(error).toBeInstanceOf(TooHeavy);
    expect(error).toMatchObject({ problem: 'forge_error', resumeAt: null, message });
  });

  test.each<[string, Response]>([
    ['500', json({}, 500)],
    ['503', json({}, 503)],
    ['a page instead of JSON', new Response('<p>private words</p>')],
  ])('which %s is not', async (_, answer) => {
    const { http } = setup(answer);
    const error = await failure(http.query(GRAPHQL, QUERY, {}, HEADERS));
    expect(error).not.toBeInstanceOf(TooHeavy);
  });

  test('nor an error that names its kind', async () => {
    const internal = { errors: [{ type: 'INTERNAL', message: gaveUp }] };
    const { http } = setup(json(internal));
    expect((await http.query(GRAPHQL, QUERY, {}, HEADERS)).body).toEqual(internal);
  });

  test('nor a reading in REST', async () => {
    const { http } = setup(json({}, 502));
    expect(await failure(http.get(REPOS, HEADERS))).not.toBeInstanceOf(TooHeavy);
  });
});

describe('network', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const hang = (init: RequestInit) =>
    new Promise<Response>((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    });

  test('a failed connection is unreachable, whatever the library quotes', async () => {
    const { http } = setup(new TypeError(`fetch failed: ${TOKEN} forge.example`));
    expect(await failure(http.get(REPOS, HEADERS))).toMatchObject({ problem: 'unreachable' });
  });

  test('so is an answer that takes more than 30 seconds', async () => {
    const { http } = setup(hang);
    const failed = failure(http.get(REPOS, HEADERS));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await failed).toMatchObject({ problem: 'unreachable', resumeAt: null });
  });

  test('and a body that stops halfway', async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"login":'));
        controller.error(new TypeError('terminated'));
      },
    });
    const { http } = setup(new Response(body));
    expect(await failure(http.get(REPOS, HEADERS))).toMatchObject({ problem: 'unreachable' });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('stopping the collection is no fault of the forge', async () => {
    const { http, controller } = setup(hang);
    const reading = http.get(REPOS, HEADERS);
    const stopped = new Error('stopped');
    const outcome = expect(reading).rejects.toBe(stopped);
    await vi.advanceTimersByTimeAsync(10);
    controller.abort(stopped);
    await outcome;
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the size of an answer', () => {
  const MB = 1024 * 1024;
  /** An answer of so many megabytes, and how many of them were asked for. */
  function long(megabytes: number) {
    const state = { given: 0, cancelled: false };
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (state.given === megabytes) return controller.close();
        const chunk = new Uint8Array(MB).fill(0x20);
        if (++state.given === megabytes) chunk.set([0x5b, 0x5d]); // []
        controller.enqueue(chunk);
      },
      cancel: () => void (state.cancelled = true),
    });
    return { state, answer: new Response(body) };
  }

  test('32 MB are read', async () => {
    const { http } = setup(long(32).answer);
    expect((await http.get(REPOS, HEADERS)).body).toEqual([]);
  });

  test('beyond, the reading stops there, and the forge is at fault', async () => {
    const { state, answer } = long(64);
    const { http } = setup(answer);
    const error = await failure(http.get(REPOS, HEADERS));
    expect(error).toMatchObject({ problem: 'forge_error', resumeAt: null });
    expect(error.message).toBe('runs: the answer is larger than 32 MB');
    expect(state.cancelled).toBe(true);
    expect(state.given).toBeLessThan(40);
  });

  test('the limit can be lowered, and is too heavy for a query only', async () => {
    const { budget, controller } = setup();
    const http = createHttp({
      fetch: async () => new Response(' '.repeat(MB)),
      budget,
      signal: controller.signal,
      now: () => NOW,
      maxMegabytes: 0.5,
    });
    const query = await failure(http.query(GRAPHQL, 'query A { x }', {}, HEADERS));
    expect(query).toBeInstanceOf(TooHeavy);
    expect(query.message).toBe('A: the answer is larger than 0.5 MB');
    const read = await failure(http.get(REPOS, HEADERS));
    expect(read).not.toBeInstanceOf(TooHeavy);
    expect(read.message).toBe('runs: the answer is larger than 0.5 MB');
  });

  test('it is what comes out of a compressed answer that counts', async () => {
    const small = gzipSync(Buffer.alloc(33 * MB, ' '));
    expect(small.length).toBeLessThan(MB);
    const server = createHttpServer((_, res) => {
      res.writeHead(200, { 'content-encoding': 'gzip' }).end(small);
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    const { budget, controller } = setup();
    const http = createHttp({ fetch, budget, signal: controller.signal, now: () => NOW });
    const error = await failure(http.get(`http://127.0.0.1:${port}/user`, HEADERS));
    server.closeAllConnections();
    server.close();
    expect(error.message).toBe('user: the answer is larger than 32 MB');
  });

  test('a letter cut in two by the network stays one', async () => {
    const bytes = new TextEncoder().encode('["é"]');
    const body = new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    });
    const { http } = setup(new Response(body));
    expect((await http.get(REPOS, HEADERS)).body).toEqual(['é']);
  });
});

test('a closed port is unreachable, with the real fetch', async () => {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  const { budget, controller } = setup();
  const http = createHttp({ fetch, budget, signal: controller.signal, now: () => NOW });
  const error = await failure(http.get(`http://127.0.0.1:${port}/user`, HEADERS));
  expect(error.problem).toBe('unreachable');
});

describe('redirections', () => {
  const HOME = 'https://forge.example/api/v3/repositories/1/actions/runs';

  test('are followed on the same origin, each one counted', async () => {
    const { http, calls, spent } = setup(redirect(HOME), redirect('/again'), json([1]));
    expect((await http.get(REPOS, HEADERS)).body).toEqual([1]);
    expect(calls.map((call) => call.url)).toEqual([REPOS, HOME, 'https://forge.example/again']);
    expect(spent).toHaveLength(3);
  });

  test('three at most', async () => {
    const { http, calls } = setup(...Array.from({ length: 4 }, () => redirect(HOME)));
    expect(await failure(http.get(REPOS, HEADERS))).toMatchObject({ problem: 'forge_error' });
    expect(calls).toHaveLength(4);
  });

  test.each([
    ['another host', 'https://elsewhere.example/api/v3/user'],
    ['another protocol', 'http://forge.example/api/v3/user'],
    ['another port', 'https://forge.example:8443/api/v3/user'],
    ['no address', 'https://'],
  ])('%s never gets the token', async (_, location) => {
    const { http, calls } = setup(redirect(location));
    expect(await failure(http.get(REPOS, HEADERS))).toMatchObject({ problem: 'forge_error' });
    expect(calls).toHaveLength(1);
  });
});
