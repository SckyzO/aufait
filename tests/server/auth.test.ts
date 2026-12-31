import { once } from 'node:events';
import { type IncomingMessage, request as httpRequest } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createApp } from '../../src/server/app.ts';
import { hashPassword, verifyPassword } from '../../src/server/auth/password.ts';
import { createClientAddress, createProxyCheck } from '../../src/server/auth/proxy.ts';
import { createGate, createThrottle } from '../../src/server/auth/throttle.ts';
import { openDatabase } from '../../src/server/db/database.ts';
import { createStores } from '../../src/server/db/stores.ts';
import { type Env, readEnv } from '../../src/server/env.ts';
import { createLogger } from '../../src/server/log.ts';

const NOW = Date.UTC(2026, 0, 15, 12);
const S = 1000;
const MIN = 60 * S;
const D = 86_400_000;
const PASSWORD = 'a long enough password';
const CODE = 'ABCD2345';

// Hashing is slow on purpose: once is enough for the tests that only need one.
let passwordHash: string;
beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

function start({
  hash = null as string | null,
  env = {} as Record<string, string>,
  webRoot = null as string | null,
} = {}) {
  const db = openDatabase(':memory:');
  const stores = createStores(db);
  if (hash) stores.auth.setHash(hash);
  const written: string[] = [];
  const state = { now: NOW, address: '192.0.2.1' };
  const parsed: Env = readEnv(env);
  const app = createApp({
    env: parsed,
    stores,
    snapshot: () => ({ repos: [], items: [], spaces: [], sources: [] }),
    now: () => state.now,
    log: createLogger('debug', (line) => written.push(line)),
    setupCode: CODE,
    remoteAddress: (c) => c.req.header('X-Test-Address') ?? state.address,
    webRoot,
    sources: null,
  });
  const send = (method: string, path: string, body?: unknown, headers = {}) =>
    app.request(path, {
      method,
      headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  const login = (password: unknown, headers = {}) =>
    send('POST', '/api/login', { password }, headers);
  const setup = (fields = {}) =>
    send('POST', '/api/setup', { code: CODE, password: PASSWORD, language: 'fr', ...fields });
  const session = async (headers = {}) =>
    (await send('GET', '/api/session', undefined, headers)).json();
  return { app, db, stores, written, state, send, login, setup, session };
}

/** A request whose body only leaves when told to: it has passed the first checks by then. */
function hold({ app }: ReturnType<typeof start>, path: string, body: unknown, Cookie: string) {
  let end!: () => void;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      end = () => {
        controller.enqueue(new TextEncoder().encode(JSON.stringify(body)));
        controller.close();
      };
    },
  });
  const init = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': '1', Cookie },
    body: stream,
    duplex: 'half',
  };
  const answer = Promise.resolve(app.request(new Request(`http://localhost${path}`, init)));
  return {
    release() {
      end();
      return answer;
    },
  };
}

const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

describe('password', () => {
  test('only the right one matches, and two hashes of it differ', async () => {
    expect(await verifyPassword(PASSWORD, passwordHash)).toBe(true);
    expect(await verifyPassword(`${PASSWORD}.`, passwordHash)).toBe(false);
    const [, , , , salt = ''] = passwordHash.split('$');
    expect(Buffer.from(salt, 'base64url')).toHaveLength(16);
    expect(passwordHash).toMatch(/^scrypt\$131072\$8\$1\$/);
    expect(await hashPassword(PASSWORD)).not.toBe(passwordHash);
  });
});

describe('throttle', () => {
  const fail = (throttle: ReturnType<typeof createThrottle>, address: string, now: number) => {
    expect(throttle.wait(address, now)).toBe(0);
    throttle.count(address, now);
  };

  test('five attempts, then a delay that doubles up to 15 minutes', () => {
    const throttle = createThrottle();
    let now = NOW;
    for (let i = 0; i < 5; i++) fail(throttle, '192.0.2.1', now);
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      const wait = throttle.wait('192.0.2.1', now);
      waits.push(wait);
      expect(throttle.wait('192.0.2.1', now + wait - 1)).toBe(1);
      now += wait;
      fail(throttle, '192.0.2.1', now);
    }
    expect(waits).toEqual([30 * S, 1 * MIN, 2 * MIN, 4 * MIN, 8 * MIN, 15 * MIN, 15 * MIN]);
  });

  test('a success, or an hour without an attempt, starts again from nothing', () => {
    const throttle = createThrottle();
    for (let i = 0; i < 5; i++) fail(throttle, '192.0.2.1', NOW);
    throttle.clear('192.0.2.1');
    for (let i = 0; i < 5; i++) fail(throttle, '192.0.2.1', NOW);
    fail(throttle, '192.0.2.1', NOW + 60 * MIN);
    expect(throttle.wait('192.0.2.1', NOW + 60 * MIN)).toBe(0);
  });

  // A home connection or a rented server owns a whole /64.
  test('the addresses of one IPv6 network count together', () => {
    const throttle = createThrottle();
    for (const end of ['::1', '::2', ':a:b:c:d', ':0:0:0:9', '::ffff:1']) {
      fail(throttle, `2001:db8:0:7${end}`, NOW);
    }
    expect(throttle.wait('2001:db8:0:7::3', NOW)).toBe(30 * S);
    expect(throttle.wait('2001:db8::7:0:0:0:3', NOW)).toBe(30 * S);
    expect(throttle.wait('2001:db8:0:8::3', NOW)).toBe(0);
  });

  test('IPv4 addresses count apart, however they are written', () => {
    const throttle = createThrottle();
    for (let i = 0; i < 5; i++) fail(throttle, '::ffff:192.0.2.1', NOW);
    expect(throttle.wait('192.0.2.1', NOW)).toBe(30 * S);
    expect(throttle.wait('::ffff:192.0.2.2', NOW)).toBe(0);
  });

  test('it remembers a bounded number of addresses, the latest ones', () => {
    const throttle = createThrottle(3);
    for (let i = 0; i < 5; i++) fail(throttle, '192.0.2.1', NOW);
    fail(throttle, '192.0.2.2', NOW);
    fail(throttle, '192.0.2.3', NOW);
    expect(throttle.wait('192.0.2.1', NOW)).toBe(30 * S);
    fail(throttle, '192.0.2.4', NOW);
    expect(throttle.wait('192.0.2.1', NOW)).toBe(0);
  });
});

