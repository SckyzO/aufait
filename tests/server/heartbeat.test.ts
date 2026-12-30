import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { openDatabase } from '../../src/server/db/database.ts';
import { createStores, type Stores } from '../../src/server/db/stores.ts';
import { startHeartbeat } from '../../src/server/heartbeat.ts';
import { createLogger } from '../../src/server/log.ts';
import type { HeartbeatTry, Overview } from '../../src/shared/api.ts';
import type { Snapshot, SourceStatus } from '../../src/shared/model.ts';
import { produced, startApi } from './api-harness.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const NOW = Date.UTC(2026, 0, 15, 12);
const URL_A = 'https://beat.example.com/ping/8f3a-secret';
const URL_B = 'https://other.example.net/up?token=b7-secret';
const SECRETS = /beat\.example|other\.example|8f3a|b7-secret|\/ping\//;

const status = (fields: Partial<SourceStatus> = {}): SourceStatus => ({
  id: '1',
  name: 'Work',
  kind: 'github',
  paused: false,
  lastSuccessAt: Date.now(),
  unreadableRepos: 0,
  problem: null,
  progress: null,
  token: { expiresAt: null, expiry: 'ok', approval: false, replacement: null },
  ...fields,
});

describe('the beat', () => {
  let stores: Stores;
  let sources: () => SourceStatus[];
  let logged: string[];
  const called: { url: string; signal: AbortSignal }[] = [];
  const fetched = vi.fn<(url: string, init: { signal: AbortSignal }) => Promise<Response>>();

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    const db = openDatabase(':memory:');
    onTestFinished(() => db.close());
    stores = createStores(db);
    stores.settings.patch({ alerts: { heartbeatUrl: URL_A } });
    sources = () => [status()];
    logged = [];
    called.length = 0;
    fetched.mockImplementation(async (url, { signal }) => {
      called.push({ url, signal });
      return new Response('OK');
    });
    vi.stubGlobal('fetch', fetched);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    expect(logged.join('\n')).not.toMatch(SECRETS);
  });

  function start(demo = false) {
    const heartbeat = startHeartbeat({
      demo,
      stores,
      snapshot: () => ({ sources: sources() }) as Snapshot,
      now: () => Date.now(),
      log: createLogger('debug', (line) => void logged.push(line)),
    });
    onTestFinished(() => heartbeat.stop());
    return heartbeat;
  }
  const pass = (time: number) => vi.advanceTimersByTimeAsync(time);
  const events = () => logged.map((line) => JSON.parse(line));

  test('at the start, then every five minutes, at the address of the moment', async () => {
    start();
    await pass(0);
    expect(called.map(({ url }) => url)).toEqual([URL_A]);
    await pass(5 * MINUTE - SECOND);
    expect(called).toHaveLength(1);
    stores.settings.patch({ alerts: { heartbeatUrl: URL_B } });
    await pass(SECOND);
    expect(called.map(({ url }) => url)).toEqual([URL_A, URL_B]);
    stores.settings.patch({ alerts: { heartbeatUrl: '' } });
    await pass(10 * MINUTE);
    expect(called).toHaveLength(2);
    expect(logged).toEqual([]);
  });

  test('never in a demonstration', async () => {
    start(true);
    await pass(10 * MINUTE);
    expect(called).toEqual([]);
  });

  test.each<[string, () => SourceStatus[]]>([
    ['one has not succeeded for too long', () => [status({ lastSuccessAt: NOW - 121 * MINUTE })]],
    ['one collects for the first time', () => [status({ lastSuccessAt: null })]],
    ['the token of one is refused', () => [status(), status({ problem: 'unauthorized' })]],
  ])('not while %s', async (_, given) => {
    sources = given;
    start();
    await pass(0);
    expect(called).toEqual([]);
  });

  test('whatever a paused source says', async () => {
    sources = () => [status(), status({ id: '2', paused: true, problem: 'unauthorized' })];
    start();
    await pass(0);
    expect(called).toHaveLength(1);
  });

  test('a known expiry stops the beat between collections until the token works again', async () => {
    const expiresAt = NOW + 5 * MINUTE;
    sources = () => [
      status(),
      status({
        id: '2',
        lastSuccessAt: NOW,
        token: {
          ...status().token,
          expiresAt,
          expiry: Date.now() < expiresAt ? 'soon' : 'expired',
        },
      }),
    ];
    start();
    await pass(0);
    expect(called).toHaveLength(1);
    await pass(5 * MINUTE);
    expect(called).toHaveLength(1);
    sources = () => [status(), status({ id: '2' })];
    await pass(5 * MINUTE);
    expect(called).toHaveLength(2);
  });

  test('pausing or removing the last late source clears the external alarm', async () => {
    sources = () => [status({ problem: 'unauthorized' })];
    start();
    await pass(0);
    expect(called).toHaveLength(0);
    sources = () => [status({ paused: true, problem: 'unauthorized' })];
    await pass(5 * MINUTE);
    expect(called).toHaveLength(1);
    sources = () => [];
    await pass(5 * MINUTE);
    expect(called).toHaveLength(2);
  });

  test('again once nothing is late', async () => {
    let lastSuccessAt = NOW - 180 * MINUTE;
    sources = () => [status({ lastSuccessAt })];
    start();
    await pass(0);
    lastSuccessAt = NOW;
    await pass(5 * MINUTE);
    expect(called).toHaveLength(1);
  });

  test('late as the settings say', async () => {
    sources = () => [status({ lastSuccessAt: NOW - 30 * MINUTE })];
    stores.settings.patch({ alerts: { lateMinutes: 15 } });
    start();
    await pass(0);
    expect(called).toEqual([]);
    stores.settings.patch({ alerts: { lateMinutes: 60 } });
    await pass(5 * MINUTE);
    expect(called).toHaveLength(1);
  });

  test('gives up after ten seconds', async () => {
    fetched.mockImplementation((url, { signal }) => {
      called.push({ url, signal });
      const { promise, reject } = Promise.withResolvers<Response>();
      signal.addEventListener('abort', () => reject(new Error(`timeout of ${url}`)));
      return promise;
    });
    start();
    await pass(10 * SECOND - 1);
    expect(called[0]!.signal.aborted).toBe(false);
    await pass(1);
    expect(called[0]!.signal.aborted).toBe(true);
    expect(events()).toMatchObject([
      { level: 'warn', event: 'heartbeat_failed', reason: 'unreachable' },
    ]);
  });

  test('drops the answer', async () => {
    const answer = new Response('a long page');
    const cancel = vi.spyOn(answer.body!, 'cancel');
    fetched.mockResolvedValueOnce(answer);
    start();
    await pass(0);
    expect(cancel).toHaveBeenCalled();
  });

  test('says that a call failed, and neither where nor what was quoted', async () => {
    fetched.mockRejectedValueOnce(
      new TypeError(`Failed to fetch ${URL_A}`, {
        cause: new Error('getaddrinfo ENOTFOUND beat.example.com'),
      })
    );
    fetched.mockResolvedValueOnce(new Response(`no check at ${URL_A}`, { status: 500 }));
    start();
    await pass(5 * MINUTE);
    expect(events()).toMatchObject([
      { event: 'heartbeat_failed', reason: 'unreachable', status: null },
      { event: 'heartbeat_failed', reason: 'refused', status: 500 },
    ]);
  });

  test('goes on after a check that breaks', async () => {
    let broken = true;
    sources = () => {
      if (broken) throw new Error('disk I/O error');
      return [status()];
    };
    start();
    await pass(0);
    expect(events()).toMatchObject([{ level: 'error', event: 'heartbeat_check_failed' }]);
    broken = false;
    await pass(5 * MINUTE);
    expect(called).toHaveLength(1);
  });

  test('stops, with the call it was making, without a word', async () => {
    fetched.mockImplementation((url, { signal }) => {
      called.push({ url, signal });
      const { promise, reject } = Promise.withResolvers<Response>();
      signal.addEventListener('abort', () => reject(signal.reason));
      return promise;
    });
    const heartbeat = start();
    await pass(SECOND);
    heartbeat.stop();
    await pass(10 * MINUTE);
    expect(called).toHaveLength(1);
    expect(called[0]!.signal.aborted).toBe(true);
    expect(logged).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

/** A service that is told the dashboard is alive. */
async function startService() {
  const paths: string[] = [];
  let code = 200;
  const server = createServer((request, response) => {
    paths.push(request.url!);
    response.writeHead(code).end('OK');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const close = async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise((done) => server.close(done));
  };
  onTestFinished(close);
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}/ping/8f3a-secret`;
  return { url, host: `127.0.0.1:${port}`, paths, answer: (next: number) => (code = next), close };
}

describe('the button that tries it', () => {
  test('calls the stored address, whatever the sources say, and never names it', async () => {
    const service = await startService();
    const { send, stores } = await startApi();
    stores.settings.patch({ alerts: { heartbeatUrl: service.url } });
    produced.length = 0;
    const tried = () => send<HeartbeatTry>('POST', '/api/heartbeat/try', {});

    expect(await tried()).toEqual({ status: 200, body: { ok: true } });
    service.answer(500);
    expect((await tried()).body).toEqual({ ok: false, reason: 'refused', status: 500 });
    expect(service.paths).toEqual(['/ping/8f3a-secret', '/ping/8f3a-secret']);
    await service.close();
    expect((await tried()).body).toEqual({ ok: false, reason: 'unreachable' });
    expect(produced.join('\n')).not.toContain(service.host);
    expect(produced.join('\n')).not.toContain('8f3a');
  });

  test('has nothing to call without an address', async () => {
    const { send } = await startApi();
    const answer = await send('POST', '/api/heartbeat/try', {});
    expect(answer).toEqual({ status: 404, body: { error: 'not_found' } });
  });

  test('calls nothing in a demonstration', async () => {
    const service = await startService();
    const { send, stores } = await startApi({ demo: '1' });
    stores.settings.patch({ alerts: { heartbeatUrl: service.url } });
    const answer = await send('POST', '/api/heartbeat/try', {});
    expect(answer).toEqual({ status: 403, body: { error: 'demo' } });
    expect(service.paths).toEqual([]);
  });

  test('is for who is signed in', async () => {
    const { send } = await startApi({ signedIn: false });
    expect((await send('POST', '/api/heartbeat/try', {})).status).toBe(401);
  });
});

test('the banner is late as the settings say', async () => {
  const { send, stores, add } = await startApi();
  const { id } = await add();
  // The clock of the harness is NOW.
  stores.sources.saveRun(id, { lastSuccessAt: NOW - 30 * MINUTE });
  const late = async () => (await send<Overview>('GET', '/api/overview')).body.sources[0]!.late;
  stores.settings.patch({ alerts: { lateMinutes: 60 } });
  expect(await late()).toBe(false);
  stores.settings.patch({ alerts: { lateMinutes: 15 } });
  expect(await late()).toBe(true);
});
