import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createApp } from '../../src/server/app.ts';
import { openDatabase } from '../../src/server/db/database.ts';
import { createStores } from '../../src/server/db/stores.ts';
import { readEnv } from '../../src/server/env.ts';
import { createLogger } from '../../src/server/log.ts';
import { DEFAULT_SETTINGS } from '../../src/shared/settings.ts';

function start(webRoot: string | null = null) {
  const stores = createStores(openDatabase(':memory:'));
  stores.sessions.valid = () => true;
  const written: string[] = [];
  const app = createApp({
    env: readEnv({}),
    stores,
    snapshot: () => ({ repos: [], items: [], spaces: [], sources: [] }),
    now: () => Date.UTC(2026, 0, 15, 12),
    log: createLogger('debug', (line) => written.push(line)),
    setupCode: null,
    remoteAddress: () => '192.0.2.1',
    webRoot,
    sources: null,
  });
  const send = (method: string, path: string, body?: string, headers = {}) =>
    app.request(path, {
      method,
      headers: { Cookie: 'aufait_session=abc', 'Content-Type': 'application/json', ...headers },
      ...(body !== undefined && { body }),
    });
  return { stores, written, send };
}

describe('settings', () => {
  test('are read, then changed in part', async () => {
    const { send } = start();
    expect(await (await send('GET', '/api/settings')).json()).toEqual(DEFAULT_SETTINGS);
    const expected = {
      ...DEFAULT_SETTINGS,
      general: { language: 'en', weeks: 12, home: 'overview' },
    };
    const res = await send('PATCH', '/api/settings', '{"general":{"language":"en"}}');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(expected);
    expect(await (await send('GET', '/api/settings')).json()).toEqual(expected);
  });

  test('the look of the boxes is one of three', async () => {
    const { stores, send } = start();
    const patch = (boxes: string) =>
      send('PATCH', '/api/settings', JSON.stringify({ overview: { boxes } }));
    expect((await patch('rings')).status).toBe(200);
    expect((await patch('pies')).status).toBe(400);
    expect(stores.settings.get().overview).toEqual({ boxes: 'rings', hidden: [] });
  });

  test.each(['{"general":{"language":"xx"}}', '{"nothing":{}}', '[]', 'null', '{', ''])(
    'the change %s is refused',
    async (body) => {
      const { stores, send } = start();
      const res = await send('PATCH', '/api/settings', body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_input' });
      expect(stores.settings.get()).toEqual(DEFAULT_SETTINGS);
    }
  );
});

describe('writes', () => {
  // What a form or a script of another site can send without asking first.
  test.each([
    'text/plain',
    'application/x-www-form-urlencoded',
    'multipart/form-data; boundary=x',
    'text/plain; application/json',
    'application/jsonp',
    '',
  ])('of the type "%s" are refused', async (type) => {
    const { stores, send } = start();
    const body = '{"general":{"language":"en"}}';
    for (const path of ['/api/settings', '/api/login', '/api/unknown']) {
      const res = await send('PATCH', path, body, { 'Content-Type': type });
      expect(res.status).toBe(415);
      expect(await res.json()).toEqual({ error: 'unsupported_media_type' });
    }
    expect(stores.settings.get()).toEqual(DEFAULT_SETTINGS);
  });

  test('the type may name its charset, in any case', async () => {
    const res = await start().send('PATCH', '/api/settings', '{}', {
      'Content-Type': 'Application/JSON; charset=utf-8',
    });
    expect(res.status).toBe(200);
  });

  test.each(['cross-site', 'same-site', 'none', 'unheard-of'])(
    'that a browser says are "%s" are refused',
    async (site) => {
      const { stores, send } = start();
      const body = '{"general":{"language":"en"}}';
      const res = await send('PATCH', '/api/settings', body, { 'Sec-Fetch-Site': site });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'unauthorized' });
      expect(stores.settings.get()).toEqual(DEFAULT_SETTINGS);
    }
  );

  // A proxy that ends HTTPS makes Origin differ from the address seen here, and
  // some clients send neither header.
  test.each<[string, Record<string, string>]>([
    ['from the interface', { 'Sec-Fetch-Site': 'same-origin', Origin: 'http://localhost' }],
    ['behind a proxy', { 'Sec-Fetch-Site': 'same-origin', Origin: 'https://aufait.example' }],
    ['without Origin nor Sec-Fetch-Site', {}],
  ])('%s are accepted', async (_, headers) => {
    expect((await start().send('PATCH', '/api/settings', '{}', headers)).status).toBe(200);
  });

  test('reading from another site is only up to the browser', async () => {
    const res = await start().send('GET', '/api/session', undefined, {
      'Sec-Fetch-Site': 'cross-site',
    });
    expect(res.status).toBe(200);
  });

  // The JSON rule holds because a browser asks first, and is never told yes.
  test('no answer allows another site, not even to a preflight', async () => {
    const { send } = start();
    const Origin = 'https://other.example';
    for (const path of ['/api/login', '/api/settings', '/api/unknown', '/healthz', '/']) {
      for (const method of ['OPTIONS', 'GET', 'PATCH']) {
        const { headers } = await send(method, path, method === 'PATCH' ? '{}' : undefined, {
          Origin,
          'Access-Control-Request-Method': 'PATCH',
          'Access-Control-Request-Headers': 'content-type',
        });
        const allowed = [...headers.keys()].filter((name) => name.startsWith('access-control-'));
        expect(allowed).toEqual([]);
      }
    }
  });

  test('a body that is too large is refused', async () => {
    const res = await start().send('PATCH', '/api/settings', ' '.repeat(300_000));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'invalid_input' });
  });
});