describe('gate', () => {
  test('runs one at a time, in order, and refuses beyond its queue', async () => {
    const gate = createGate(3);
    const events: string[] = [];
    const task = (name: string) => async () => {
      events.push(`+${name}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      events.push(`-${name}`);
      if (name === 'a') throw new Error('a failed');
      return name;
    };
    const a = gate.run(task('a'));
    const b = gate.run(task('b'));
    expect(gate.full()).toBe(false);
    const c = gate.run(task('c'));
    expect(gate.full()).toBe(true);
    await expect(a).rejects.toThrow('a failed');
    expect(await b).toBe('b');
    expect(await c).toBe('c');
    expect(events).toEqual(['+a', '-a', '+b', '-b', '+c', '-c']);
    expect(gate.full()).toBe(false);
  });
});

describe('without a session', () => {
  test.each([
    ['GET', '/api/settings'],
    ['PATCH', '/api/settings'],
    ['POST', '/api/logout'],
    ['GET', '/api/login'],
    ['GET', '/api/unknown'],
    ['GET', '/api'],
    ['GET', '/%61pi/settings'],
  ])('%s %s is refused', async (method, path) => {
    const res = await start({ hash: passwordHash }).send(
      method,
      path,
      method === 'GET' ? undefined : {}
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
  });

  test('a made-up cookie is refused', async () => {
    const { send } = start({ hash: passwordHash });
    const res = await send('GET', '/api/settings', undefined, { Cookie: 'aufait_session=abc' });
    expect(res.status).toBe(401);
  });

  test('health and the state of the session are open', async () => {
    const { send, session } = start({ hash: passwordHash });
    const health = await send('GET', '/healthz');
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok' });
    expect(await session()).toEqual({ state: 'login', demo: false, mode: 'password' });
  });
});

describe('setup', () => {
  test('sets the password and the language, and signs in', async () => {
    const { stores, send, setup, session } = start();
    expect(await session()).toEqual({ state: 'setup', demo: false, mode: 'password' });
    const res = await setup();
    expect(res.status).toBe(204);
    const Cookie = cookieOf(res);
    expect(await session({ Cookie })).toMatchObject({ state: 'open' });
    expect((await send('GET', '/api/settings', undefined, { Cookie })).status).toBe(200);
    expect(stores.settings.get().general.language).toBe('fr');
    expect(await verifyPassword(PASSWORD, stores.auth.hash() ?? '')).toBe(true);
  });

  test('a wrong code is refused, and nothing is kept', async () => {
    const { stores, setup } = start();
    for (const code of ['ABCD2346', '', `${CODE}2`]) {
      const res = await setup({ code });
      expect(res.status).toBe(401);
      expect(res.headers.has('set-cookie')).toBe(false);
    }
    expect(stores.auth.hash()).toBeNull();
    expect(stores.settings.get().general.language).toBe('auto');
  });

  test('wrong codes are limited like passwords, even before the right one', async () => {
    const { state, setup } = start();
    for (let i = 0; i < 5; i++) expect((await setup({ code: 'x' })).status).toBe(401);
    expect((await setup()).status).toBe(429);
    state.address = '192.0.2.2';
    expect((await setup()).status).toBe(204);
  });

  test.each([
    [{ password: 'elevenchars' }],
    [{ password: 123456789012 }],
    [{ language: 'xx' }],
    [{ code: undefined }],
  ])('%o is an invalid input', async (fields) => {
    const { stores, setup } = start();
    const res = await setup(fields);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_input' });
    expect(stores.auth.hash()).toBeNull();
  });

  test('it only happens once', async () => {
    const { stores, setup } = start({ hash: passwordHash });
    const res = await setup({ password: 'another long password' });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
    expect(stores.auth.hash()).toBe(passwordHash);
  });

  // The way to replace a password that someone else knows: they may be signed in.
  test('done again, it ends the sessions opened before', async () => {
    const { db, send, setup } = start();
    const settings = async (Cookie: string) =>
      (await send('GET', '/api/settings', undefined, { Cookie })).status;
    const old = cookieOf(await setup());
    expect(await settings(old)).toBe(200);
    db.exec('DELETE FROM auth');
    const current = cookieOf(await setup({ password: 'another long password' }));
    expect(await settings(old)).toBe(401);
    expect(await settings(current)).toBe(200);
  });

  test('two at the same time: one wins', async () => {
    const { stores, setup } = start();
    const all = await Promise.all([setup(), setup({ password: 'another long password' })]);
    expect(all.map((res) => res.status).sort()).toEqual([204, 404]);
    const winner = all[0]?.status === 204 ? PASSWORD : 'another long password';
    expect(await verifyPassword(winner, stores.auth.hash() ?? '')).toBe(true);
  });
});

describe('login', () => {
  test('opens a session of 30 days, of which the database only has a hash', async () => {
    const { stores, state, login, session } = start({ hash: passwordHash });
    let stored = '';
    const add = stores.sessions.add;
    stores.sessions.add = (idHash, ...rest) => {
      stored = idHash;
      add(idHash, ...rest);
    };
    const res = await login(PASSWORD);
    expect(res.status).toBe(204);
    const Cookie = cookieOf(res);
    const id = Cookie.split('=')[1] ?? '';
    expect(Buffer.from(id, 'base64url')).toHaveLength(32);
    expect(stored).toMatch(/^[0-9a-f]{64}$/);
    expect(stored).not.toContain(id);
    state.now = NOW + 30 * D - 1;
    expect(await session({ Cookie })).toMatchObject({ state: 'open' });
    state.now = NOW + 30 * D;
    expect(await session({ Cookie })).toMatchObject({ state: 'login' });
  });

  test('the cookie is out of reach of scripts, and Secure behind HTTPS', async () => {
    const { login } = start({ hash: passwordHash });
    const plain = (await login(PASSWORD)).headers.get('set-cookie') ?? '';
    expect(plain.split('; ').slice(1).sort()).toEqual([
      'HttpOnly',
      'Max-Age=2592000',
      'Path=/',
      'SameSite=Lax',
    ]);
    const https = await login(PASSWORD, { 'X-Forwarded-Proto': 'https' });
    expect(https.headers.get('set-cookie')).toMatch(/; Secure/);
  });

  test('five failures block their address only', async () => {
    const { state, login } = start({ hash: passwordHash });
    for (let i = 0; i < 5; i++) {
      const res = await login('wrong');
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'unauthorized' });
    }
    const blocked = await login(PASSWORD);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBe('30');
    expect(await blocked.json()).toEqual({ error: 'throttled', retryAfter: 30 });
    state.address = '192.0.2.2';
    expect((await login(PASSWORD)).status).toBe(204);
    state.address = '192.0.2.1';
    state.now += 30 * S;
    expect((await login(PASSWORD)).status).toBe(204);
  }, 20_000);

  // Reading JSON is one more thing that a stranger could keep busy, or break.
  test.each(['login', 'setup'])('%s: what a blocked address sends is not read', async (path) => {
    const { app, state, setup } = start();
    const broken = async () => {
      const request = new Request(`http://localhost/api/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': '1' },
        body: '{',
      });
      const { status, headers } = await app.request(request);
      return { status, retryAfter: headers.get('retry-after'), read: request.bodyUsed };
    };
    const invalid = { status: 400, retryAfter: null, read: true };
    // What cannot be read is no attempt.
    for (let i = 0; i < 6; i++) expect(await broken()).toEqual(invalid);
    for (let i = 0; i < 5; i++) expect((await setup({ code: 'x' })).status).toBe(401);
    expect(await broken()).toEqual({ status: 429, retryAfter: '30', read: false });
    state.now += 30 * S;
    expect(await broken()).toEqual(invalid);
  });

  test('X-Forwarded-For does not change the address', async () => {
    const { login } = start({ hash: passwordHash });
    for (let i = 0; i < 5; i++) await login('wrong', { 'X-Forwarded-For': `198.51.100.${i}` });
    const res = await login(PASSWORD, { 'X-Forwarded-For': '198.51.100.9' });
    expect(res.status).toBe(429);
  }, 20_000);

  // Each hash takes 128 MB: a burst must neither run at once nor escape the limit.
  test('a burst from one address gets five attempts at most', async () => {
    const { login } = start({ hash: passwordHash });
    const all = await Promise.all(Array.from({ length: 20 }, () => login('wrong')));
    const statuses = all.map((res) => res.status);
    expect(statuses.filter((status) => status === 401).length).toBeLessThanOrEqual(5);
    expect(new Set(statuses)).toEqual(new Set([401, 429]));
  }, 20_000);

  test('a burst from many addresses is cut short', async () => {
    const { login } = start({ hash: passwordHash });
    const all = await Promise.all(
      Array.from({ length: 20 }, (_, i) => login('wrong', { 'X-Test-Address': `198.51.100.${i}` }))
    );
    const busy = all.filter((res) => res.status === 429);
    expect(busy).toHaveLength(16);
    expect(await busy[0]?.json()).toEqual({ error: 'throttled', retryAfter: 1 });
    expect((await login(PASSWORD)).status).toBe(204);
  }, 20_000);

  test('without a password yet, the answer takes as long', async () => {
    const timed = async (hash: string | null) => {
      const { login } = start({ hash });
      const before = performance.now();
      expect((await login(PASSWORD)).status).toBe(hash ? 204 : 401);
      return performance.now() - before;
    };
    const set = await timed(passwordHash);
    expect(await timed(null)).toBeGreaterThan(set / 4);
  });

  test.each([[{}], [{ password: 1 }], [null], [[]]])('%o is an invalid input', async (body) => {
    const res = await start({ hash: passwordHash }).send('POST', '/api/login', body);
    expect(res.status).toBe(400);
  });
});

