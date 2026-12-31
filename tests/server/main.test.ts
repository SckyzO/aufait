import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { createServer as createHttpServer, request } from 'node:http';
import { type AddressInfo, connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, onTestFinished, test } from 'vitest';
import type { Overview } from '../../src/shared/api.ts';
import type { SourceTest, SourceView } from '../../src/shared/sources.ts';
import { startFakeForge } from '../fake-forge/server.ts';
import { DAY, item, repo, TOKEN, token, world } from '../fake-forge/world.ts';

const MAIN = join(import.meta.dirname, '../../src/server/main.ts');

let dir: string;
let running: ChildProcess[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aufait-'));
  running = [];
});
afterEach(() => {
  for (const child of running) child.kill('SIGKILL');
  chmodSync(dir, 0o755);
  rmSync(dir, { recursive: true });
});

async function freePort(): Promise<number> {
  const server = createServer().listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

async function launch(env: Record<string, string> = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, [MAIN], {
    env: { PORT: String(port), DATA_DIR: dir, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  running.push(child);
  const output = { stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => (output.stdout += chunk));
  child.stderr.on('data', (chunk) => (output.stderr += chunk));
  const closed = once(child, 'close').then(([code]) => code as number | null);
  return { child, closed, output, port, url: `http://127.0.0.1:${port}` };
}

async function launchReady(env?: Record<string, string>) {
  const server = await launch(env);
  await expect
    .poll(
      () =>
        fetch(`${server.url}/healthz`).then(
          (res) => res.status,
          () => 0
        ),
      {
        timeout: 10_000,
      }
    )
    .toBe(200);
  return server;
}

/** A request whose body never comes. */
async function startSlowRequest(port: number) {
  const slow = connect(port, '127.0.0.1');
  slow.on('error', () => {});
  await once(slow, 'connect');
  slow.write('POST /api/login HTTP/1.1\r\nHost: localhost\r\nExpect: 100-continue\r\n');
  slow.write('Content-Type: application/json\r\nContent-Length: 99\r\n\r\n');
  // The server answers this once it has taken the request in charge.
  await once(slow, 'data');
  return slow;
}

const events = (stdout: string) =>
  stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));

const send = (method: string, url: string, body: unknown, headers = {}) =>
  fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const post = (url: string, body: unknown) => send('POST', url, body);

test('installs with the code of the log, stops cleanly, and no longer needs it', async () => {
  // The quietest level: the code must be readable all the same.
  const first = await launchReady({ LOG_LEVEL: 'error' });
  const written = events(first.output.stdout).filter(({ event }) => event === 'setup_code');
  expect(written).toHaveLength(1);
  const { code } = written[0];
  expect(code).toMatch(/^[A-Z2-9]{8}$/);
  const password = 'a long enough password';
  const setup = await post(`${first.url}/api/setup`, { code, password, language: 'fr' });
  expect(setup.status).toBe(204);
  first.child.kill('SIGTERM');
  expect(await first.closed).toBe(0);
  expect(first.output.stderr).toBe('');

  const second = await launchReady();
  expect(events(second.output.stdout)).toMatchObject([
    { event: 'key_in_data_dir' },
    { event: 'started', port: second.port },
  ]);
  expect((await post(`${second.url}/api/login`, { password })).status).toBe(204);
}, 30_000);

test('only its owner can read what it writes', async () => {
  await launchReady();
  const modes = Object.fromEntries(
    readdirSync(dir).map((name) => [name, statSync(join(dir, name)).mode & 0o777])
  );
  expect(modes).toEqual({
    'aufait.db': 0o600,
    'aufait.db-shm': 0o600,
    'aufait.db-wal': 0o600,
    'aufait.key': 0o600,
  });
}, 20_000);

test('a client that never finishes its request does not hold up the stop', async () => {
  const { child, closed, port } = await launchReady();
  const slow = await startSlowRequest(port);
  const disconnected = new Promise<void>((done) => slow.once('close', () => done()));
  child.kill('SIGTERM');
  expect(await closed).toBe(0);
  await disconnected;
}, 30_000);

// Docker sends SIGTERM and Ctrl+C sends SIGINT. Whoever finds the first one slow
// sends another, of either kind.
test.each(['SIGTERM', 'SIGINT'] as const)(
  '%s stops cleanly, whatever signal follows',
  async (signal) => {
    const { child, closed, port, output } = await launchReady();
    const slow = await startSlowRequest(port);
    child.kill(signal);
    // It no longer listens: the first signal has been handled.
    await expect
      .poll(() =>
        fetch(`http://127.0.0.1:${port}/healthz`).then(
          () => 'open',
          () => 'closed'
        )
      )
      .toBe('closed');
    child.kill('SIGTERM');
    child.kill('SIGINT');
    expect(await closed).toBe(0);
    expect(output.stderr).toBe('');
    slow.destroy();
  },
  30_000
);

test('limits by the address of the connection', async () => {
  const { url, output } = await launchReady();
  expect((await post(`${url}/api/login`, { password: 'wrong' })).status).toBe(401);
  await expect
    .poll(() => events(output.stdout).filter(({ event }) => event === 'login_failed'))
    .toMatchObject([{ address: '127.0.0.1' }]);
}, 20_000);

// A client may send the header too, and some proxies add theirs on a line of its own.
test('behind a declared proxy, limits by the client that the last header names', async () => {
  const { port, output } = await launchReady({ TRUSTED_PROXIES: '127.0.0.1' });
  const req = request({ port, host: '127.0.0.1', path: '/api/login', method: 'POST' });
  req.setHeader('Content-Type', 'application/json');
  req.setHeader('X-Forwarded-For', ['192.0.2.66', '198.51.100.7']);
  req.end('{"password":"wrong"}');
  const [res] = await once(req, 'response');
  expect(res.statusCode).toBe(401);
  await expect
    .poll(() => events(output.stdout).filter(({ event }) => event === 'login_failed'))
    .toMatchObject([{ address: '198.51.100.7' }]);
}, 20_000);

test('a wrong variable stops the start with its message alone', async () => {
  const { closed, output } = await launch({ LOG_LEVEL: 'loud' });
  expect(await closed).toBe(1);
  expect(output).toEqual({
    stdout: '',
    stderr: 'LOG_LEVEL must be debug, info, warn, error, not "loud"\n',
  });
}, 20_000);

test('so does a data directory it cannot write to', async () => {
  chmodSync(dir, 0o555);
  const { closed, output } = await launch();
  expect(await closed).toBe(1);
  expect(output.stdout).toBe('');
  expect(output.stderr).toMatch(/^Cannot write to the data directory .* chown .*\n$/);
}, 20_000);

// The worst mistake would be DEMO=1 on a real instance: it must show nothing of it.
test('a demonstration opens nothing real, writes nowhere, and starts again from zero', async () => {
  const real = await launchReady();
  real.child.kill('SIGTERM');
  expect(await real.closed).toBe(0);
  const files = () => readdirSync(dir).map((name) => [name, readFileSync(join(dir, name), 'hex')]);
  const before = files();
  expect(before.map(([name]) => name)).toContain('aufait.db');

  const read = async (url: string) => (await fetch(`${url}/api/settings`)).json();
  const first = await launchReady({ DEMO: '1' });
  const beforeRead = Date.now();
  const overview = await (await fetch(`${first.url}/api/overview`)).json();
  expect(overview).toMatchObject({ demo: true, boxes: { todo: { count: 12 } } });
  expect(overview.now).toBeGreaterThanOrEqual(beforeRead);
  expect(overview.now).toBeLessThanOrEqual(Date.now());
  const defaults = await read(first.url);
  const res = await fetch(`${first.url}/api/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: '{"general":{"weeks":26}}',
  });
  expect(res.status).toBe(200);
  expect((await read(first.url)).general.weeks).toBe(26);
  first.child.kill('SIGTERM');
  expect(await first.closed).toBe(0);
  expect(first.output.stderr).toBe('');
  expect(events(first.output.stdout).map(({ event }) => event)).toEqual(['started']);
  expect(files()).toEqual(before);

  const second = await launchReady({ DEMO: '1' });
  expect(await read(second.url)).toEqual(defaults);
}, 40_000);

test('a demonstration needs no data directory', async () => {
  const missing = join(dir, 'missing');
  const { url } = await launchReady({ DEMO: 'late', DATA_DIR: missing });
  expect((await fetch(`${url}/api/inbox`)).status).toBe(200);
  expect(existsSync(missing)).toBe(false);
}, 20_000);

test('a real instance has no data yet, and still asks to sign in', async () => {
  const { url } = await launchReady({ DEMO: 'off' });
  expect((await fetch(`${url}/api/overview`)).status).toBe(401);
  const session = await (await fetch(`${url}/api/session`)).json();
  expect(session).toEqual({ state: 'setup', demo: false, mode: 'password' });
}, 20_000);

// Whoever comes from this address is signed in.
const PROXY = { AUTH_PROXY_HEADER: 'Remote-User', AUTH_PROXY_FROM: '127.0.0.1' };
const signedIn = { 'Remote-User': 'ann' };

async function startForge() {
  // The real process uses today's date. A fixed expiry would eventually stop its heartbeat.
  const tokens = { [TOKEN]: token({ expiresAt: null }) };
  const forge = await startFakeForge(world({ tokens, repos: [repo(1), repo(2)] }));
  onTestFinished(() => forge.close());
  const access = { kind: 'github', baseUrl: forge.url, token: TOKEN };
  const owners = [{ login: 'acme', mode: 'all' }];
  const added = { ...access, name: 'Work', publicUrl: forge.url, owners, everyMinutes: 10 };
  return { forge, access, added };
}

test('a source is added, and starts again with another secret, to have its token pasted again', async () => {
  const { added } = await startForge();
  const first = await launchReady({ ...PROXY, APP_SECRET: 'a'.repeat(32), LOG_LEVEL: 'debug' });
  const answer = await send('POST', `${first.url}/api/sources`, added, signedIn);
  expect(answer.status).toBe(201);
  const { id, name } = (await answer.json()) as SourceView;
  first.child.kill('SIGTERM');
  expect(await first.closed).toBe(0);

  const second = await launchReady({ ...PROXY, APP_SECRET: 'b'.repeat(32), LOG_LEVEL: 'debug' });
  const read = async (path: string) =>
    (await fetch(`${second.url}/api/${path}`, { headers: signedIn })).json();
  expect(await read('sources')).toMatchObject([{ id, name, me: 'ann' }]);
  // The views come from the database too.
  expect(await read('overview')).toMatchObject({ demo: false, sources: [{ id, name }] });
  const token = { token: TOKEN };
  const put = await send('PUT', `${second.url}/api/sources/${id}/token`, token, signedIn);
  expect(put.status).toBe(200);
  for (const { output } of [first, second]) {
    expect(output.stdout + output.stderr).not.toContain(TOKEN);
    expect(output.stderr).toBe('');
  }
  expect(existsSync(join(dir, 'aufait.key'))).toBe(false);
  for (const name of readdirSync(dir)) {
    expect(readFileSync(join(dir, name)).includes(TOKEN), name).toBe(false);
  }
}, 30_000);

test('a forge that does not answer does not hold up the stop', async () => {
  const { forge, access } = await startForge();
  forge.world.fault = () => 'slow';
  const { url, child, closed, output } = await launchReady(PROXY);
  const waiting = send('POST', `${url}/api/sources/test`, access, signedIn).catch(() => null);
  await expect.poll(() => forge.requests.length, { timeout: 10_000 }).toBe(1);
  child.kill('SIGTERM');
  expect(await closed).toBe(0);
  expect(output.stderr).toBe('');
  // A normal timeout would answer the caller with the forge error.
  expect(await waiting).toBeNull();
}, 30_000);

/** A forge with something to show, and what reads it through a real process. */
async function startFilledForge() {
  const found = await startForge();
  const createdAt = Date.now() - DAY;
  found.forge.world.items = [item(1, 1, 'issue', { createdAt }), item(2, 1, 'pr', { createdAt })];
  return found;
}

const readApi = async <T>(url: string, path: string) =>
  (await (await fetch(`${url}/api/${path}`, { headers: signedIn })).json()) as T;

/** Nothing is asked of the server: it has to read by itself. */
async function untilRead(url: string) {
  await expect
    .poll(async () => (await readApi<SourceView[]>(url, 'sources'))[0]?.lastSuccessAt ?? null, {
      timeout: 10_000,
    })
    .not.toBeNull();
}

const tickets = async (url: string) =>
  (await readApi<Overview>(url, 'overview')).boxes.tickets.count;

/** An interrupted collection must not finish as a failure. */
async function terminate({ child, closed, output }: Awaited<ReturnType<typeof launch>>) {
  child.kill('SIGTERM');
  expect(await closed).toBe(0);
  expect(output.stderr).toBe('');
  const said = events(output.stdout).map(({ event }) => event);
  for (const event of ['collection_crashed', 'collection_failed', 'schedule_failed']) {
    expect(said).not.toContain(event);
  }
}

test('a source is read by itself, and a stop in the middle of a cycle keeps what was read', async () => {
  const { forge, added } = await startFilledForge();
  const first = await launchReady(PROXY);
  expect((await send('POST', `${first.url}/api/sources`, added, signedIn)).status).toBe(201);
  await untilRead(first.url);
  expect(await tickets(first.url)).toBe(2);

  forge.world.fault = () => 'slow';
  forge.requests.length = 0;
  const [{ id }] = await readApi<[SourceView]>(first.url, 'sources');
  await send('POST', `${first.url}/api/sources/${id}/collect`, {}, signedIn);
  await expect.poll(() => forge.requests.length, { timeout: 10_000 }).toBeGreaterThan(0);
  await terminate(first);

  forge.requests.length = 0;
  const second = await launchReady(PROXY);
  expect(await tickets(second.url)).toBe(2);
  // The interrupted refresh never got past identification. The previous success is recent.
  await expect.poll(() => forge.requests.length, { timeout: 10_000 }).toBe(1);
  await terminate(second);
}, 40_000);

test('a first collection that was stopped goes on at the next start', async () => {
  const { forge, added } = await startFilledForge();
  forge.world.fault = ({ operation }) => (operation === 'RepositoryIssues' ? 'slow' : null);
  const first = await launchReady(PROXY);
  await send('POST', `${first.url}/api/sources`, added, signedIn);
  await expect
    .poll(() => forge.requests.some(({ operation }) => operation === 'RepositoryIssues'), {
      timeout: 10_000,
    })
    .toBe(true);
  await terminate(first);

  forge.world.fault = () => null;
  const second = await launchReady(PROXY);
  await untilRead(second.url);
  expect(await tickets(second.url)).toBe(2);
  await terminate(second);
}, 40_000);

test('after erase a restart finishes the new reading from disk', async () => {
  const { forge, added } = await startFilledForge();
  const first = await launchReady(PROXY);
  await send('POST', `${first.url}/api/sources`, added, signedIn);
  await untilRead(first.url);
  expect(await tickets(first.url)).toBe(2);

  // Stop with only the first repository back. Its contents have changed since the first read.
  forge.world.items.push(item(1, 2, 'issue', { createdAt: Date.now() - DAY }));
  let held = false;
  forge.world.fault = ({ operation }, { name }) => {
    if (operation !== 'RepositoryIssues' || name !== 'widget-2') return null;
    held = true;
    return 'slow';
  };
  expect((await send('DELETE', `${first.url}/api/data`, {}, signedIn)).status).toBe(204);
  await expect.poll(() => held, { timeout: 10_000 }).toBe(true);
  expect(await readApi(first.url, 'repos')).toMatchObject([{ read: true }, { read: false }]);
  expect(await readApi(first.url, 'cycles?source=1')).toEqual([]);
  await terminate(first);

  forge.world.fault = () => null;
  const second = await launchReady(PROXY);
  await untilRead(second.url);
  expect(await tickets(second.url)).toBe(3);
  expect(await readApi(second.url, 'repos')).toMatchObject([{ read: true }, { read: true }]);
  expect(await readApi(second.url, 'cycles?source=1')).toMatchObject([{ problem: null }]);
  await terminate(second);
}, 40_000);

async function startService() {
  const paths: string[] = [];
  const server = createHttpServer((request, response) => {
    paths.push(request.url!);
    response.end('OK');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/ping/abc`, paths };
}

test('beats at the start once its sources are up to date, and gives its metrics apart', async () => {
  const { added } = await startFilledForge();
  const service = await startService();
  const metricsPort = await freePort();
  const env = { ...PROXY, METRICS_PORT: String(metricsPort) };
  const first = await launchReady(env);
  const alerts = { alerts: { heartbeatUrl: service.url } };
  await send('PATCH', `${first.url}/api/settings`, alerts, signedIn);
  await send('POST', `${first.url}/api/sources`, added, signedIn);
  await untilRead(first.url);
  await terminate(first);
  expect(service.paths).toEqual([]);

  const second = await launchReady(env);
  await expect.poll(() => service.paths).toEqual(['/ping/abc']);
  const metrics = await fetch(`http://127.0.0.1:${metricsPort}/metrics`);
  expect(await metrics.text()).toMatch(
    /aufait_source_last_success_timestamp_seconds\{id="1",source="Work"\} \d/
  );
  expect((await fetch(`${second.url}/metrics`)).status).toBe(404);
  await terminate(second);
}, 40_000);

test('a try of the heartbeat that gets no answer does not hold up the stop', async () => {
  const silent = createHttpServer(() => {}).listen(0, '127.0.0.1');
  await once(silent, 'listening');
  onTestFinished(() => {
    silent.closeAllConnections();
    silent.close();
  });
  const heartbeatUrl = `http://127.0.0.1:${(silent.address() as AddressInfo).port}/ping`;
  const server = await launchReady(PROXY);
  await send('PATCH', `${server.url}/api/settings`, { alerts: { heartbeatUrl } }, signedIn);
  const reached = once(silent, 'request');
  const waiting = send('POST', `${server.url}/api/heartbeat/try`, {}, signedIn).catch(() => null);
  await reached;
  await terminate(server);
  expect(await waiting).toBeNull();
}, 30_000);

// A token that has nothing left must not have the next one refused for an hour.
test('tries each token of an unknown account with an allowance of its own', async () => {
  const { forge, access } = await startForge();
  const { url } = await launchReady(PROXY);
  const tried = async () =>
    (await (await send('POST', `${url}/api/sources/test`, access, signedIn)).json()) as SourceTest;
  forge.world.fault = () => 'rateLimited';
  expect(await tried()).toEqual({ problem: 'rate_limited' });
  forge.world.fault = () => null;
  expect(await tried()).toMatchObject({ login: 'ann' });
}, 30_000);

test('counts the try of a new token on the allowance of its account', async () => {
  const { added } = await startForge();
  const { url } = await launchReady(PROXY);
  await send('POST', `${url}/api/sources`, added, signedIn);
  await untilRead(url);
  const [{ id }] = await readApi<[SourceView]>(url, 'sources');
  // Nothing else asks the forge anything once it is paused and its cycle is over.
  await send('PATCH', `${url}/api/sources/${id}`, { paused: true }, signedIn);
  const spent = async () => (await readApi<[SourceView]>(url, 'sources'))[0].quota!.rest.used;
  const before = await spent();
  await send('PUT', `${url}/api/sources/${id}/token`, { token: TOKEN }, signedIn);
  // Whose it is, and what it reads.
  expect(await spent()).toBe(before + 2);
}, 30_000);

test.each(['PORT', 'METRICS_PORT'])(
  'a %s that is taken stops the start with its message alone',
  async (variable) => {
    const taken = createServer().listen(0);
    await once(taken, 'listening');
    onTestFinished(() => void taken.close());
    const { port } = taken.address() as AddressInfo;
    const { closed, output } = await launch({ [variable]: String(port) });
    expect(await closed).toBe(1);
    expect(output.stderr).toBe(`Cannot listen on ${variable} ${port}: EADDRINUSE\n`);
    expect(events(output.stdout).map(({ event }) => event)).not.toContain('started');
  },
  20_000
);