test('an exception gives nothing away, except to the log', async () => {
  const { stores, written, send } = start();
  stores.settings.get = () => {
    throw new Error('disk /secret/path is gone');
  };
  const res = await send('GET', '/api/settings');
  expect(res.status).toBe(500);
  expect(await res.text()).toBe('{"error":"internal"}');
  expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
  expect(written.map((line) => JSON.parse(line))).toMatchObject([
    { level: 'error', event: 'request_failed', error: { message: 'disk /secret/path is gone' } },
  ]);
});

test('an unknown address of the API is not found', async () => {
  const res = await start().send('GET', '/api/unknown');
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: 'not_found' });
});

test('the headers restrict what a page can do', async () => {
  const { headers } = await start().send('GET', '/api/session');
  const policy = headers.get('content-security-policy')?.split('; ');
  for (const directive of [
    "default-src 'none'",
    "script-src 'self'",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ]) {
    expect(policy).toContain(directive);
  }
  expect(headers.get('x-content-type-options')).toBe('nosniff');
  expect(headers.get('referrer-policy')).toBe('no-referrer');
  // Whoever ends HTTPS decides for how long it is mandatory.
  expect(headers.has('strict-transport-security')).toBe(false);
});

// Without this, a proxy told to cache what does not refuse it (proxy_cache_valid
// in nginx) would hand my lists to someone who is not signed in.
test('no cache may keep an answer of the API', async () => {
  const { stores, send } = start();
  const cacheOf = async (path: string) => (await send('GET', path)).headers.get('cache-control');
  for (const path of ['/api/session', '/api/overview', '/api/settings', '/api/unknown']) {
    expect(await cacheOf(path)).toBe('no-store');
  }
  stores.sessions.valid = () => false;
  expect(await cacheOf('/api/overview')).toBe('no-store');
});

describe('the interface', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'aufait-'));
    const webRoot = join(dir, 'web');
    mkdirSync(join(webRoot, 'assets'), { recursive: true });
    writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>page</title>');
    writeFileSync(join(webRoot, 'assets', 'app.js'), 'run()');
    writeFileSync(join(dir, 'private'), 'private');
  });
  afterEach(() => rmSync(dir, { recursive: true }));

  test('its files are served, and any other address is its page', async () => {
    const { send } = start(join(dir, 'web'));
    const script = await send('GET', '/assets/app.js');
    expect(script.headers.get('content-type')).toMatch(/javascript/);
    expect(await script.text()).toBe('run()');
    for (const path of ['/', '/inbox', '/settings/general', '/apiary']) {
      const res = await send('GET', path);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/html/);
      expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(await res.text()).toContain('<title>page</title>');
    }
  });

  test.each(['/..%2fprivate', '/%2e%2e/private', '/assets/..%2f..%2fprivate', '/..%5cprivate'])(
    '%s does not leave its folder',
    async (path) => {
      const res = await start(join(dir, 'web')).send('GET', path);
      expect(await res.text()).not.toBe('private');
    }
  );

  test('the API and the writes never get the page', async () => {
    const { send } = start(join(dir, 'web'));
    expect((await send('GET', '/api/unknown')).status).toBe(404);
    expect((await send('POST', '/inbox', '{}')).status).toBe(404);
  });

  test('without its files, there is no page', async () => {
    const res = await start().send('GET', '/');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });
});