// A full disk, or another process that holds the file: reading needs neither.
test('an expired session does not close the others when nothing can be written', async () => {
  const { db, state, login, send } = start({ hash: passwordHash });
  const old = cookieOf(await login(PASSWORD));
  state.now += D;
  const current = cookieOf(await login(PASSWORD));
  state.now = NOW + 30 * D;
  db.exec('PRAGMA query_only = 1');
  const overview = async (Cookie: string) =>
    (await send('GET', '/api/overview', undefined, { Cookie })).status;
  expect(await overview(current)).toBe(200);
  expect(await overview(old)).toBe(401);
});

test('after a logout, the cookie is worth nothing', async () => {
  const { login, send } = start({ hash: passwordHash });
  const Cookie = cookieOf(await login(PASSWORD));
  const other = cookieOf(await login(PASSWORD));
  const res = await send('POST', '/api/logout', {}, { Cookie });
  expect(res.status).toBe(204);
  expect(res.headers.get('set-cookie')).toMatch(/^aufait_session=;.*Max-Age=0/);
  expect((await send('GET', '/api/settings', undefined, { Cookie })).status).toBe(401);
  expect((await send('GET', '/api/settings', undefined, { Cookie: other })).status).toBe(200);
});

describe('changing the password', () => {
  const NEXT = 'another long password';
  const WRONG = 'not the password at all';

  async function signedIn() {
    const server = start({ hash: passwordHash });
    const open = async () => cookieOf(await server.login(PASSWORD));
    const change = (Cookie: string, body: unknown = { current: PASSWORD, next: NEXT }) =>
      server.send('POST', '/api/session/password', body, { Cookie });
    const settings = async (Cookie: string) =>
      (await server.send('GET', '/api/settings', undefined, { Cookie })).status;
    const matches = (password: string) => verifyPassword(password, server.stores.auth.hash());
    const events = () => server.written.map((line) => JSON.parse(line).event);
    /** Runs once a change has read the password to check, long before it has hashed the new one. */
    const whileHashing = <T>(run: () => T): Promise<T> => {
      const { hash } = server.stores.auth;
      return new Promise((resolve) => {
        server.stores.auth.hash = () => {
          server.stores.auth.hash = hash;
          setImmediate(() => resolve(run()));
          return hash();
        };
      });
    };
    const mine = await open();
    return { ...server, open, change, settings, matches, events, whileHashing, mine };
  }

  test('gives a new session, and ends all those opened before', async () => {
    const { open, change, settings, matches, login, mine } = await signedIn();
    const other = await open();
    const res = await change(mine);
    expect(res.status).toBe(204);
    expect(res.headers.get('set-cookie')).toMatch(/; Max-Age=2592000; Path=\/; HttpOnly/);
    const renewed = cookieOf(res);
    expect(renewed).not.toBe(mine);
    expect(await Promise.all([other, mine, renewed].map(settings))).toEqual([401, 401, 200]);
    expect(await matches(NEXT)).toBe(true);
    expect((await login(PASSWORD)).status).toBe(401);
    expect((await login(NEXT)).status).toBe(204);
  });

  // `unauthorized` would tell the interface that the session is over.
  test('a wrong current password is refused, and the session goes on', async () => {
    const { change, settings, matches, mine } = await signedIn();
    const res = await change(mine, { current: WRONG, next: NEXT });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'wrong_password' });
    expect(res.headers.has('set-cookie')).toBe(false);
    expect(await settings(mine)).toBe(200);
    expect(await matches(PASSWORD)).toBe(true);
  });

  test('it needs a session', async () => {
    const { change, matches } = await signedIn();
    expect((await change('aufait_session=abc')).status).toBe(401);
    expect(await matches(PASSWORD)).toBe(true);
  });

  test.each([
    [{ current: PASSWORD, next: 'elevenchars' }],
    [{ current: PASSWORD, next: 123456789012 }],
    [{ current: PASSWORD }],
    [{ next: NEXT }],
    [null],
  ])('%o is an invalid input, and no attempt', async (body) => {
    const { change, mine } = await signedIn();
    for (let i = 0; i < 6; i++) expect((await change(mine, body)).status).toBe(400);
  });

  // Otherwise a stolen session would give five more attempts.
  test('its failures and those of the sign-in count together', async () => {
    const { state, login, change, settings, mine } = await signedIn();
    for (let i = 0; i < 3; i++) expect((await login(WRONG)).status).toBe(401);
    for (let i = 0; i < 2; i++) {
      expect((await change(mine, { current: WRONG, next: NEXT })).status).toBe(422);
    }
    for (const blocked of [await login(PASSWORD), await change(mine)]) {
      expect(blocked.status).toBe(429);
      expect(blocked.headers.get('retry-after')).toBe('30');
      expect(await blocked.json()).toEqual({ error: 'throttled', retryAfter: 30 });
    }
    expect(await settings(mine)).toBe(200);
    state.now += 30 * S;
    expect((await change(mine)).status).toBe(204);
    // A success starts again from nothing.
    for (let i = 0; i < 5; i++) expect((await login(WRONG)).status).toBe(401);
  }, 20_000);

  test('what a blocked address sends is not read', async () => {
    const { app, login, mine } = await signedIn();
    for (let i = 0; i < 5; i++) await login(WRONG);
    const request = new Request('http://localhost/api/session/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': '1', Cookie: mine },
      body: '{',
    });
    expect((await app.request(request)).status).toBe(429);
    expect(request.bodyUsed).toBe(false);
  }, 20_000);

  test('a burst on both routes waits in a single queue', async () => {
    const { login, change, events, mine } = await signedIn();
    const all = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        i % 2 ? login(WRONG) : change(mine, { current: WRONG, next: NEXT })
      )
    );
    const tried = all.filter((res) => res.status !== 429);
    // The room of one: two queues would take twice the memory.
    expect(tried).toHaveLength(4);
    expect(events()).toHaveLength(tried.length);
  }, 20_000);

  // Nothing waits in the queue here: the limit alone stops them.
  test.each(['/api/login', '/api/session/password'])(
    '%s: bodies held back, then sent one by one, get five attempts at most',
    async (path) => {
      const server = await signedIn();
      const body = { password: WRONG, current: WRONG, next: NEXT };
      const all = Array.from({ length: 10 }, () => hold(server, path, body, server.mine));
      const statuses: number[] = [];
      for (const { release } of all) statuses.push((await release()).status);
      const wrong = path === '/api/login' ? 401 : 422;
      expect(statuses).toEqual([...Array<number>(5).fill(wrong), ...Array<number>(5).fill(429)]);
      expect(server.events()).toHaveLength(5);
    },
    20_000
  );

  test('a sign-in with the old password, sent meanwhile, is refused', async () => {
    const { db, login, change, whileHashing, mine } = await signedIn();
    const late = whileHashing(() => login(PASSWORD));
    expect((await change(mine)).status).toBe(204);
    expect((await late).status).toBe(401);
    expect(db.prepare('SELECT count(*) AS count FROM sessions').get()).toEqual({ count: 1 });
  });

  test('two at the same time: one wins, the other is refused', async () => {
    const { change, matches, settings, mine } = await signedIn();
    const passwords = [NEXT, 'yet another long password'];
    const all = await Promise.all(
      passwords.map((next) => change(mine, { current: PASSWORD, next }))
    );
    expect(all.map((res) => res.status).sort()).toEqual([204, 422]);
    const winner = all.findIndex((res) => res.status === 204);
    expect(await matches(passwords[winner]!)).toBe(true);
    expect(await settings(cookieOf(all[winner]!))).toBe(200);
    expect(all[1 - winner]!.headers.has('set-cookie')).toBe(false);
  });

  test('a password that changed since it was checked is not written over', async () => {
    const { stores, change, events, whileHashing, mine } = await signedIn();
    const { hash, setHash } = stores.auth;
    void whileHashing(() => setHash('written meanwhile'));
    const res = await change(mine);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'wrong_password' });
    expect(res.headers.has('set-cookie')).toBe(false);
    expect(hash()).toBe('written meanwhile');
    expect(events()).toEqual(['password_change_failed']);
  });

  // Otherwise it would come back to life, with a new cookie of 30 days.
  test('a session that signs out meanwhile stays closed, and changes nothing', async () => {
    const { send, change, settings, matches, events, whileHashing, mine } = await signedIn();
    const out = whileHashing(() => send('POST', '/api/logout', {}, { Cookie: mine }));
    const res = await change(mine);
    expect((await out).status).toBe(204);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
    expect(res.headers.has('set-cookie')).toBe(false);
    expect(await matches(PASSWORD)).toBe(true);
    expect(await settings(mine)).toBe(401);
    expect(events()).toEqual([]);
  });

  test.each(['the hashing', 'its body'])(
    'a session closed by another one during %s does not shut that one out',
    async (moment) => {
      const server = await signedIn();
      const { open, send, change, settings, matches, whileHashing, mine } = server;
      const theirs = await open();
      const close = () => send('DELETE', '/api/session/others', {}, { Cookie: mine });
      let res: Response;
      if (moment === 'the hashing') {
        const closed = whileHashing(close);
        res = await change(theirs);
        expect((await closed).status).toBe(204);
      } else {
        const body = { current: PASSWORD, next: NEXT };
        const { release } = hold(server, '/api/session/password', body, theirs);
        expect((await close()).status).toBe(204);
        res = await release();
      }
      expect(res.status).toBe(401);
      expect(res.headers.has('set-cookie')).toBe(false);
      expect(await matches(PASSWORD)).toBe(true);
      expect(await Promise.all([mine, theirs].map(settings))).toEqual([200, 401]);
    }
  );

  // The last write, then the very end, once all of them seem done.
  test.each(['sessions', 'COMMIT'])('a disk full at %s changes nothing', async (at) => {
    const { db, open, change, settings, matches, mine } = await signedIn();
    const other = await open();
    const exec = db.exec.bind(db);
    if (at === 'COMMIT') {
      db.exec = (sql) => {
        if (sql === 'COMMIT') throw new Error('database or disk is full');
        exec(sql);
      };
    } else {
      exec(`CREATE TRIGGER full BEFORE INSERT ON ${at} BEGIN SELECT RAISE(ABORT, 'full'); END`);
    }
    const res = await change(mine);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal' });
    expect(res.headers.has('set-cookie')).toBe(false);
    expect(await matches(PASSWORD)).toBe(true);
    expect(await Promise.all([mine, other].map(settings))).toEqual([200, 200]);
  });

  // As at the sign-in: whoever knows the password must not be kept out by a full disk.
  test('the right password starts the count again, even if nothing can be written', async () => {
    const { db, login, change, mine } = await signedIn();
    db.exec("CREATE TRIGGER full BEFORE INSERT ON auth BEGIN SELECT RAISE(ABORT, 'full'); END");
    for (let i = 0; i < 6; i++) expect((await change(mine)).status).toBe(500);
    db.exec('DROP TRIGGER full');
    expect((await login(PASSWORD)).status).toBe(204);
  }, 20_000);

  test('the log says who tried and who changed it, never what was typed', async () => {
    const { app, db, state, written, login, change, mine } = await signedIn();
    state.address = '::ffff:192.0.2.7';
    await login(WRONG);
    await change(mine, { current: WRONG, next: NEXT });
    await change(mine, { current: PASSWORD, next: 'tooshort' });
    await app.request('/api/session/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: mine },
      body: 'hunter2hunter2',
    });
    db.exec("CREATE TRIGGER full BEFORE INSERT ON auth BEGIN SELECT RAISE(ABORT, 'full'); END");
    await change(mine);
    db.exec('DROP TRIGGER full');
    const Cookie = cookieOf(await change(mine));
    expect(written.map((line) => JSON.parse(line))).toMatchObject([
      { level: 'warn', event: 'login_failed', address: '192.0.2.7' },
      { level: 'warn', event: 'password_change_failed', address: '192.0.2.7' },
      { level: 'error', event: 'request_failed' },
      { level: 'info', event: 'password_changed', address: '192.0.2.7' },
    ]);
    const ids = [mine, Cookie].map((cookie) => cookie.split('=')[1]!);
    for (const secret of [WRONG, PASSWORD, NEXT, 'tooshort', 'hunter2', 'scrypt$', ...ids]) {
      expect(written.join('\n')).not.toContain(secret);
    }
  });
});

describe('the other sessions', () => {
  const others = async (server: ReturnType<typeof start>, Cookie: string) =>
    (await server.send('GET', '/api/session/others', undefined, { Cookie })).json();
  const close = (server: ReturnType<typeof start>, Cookie: string) =>
    server.send('DELETE', '/api/session/others', {}, { Cookie });

  test('are counted without this one, nor those that have expired', async () => {
    const server = start({ hash: passwordHash });
    const { state, login } = server;
    await login(PASSWORD);
    state.now += D;
    const mine = cookieOf(await login(PASSWORD));
    expect(await others(server, mine)).toEqual({ count: 1 });
    await login(PASSWORD);
    expect(await others(server, mine)).toEqual({ count: 2 });
    // The first one expires, and nothing has erased it yet.
    state.now = NOW + 30 * D;
    expect(await others(server, mine)).toEqual({ count: 1 });
  });

  test('are closed together, and this one goes on', async () => {
    const server = start({ hash: passwordHash });
    const { login, session } = server;
    const theirs = [cookieOf(await login(PASSWORD)), cookieOf(await login(PASSWORD))];
    const mine = cookieOf(await login(PASSWORD));
    const res = await close(server, mine);
    expect(res.status).toBe(204);
    expect(res.headers.has('set-cookie')).toBe(false);
    for (const Cookie of theirs)
      expect(await session({ Cookie })).toMatchObject({ state: 'login' });
    expect(await session({ Cookie: mine })).toMatchObject({ state: 'open' });
    expect(await others(server, mine)).toEqual({ count: 0 });
  });

  test('need a session to be counted or closed', async () => {
    const server = start({ hash: passwordHash });
    const mine = cookieOf(await server.login(PASSWORD));
    const made = 'aufait_session=abc';
    expect(await others(server, made)).toEqual({ error: 'unauthorized' });
    expect((await close(server, made)).status).toBe(401);
    expect(await server.session({ Cookie: mine })).toMatchObject({ state: 'open' });
  });
});

test('a demonstration has no password to change, and no sessions', async () => {
  const { send } = start({ env: { DEMO: '1' } });
  const body = { current: PASSWORD, next: 'another long password' };
  expect((await send('POST', '/api/session/password', body)).status).toBe(404);
  expect((await send('GET', '/api/session/others')).status).toBe(404);
  expect((await send('DELETE', '/api/session/others', {})).status).toBe(404);
});

test('the log names the address of a failure, never what was typed', async () => {
  const { app, state, written, setup, login } = start();
  state.address = '::ffff:192.0.2.1';
  await setup({ code: 'WRONGCODE' });
  await setup({ password: 'tooshort' });
  await setup();
  await login('a wrong password');
  // The message of a JSON error quotes what it could not read.
  await app.request('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: 'hunter2hunter2',
  });
  const entries = written.map((line) => JSON.parse(line));
  expect(entries).toMatchObject([
    { level: 'warn', event: 'setup_failed', address: '192.0.2.1' },
    { level: 'warn', event: 'login_failed', address: '192.0.2.1' },
  ]);
  for (const secret of ['WRONGCODE', CODE, 'tooshort', PASSWORD, 'a wrong password', 'hunter2']) {
    expect(written.join('\n')).not.toContain(secret);
  }
});

describe('proxy addresses', () => {
  const trusts = (from: string[], address: string) =>
    createProxyCheck({ header: 'Remote-User', from })(address, { 'remote-user': ['someone'] });

  test.each([
    ['10.0.0.2', '10.0.0.2', true],
    ['10.0.0.2', '::ffff:10.0.0.2', true],
    ['10.0.0.2', '10.0.0.3', false],
    ['10.0.0.0/8', '10.200.0.1', true],
    ['10.0.0.0/8', '11.0.0.1', false],
    ['fd00::/8', 'fd12::1', true],
    ['fd00::/8', 'fe80::1', false],
    ['10.0.0.2', '', false],
  ])('%s declared, %s calling: %s', (from, address, expected) =>
    expect(trusts([from], address)).toBe(expected)
  );
});

describe('client address', () => {
  const PROXIES = ['10.0.0.2', '10.0.1.0/24', 'fd00::/8'];
  const PROXY = '10.0.0.2';
  const CLIENT = '198.51.100.7';

  test.each<[string, string, string | undefined, string]>([
    ['one proxy', PROXY, CLIENT, CLIENT],
    ['two proxies', PROXY, `${CLIENT}, 10.0.1.9`, CLIENT],
    ['two proxies of both kinds', 'fd00::2', `${CLIENT},10.0.0.2 , fd12::1`, CLIENT],
    ['what the client wrote stays on the left', PROXY, `192.0.2.66, ${CLIENT}`, CLIENT],
    ['even the address of a proxy', PROXY, `192.0.2.66, 10.0.1.9, ${CLIENT}`, CLIENT],
    ['even nonsense', PROXY, `<script>, , ${CLIENT}`, CLIENT],
    ['a proxy written as IPv6', '::ffff:10.0.0.2', `${CLIENT}, ::ffff:10.0.1.9`, CLIENT],
    ['a proxy written as IPv6, in hexadecimal', PROXY, `${CLIENT}, ::ffff:a00:109`, CLIENT],
    ['an IPv6 client', PROXY, '2001:db8::7', '2001:db8::7'],
    ['no header', PROXY, undefined, PROXY],
    ['an empty header', PROXY, '', PROXY],
    ['nothing after the last comma', PROXY, `${CLIENT},`, PROXY],
    ['a port', PROXY, `${CLIENT}:4711`, PROXY],
    ['an IPv6 address with a port', PROXY, '[2001:db8::7]:4711', PROXY],
    ['a name', PROXY, 'unknown', PROXY],
    ['nonsense before a second proxy', PROXY, `${CLIENT}, unknown, 10.0.1.9`, PROXY],
    ['only proxies', PROXY, '10.0.1.8, 10.0.1.9', PROXY],
    ['a connection from elsewhere', '192.0.2.1', CLIENT, '192.0.2.1'],
    ['a connection without an address', '', CLIENT, ''],
  ])('%s', (_, address, header, expected) =>
    expect(createClientAddress(PROXIES)(address, header)).toBe(expected)
  );

  test('without a declared proxy, the header is ignored', () =>
    expect(createClientAddress([])(PROXY, CLIENT)).toBe(PROXY));

  // The limit and Fail2ban compare text: one client must have one address.
  test.each([
    ['2001:0DB8:0:0::7', '2001:db8::7'],
    ['::ffff:c633:6407', '::ffff:198.51.100.7'],
  ])('%s is given as %s', (header, expected) =>
    expect(createClientAddress(PROXIES)(PROXY, header)).toBe(expected)
  );
});

describe('behind a declared proxy', () => {
  const OWNER = '198.51.100.7';
  const OTHER = '203.0.113.9';

  // Wrong setup codes count like wrong passwords, without the slow hash.
  function behind(env: Record<string, string> = { TRUSTED_PROXIES: '10.0.0.2' }) {
    const server = start({ env });
    server.state.address = '::ffff:10.0.0.2';
    const attempt = async (forwardedFor: string) => {
      const body = { code: 'x', password: PASSWORD, language: 'fr' };
      const headers = { 'X-Forwarded-For': forwardedFor };
      return (await server.send('POST', '/api/setup', body, headers)).status;
    };
    return { ...server, attempt };
  }

  test('five failures block their client only, and the log names it', async () => {
    const { attempt, login, written } = behind();
    for (let i = 0; i < 5; i++) expect(await attempt(`::ffff:${OTHER}`)).toBe(401);
    expect(await attempt(OTHER)).toBe(429);
    expect(await attempt(OWNER)).toBe(401);
    // The same limit for passwords, with the same address.
    expect((await login('wrong', { 'X-Forwarded-For': OTHER })).status).toBe(429);
    expect((await login('wrong', { 'X-Forwarded-For': OWNER })).status).toBe(401);
    expect(written.map((line) => JSON.parse(line).address)).toEqual([
      ...Array<string>(5).fill(OTHER),
      OWNER,
      OWNER,
    ]);
  });

  test('a client that writes the header itself neither escapes nor blocks another', async () => {
    const { attempt } = behind();
    for (let i = 0; i < 5; i++) {
      expect(await attempt(`192.0.2.${i}, ${OWNER}, ${OTHER}`)).toBe(401);
    }
    expect(await attempt(`192.0.2.9, ${OTHER}`)).toBe(429);
    expect(await attempt(`10.0.0.2, ${OTHER}`)).toBe(429);
    expect(await attempt(OWNER)).toBe(401);
  });

  test('from another address, the header changes nothing', async () => {
    const { attempt, state, written } = behind();
    state.address = '10.0.0.3';
    for (let i = 0; i < 5; i++) expect(await attempt(`192.0.2.${i}`)).toBe(401);
    expect(await attempt(OWNER)).toBe(429);
    expect(new Set(written.map((line) => JSON.parse(line).address))).toEqual(new Set(['10.0.0.3']));
  });
});

describe('behind an authentication proxy', () => {
  const PROXY = { AUTH_PROXY_HEADER: 'Remote-User', AUTH_PROXY_FROM: '10.0.0.2' };
  const servers: ReturnType<typeof serve>[] = [];
  let webRoot: string;
  beforeEach(() => {
    webRoot = mkdtempSync(join(tmpdir(), 'aufait-'));
    writeFileSync(join(webRoot, 'index.html'), 'the page');
  });
  afterEach(() => {
    servers.splice(0).forEach((server) => server.close());
    rmSync(webRoot, { recursive: true });
  });

  // A real server: only it can tell a header sent twice from a value with a comma.
  async function open(address: string) {
    const { app, state, stores, written } = start({ hash: passwordHash, env: PROXY, webRoot });
    state.address = address;
    // A session left from before the proxy must not replace the header.
    stores.sessions.valid = () => true;
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
    servers.push(server);
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    const send = async (path: string, user?: string | string[], method = 'GET') => {
      const req = httpRequest({ port, host: '127.0.0.1', path, method });
      if (user !== undefined) req.setHeader('Remote-User', user);
      req.setHeader('Content-Type', 'application/json');
      req.setHeader('Cookie', 'aufait_session=abc');
      // Node does it by itself for a POST, not for a DELETE.
      if (method !== 'GET') req.setHeader('Transfer-Encoding', 'chunked');
      req.end(method === 'GET' ? undefined : '{}');
      const [res] = (await once(req, 'response')) as [IncomingMessage];
      let body = '';
      for await (const chunk of res) body += chunk;
      const json = res.headers['content-type']?.startsWith('application/json');
      return { status: res.statusCode, body: json ? JSON.parse(body) : body };
    };
    return { send, written };
  }

  test('the declared address and the header give access', async () => {
    const { send: get, written } = await open('::ffff:10.0.0.2');
    expect(await get('/api/settings', 'someone')).toMatchObject({ status: 200 });
    expect(await get('/api/settings', 'Someone, Else')).toMatchObject({ status: 200 });
    expect((await get('/api/session', 'someone')).body).toEqual({
      state: 'open',
      demo: false,
      mode: 'proxy',
    });
    expect(written).toEqual([]);
  });

  test.each<[string, string, string | string[] | undefined]>([
    ['another address', '10.0.0.3', 'someone'],
    ['no header', '10.0.0.2', undefined],
    ['an empty header', '10.0.0.2', ''],
    ['the header twice', '10.0.0.2', ['someone', 'admin']],
  ])('%s: the whole API is refused, except the session', async (_, address, user) => {
    const { send: get, written } = await open(address);
    for (const path of ['/api/settings', '/api/unknown']) {
      expect(await get(path, user)).toEqual({ status: 401, body: { error: 'unauthorized' } });
    }
    expect((await get('/api/login', user, 'POST')).status).toBe(401);
    expect((await get('/healthz', user)).status).toBe(200);
    // It explains the refusal, and holds no data.
    for (const path of ['/', '/inbox']) {
      expect(await get(path, user)).toEqual({ status: 200, body: 'the page' });
    }
    // The only request that page makes: the log must name the address all the same.
    written.length = 0;
    expect((await get('/api/session', user)).body).toMatchObject({ state: 'login', mode: 'proxy' });
    expect(written.map((line) => JSON.parse(line))).toMatchObject([
      { level: 'warn', event: 'proxy_refused', address },
    ]);
  });

  // The declared address is that of a connection: a header must not stand for it.
  test('X-Forwarded-For never replaces the address of the connection', async () => {
    for (const [address, forwardedFor, status] of [
      ['10.0.0.9', '10.0.0.2', 401],
      ['10.0.0.2', '198.51.100.7', 200],
    ] as const) {
      const { app, state, written } = start({
        env: { ...PROXY, TRUSTED_PROXIES: address },
      });
      state.address = address;
      const headers = { 'Remote-User': 'someone', 'X-Forwarded-For': forwardedFor };
      const incoming = { headersDistinct: { 'remote-user': ['someone'] } };
      const res = await app.request('/api/settings', { headers }, { incoming });
      expect(res.status).toBe(status);
      // It tells which address to declare.
      expect(written.map((line) => JSON.parse(line).address)).toEqual(
        status === 401 ? [address] : []
      );
    }
  });

  test('there is no password to set or to give', async () => {
    const { send } = await open('10.0.0.2');
    for (const path of ['/api/setup', '/api/login', '/api/logout', '/api/session/password']) {
      expect((await send(path, 'someone', 'POST')).status).toBe(404);
    }
    for (const method of ['GET', 'DELETE']) {
      expect((await send('/api/session/others', 'someone', method)).status).toBe(404);
    }
  });
});
