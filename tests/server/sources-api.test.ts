import { describe, expect, test, vi } from 'vitest';
import type { Overview } from '../../src/shared/api.ts';
import type { ForgeKind, RepoSetting, SourceTest, SourceView } from '../../src/shared/sources.ts';
import { NOW, repo, TOKEN } from '../fake-forge/world.ts';
import {
  type Api,
  EXPIRES,
  NEXT,
  PARTIAL,
  PENDING,
  produced,
  QUOTA,
  startApi,
  TOKENS,
  WRONG,
} from './api-harness.ts';

const refused = (status: number, error: string, more = {}) => ({
  status,
  body: { error, ...more },
});
const INVALID = refused(400, 'invalid_input');
const NOT_FOUND = refused(404, 'not_found');

test('nothing answers without a session, but what opens one', async () => {
  const { app, send, stores } = await startApi({ signedIn: false });
  const open = ['GET /api/session', 'POST /api/setup', 'POST /api/login'];
  // Read from the application: a new route comes here by itself.
  const routes = app.routes
    .filter(({ method, path }) => method !== 'ALL' && path.startsWith('/api/'))
    .map(({ method, path }) => `${method} ${path.replace(/:\w+(\{[^}]+\})?/g, '1')}`)
    .filter((route) => !open.includes(route));
  expect(routes).toEqual(
    expect.arrayContaining([
      'GET /api/forges',
      'GET /api/forges/1/new-token-url',
      'GET /api/sources',
      'POST /api/sources/test',
      'POST /api/sources',
      'PATCH /api/sources/1',
      'DELETE /api/sources/1',
      'PUT /api/sources/1/token',
      'DELETE /api/sources/1/token/next',
      'POST /api/sources/1/token/next/use',
      'POST /api/sources/1/collect',
      'GET /api/repos',
      'PATCH /api/repos/1',
    ])
  );
  for (const route of routes) {
    const [method, path] = route.split(' ') as [string, string];
    const body = method === 'GET' ? undefined : { token: TOKEN };
    expect(await send(method, path, body), route).toEqual(refused(401, 'unauthorized'));
  }
  expect(stores.sources.all()).toEqual([]);
});

describe('the forges', () => {
  test('are those of the registry', async () => {
    const { send } = await startApi();
    const { body } = await send<ForgeKind[]>('GET', '/api/forges');
    expect(body).toEqual([{ kind: 'github', defaultUrl: 'https://github.com' }]);
  });

  test('give the page that creates a token', async () => {
    const { send } = await startApi();
    const path = '/api/forges/github/new-token-url?baseUrl=https://github.com&name=Work';
    const read = async (query: string) => {
      const { body } = await send<{ url: string }>('GET', path + query);
      return new URL(body.url).searchParams;
    };
    expect((await read('')).get('name')).toBe('Work');
    expect((await read('')).get('target_name')).toBeNull();
    const asked = await read('&owner=acme&ownerKind=org');
    expect([asked.get('target_name'), asked.get('expires_in')]).toEqual(['acme', '90']);
  });

  test.each([
    '/api/forges/gitlab/new-token-url?baseUrl=https://code.example&name=Work',
    '/api/forges/toString/new-token-url?baseUrl=https://code.example&name=Work',
    '/api/forges/github/new-token-url?name=Work',
    '/api/forges/github/new-token-url?baseUrl=https://code.example&name=Work&owner=acme',
  ])('%s is refused', async (path) => {
    expect(await (await startApi()).send('GET', path)).toEqual(INVALID);
  });
});

describe('trying a token', () => {
  const tryIt = ({ send, ADD }: Api, fields = {}) =>
    send<SourceTest>('POST', '/api/sources/test', {
      ...{ kind: ADD.kind, baseUrl: ADD.baseUrl, token: ADD.token },
      ...fields,
    });

  test('tells the account, its rights, and the owners with their repositories', async () => {
    const api = await startApi();
    expect(await tryIt(api)).toEqual({
      status: 200,
      body: {
        login: 'ann',
        rights: 'unverifiable',
        expiresAt: EXPIRES,
        owners: [
          { login: 'acme', kind: 'org', repos: 2, taken: false },
          { login: 'ann', kind: 'user', repos: 1, taken: false },
        ],
      },
    });
    expect(api.stores.sources.all()).toEqual([]);
    expect(api.collector.requested).toEqual([]);
  });

  test('an owner that a source of this forge reads is taken, whatever its case', async () => {
    const api = await startApi();
    await api.add({ owners: [{ login: 'ACME', mode: 'all' }] });
    const { body } = await tryIt(api);
    expect(body).toMatchObject({
      owners: [
        { login: 'acme', taken: true },
        { login: 'ann', taken: false },
      ],
    });
  });

  test('the same name on another forge is another owner', async () => {
    const api = await startApi();
    api.stores.sources.add({
      ...{ kind: 'github', name: 'Other', everyMinutes: 10, warnDays: 30, addedAt: NOW },
      ...{ baseUrl: 'https://code.example', publicUrl: 'https://code.example' },
      owners: [{ login: 'acme', kind: 'org', mode: 'all' }],
      sealToken: () => new Uint8Array(1),
    });
    expect((await tryIt(api)).body).toMatchObject({ owners: [{ taken: false }, { taken: false }] });
  });

  test.each<[string, object, string]>([
    ['that waits for an approval', { token: PENDING }, 'no_access'],
    ['that is refused', { token: WRONG }, 'unauthorized'],
    ['for a forge that does not answer', { baseUrl: 'http://127.0.0.1:1' }, 'unreachable'],
  ])('one %s says so', async (_, fields, problem) => {
    expect(await tryIt(await startApi(), fields)).toEqual({ status: 200, body: { problem } });
  });

  // Not `no_access`: that one can be added all the same, and is waiting for somebody.
  test('an address where there is no such forge is an error of the forge', async () => {
    const api = await startApi();
    const answer = await tryIt(api, { baseUrl: `${api.forge.url}/elsewhere` });
    expect(answer).toEqual({ status: 200, body: { problem: 'forge_error' } });
  });

  test.each<object>([{ kind: 'gitlab' }, { kind: '__proto__' }, { token: 'a b' }, { baseUrl: '' }])(
    '%o is refused',
    async (fields) => expect(await tryIt(await startApi(), fields)).toEqual(INVALID)
  );
});

describe('adding a source', () => {
  test('answers with all of it but its token, and starts reading', async () => {
    const { send, ADD, stores, collector, tokens } = await startApi();
    const { status, body } = await send<SourceView>('POST', '/api/sources', ADD);
    expect(status).toBe(201);
    const { newTokenUrl, ...rest } = body;
    expect(rest).toStrictEqual({
      id: '1',
      name: 'Work',
      kind: 'github',
      paused: false,
      lastSuccessAt: null,
      unreadableRepos: 0,
      problem: null,
      progress: { done: 0, total: 0 },
      token: { expiresAt: EXPIRES, expiry: 'ok', approval: true, replacement: null },
      baseUrl: ADD.baseUrl,
      publicUrl: ADD.publicUrl,
      everyMinutes: 10,
      warnDays: 30,
      me: 'ann',
      rights: 'unverifiable',
      quota: QUOTA,
      owners: [{ login: 'acme', kind: 'org', mode: 'all' }],
    });
    // For a browser, which may not reach the address that the server calls.
    expect(newTokenUrl).toMatch(/^https:\/\/code\.example\.com\/.*target_name=acme/);
    expect(tokens('1')).toEqual({ now: TOKEN, next: null });
    expect(collector.requested).toEqual(['1']);
    expect(stores.sources.all()[0]?.addedAt).toBe(NOW);
  });

  test('an owner takes its name and its kind from the forge', async () => {
    const { add } = await startApi();
    const { owners, warnDays } = await add({ owners: [{ login: 'ANN', mode: 'all' }] });
    expect(owners).toEqual([{ login: 'ann', kind: 'user', mode: 'all' }]);
    expect(warnDays).toBe(14);
  });

  test('a token that waits for an approval does not prevent it', async () => {
    const { send, ADD, collector } = await startApi();
    const owners = [
      { login: 'Ann', mode: 'all' },
      { login: 'globex', mode: 'involved' },
    ];
    const { status, body } = await send<SourceView>('POST', '/api/sources', {
      ...{ ...ADD, token: PENDING, owners },
    });
    expect(status).toBe(201);
    // The forge does not list them: what is not my account is an organisation.
    expect(body.owners.map(({ login, kind }) => [login, kind])).toEqual([
      ['Ann', 'user'],
      ['globex', 'org'],
    ]);
    expect(body.warnDays).toBe(30);
    expect(collector.requested).toEqual(['1']);
  });

  test('an owner that another source reads is refused', async () => {
    const { send, add, ADD, stores, collector } = await startApi();
    await add();
    const owners = [
      { login: 'ann', mode: 'all' },
      { login: 'Acme', mode: 'all' },
    ];
    expect(await send('POST', '/api/sources', { ...ADD, owners })).toEqual(
      refused(409, 'owner_taken')
    );
    expect(stores.sources.all()).toHaveLength(1);
    expect(collector.requested).toEqual([]);
  });

  test.each<[string, object, string]>([
    ['refuses the token', { token: WRONG }, 'unauthorized'],
    ['does not answer', { baseUrl: 'http://127.0.0.1:1' }, 'unreachable'],
  ])('nothing is added when the forge %s', async (_, fields, problem) => {
    const { send, ADD, stores, collector } = await startApi();
    expect(await send('POST', '/api/sources', { ...ADD, ...fields })).toEqual(
      refused(422, 'forge_failed', { problem })
    );
    expect(stores.sources.all()).toEqual([]);
    expect(collector.requested).toEqual([]);
    // Without a word on the address nor the token, the log says which call failed.
    expect(produced.at(-3)).toContain('"message":"user: ');
  });

  test('a forge that has had enough says until when', async () => {
    const { send, ADD, world, stores } = await startApi();
    world.fault = () => 'rateLimited';
    const { status, body } = await send('POST', '/api/sources', ADD);
    expect(status).toBe(422);
    expect(body).toEqual({
      error: 'forge_failed',
      problem: 'rate_limited',
      resumeAt: expect.any(Number),
    });
    expect(stores.sources.all()).toEqual([]);
  });

  test.each<object>([{ owners: [] }, { kind: 'gitlab' }, { kind: 'constructor' }, { name: '' }])(
    'with %o is refused',
    async (fields) => {
      const { send, ADD, forge } = await startApi();
      expect(await send('POST', '/api/sources', { ...ADD, ...fields })).toEqual(INVALID);
      expect(forge.requests).toEqual([]);
    }
  );

  test('a body that is not JSON is refused, and not repeated', async () => {
    const { send } = await startApi();
    expect(await send('POST', '/api/sources', `{"token":"${TOKEN}"`)).toEqual(INVALID);
  });

  test('all or nothing, when the disk is full', async () => {
    const { send, ADD, stores } = await startApi();
    stores.sources.saveRun = () => {
      throw new Error('database or disk is full');
    };
    expect(await send('POST', '/api/sources', ADD)).toEqual(refused(500, 'internal'));
    expect(stores.sources.all()).toEqual([]);
  });
});

describe('the list of the sources', () => {
  test('has what the last collections found, and nothing of a token, even sealed', async () => {
    const { send, add, stores, vault } = await startApi();
    expect((await send('GET', '/api/sources')).body).toEqual([]);
    const added = await add();
    stores.sources.setNextToken(added.id, vault.seal(NEXT, 'anything'));
    stores.sources.saveRun(added.id, { nextMissing: 2, problem: 'no_access', lastSuccessAt: 5 });
    const { body } = await send<SourceView[]>('GET', '/api/sources');
    expect(body).toStrictEqual([
      {
        ...added,
        problem: 'no_access',
        lastSuccessAt: 5,
        progress: null,
        token: { ...added.token, replacement: { missing: 2 } },
      },
    ]);
  });
});

describe('changing a source', () => {
  test('changes what is given, and keeps the rest', async () => {
    const { send, add, collector } = await startApi();
    const before = await add();
    const change = { name: 'Job', everyMinutes: 30, warnDays: 7, paused: true };
    const { status, body } = await send('PATCH', '/api/sources/1', change);
    expect(status).toBe(200);
    expect(body).toEqual({ ...before, ...change, newTokenUrl: expect.any(String) });
    expect(collector.requested).toEqual([]);
  });

  test('its owners keep the kind they are known by', async () => {
    const { send, add, collect, collector } = await startApi();
    await add({ token: PENDING, owners: [{ login: 'globex', mode: 'all' }] });
    await collect('1');
    const owners = [
      { login: 'globex', mode: 'manual' }, // only known from before
      { login: 'ACME', mode: 'involved' }, // from the repositories read
      { login: 'ann', mode: 'all' },
      { login: 'initech', mode: 'all' }, // never seen
    ];
    const { body } = await send<SourceView>('PATCH', '/api/sources/1', { owners });
    expect(body.owners).toEqual([
      { login: 'globex', kind: 'org', mode: 'manual' },
      { login: 'acme', kind: 'org', mode: 'involved' },
      { login: 'ann', kind: 'user', mode: 'all' },
      { login: 'initech', kind: 'org', mode: 'all' },
    ]);
    // What they bring has yet to be read.
    expect(collector.requested).toEqual(['1']);
  });

  test('taking it out of its pause reads it at once', async () => {
    const { send, add, collector } = await startApi();
    await add();
    await send('PATCH', '/api/sources/1', { paused: true });
    expect(collector.requested).toEqual([]);
    await send('PATCH', '/api/sources/1', { paused: false });
    expect(collector.requested).toEqual(['1']);
    // Another tab still shows the paused source.
    await send('PATCH', '/api/sources/1', { paused: false });
    expect(collector.requested).toEqual(['1']);
  });

  test('an owner that another source reads is refused, with the rest of the change', async () => {
    const { send, add, stores } = await startApi();
    await add();
    await add({ name: 'Mine', owners: [{ login: 'ann', mode: 'all' }] });
    const before = stores.sources.all();
    const change = { name: 'Changed', owners: [{ login: 'acme', mode: 'all' }] };
    expect(await send('PATCH', '/api/sources/2', change)).toEqual(refused(409, 'owner_taken'));
    expect(stores.sources.all()).toEqual(before);
  });

  test.each<object>([
    { baseUrl: 'https://other.example' }, // the token would leave for it
    { token: NEXT },
    { owners: [] },
    { everyMinutes: 4 },
  ])('%o is refused', async (change) => {
    const { send, add, stores } = await startApi();
    await add();
    const before = stores.sources.all();
    expect(await send('PATCH', '/api/sources/1', change)).toEqual(INVALID);
    expect(stores.sources.all()).toEqual(before);
  });
});

describe('a new token', () => {
  const put = ({ send }: Api, token: string) =>
    send<SourceView>('PUT', '/api/sources/1/token', { token });

  test('that reads everything is in place at once', async () => {
    const api = await startApi();
    await api.add();
    await api.collect('1');
    api.stores.sources.saveRun('1', { problem: 'unauthorized', resumeAt: NOW + 1, expiresAt: 5 });
    const { status, body } = await put(api, NEXT);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      problem: null,
      token: { expiresAt: EXPIRES, expiry: 'ok', approval: true, replacement: null },
    });
    expect(api.stored('1').resumeAt).toBeNull();
    expect(api.tokens('1')).toEqual({ now: NEXT, next: null });
    expect(api.collector.requested).toEqual(['1']);
  });

  // Those it does not read would be removed: only I can say that they are lost.
  test.each([null, 'unauthorized'] as const)(
    'that misses repositories waits, whatever the old one is worth (%s)',
    async (problem) => {
      const api = await startApi();
      await api.add();
      await api.collect('1');
      api.stores.sources.saveRun('1', { problem });
      const { status, body } = await put(api, PARTIAL);
      expect(status).toBe(200);
      expect(body).toMatchObject({ problem, token: { replacement: { missing: 2 } } });
      expect(api.tokens('1')).toEqual({ now: TOKEN, next: PARTIAL });
      expect(api.stores.forge.repos()).toHaveLength(3);
      expect(api.collector.requested).toEqual([]);
    }
  );

  test('one that has no approval yet misses them all', async () => {
    const api = await startApi();
    await api.add();
    await api.collect('1');
    expect((await put(api, PENDING)).body.token.replacement).toEqual({ missing: 2 });
  });

  test('of another account is refused', async () => {
    const api = await startApi();
    await api.add();
    const before = api.stores.sources.all();
    api.world.me = 'bob';
    expect(await put(api, NEXT)).toEqual(refused(409, 'other_account'));
    expect(api.stores.sources.all()).toEqual(before);
  });

  test('of the same account in another case is not another one', async () => {
    const api = await startApi();
    await api.add();
    api.world.me = 'Ann';
    expect((await put(api, NEXT)).status).toBe(200);
  });

  test('gives its account to a source that had none yet', async () => {
    const api = await startApi();
    await api.add();
    api.stores.sources.saveRun('1', { me: null, rights: null });
    expect((await put(api, NEXT)).body).toMatchObject({ me: 'ann', rights: 'unverifiable' });
  });

  test('that the forge refuses changes nothing', async () => {
    const api = await startApi();
    await api.add();
    const before = api.stores.sources.all();
    expect(await put(api, WRONG)).toEqual(
      refused(422, 'forge_failed', { problem: 'unauthorized' })
    );
    expect(api.stores.sources.all()).toEqual(before);
  });

  test('for a source that is removed while it is tried is not found', async () => {
    const api = await startApi();
    await api.add();
    api.world.fault = ({ path }) => {
      if (path.includes('/user/repos')) api.stores.sources.remove('1');
      return null;
    };
    expect(await put(api, NEXT)).toEqual(NOT_FOUND);
    expect(api.collector.requested).toEqual([]);
  });

  test('repairs a source whose key is lost, and its data are still there', async () => {
    const api = await startApi();
    await api.add();
    await api.collect('1');
    const sealed = api.vaultOf('b').seal(TOKEN, 'whatever');
    api.stores.sources.setToken('1', sealed);
    api.stores.sources.saveRun('1', { problem: 'token_unreadable' });
    expect(() => api.tokens('1')).toThrow('sealed with another key');
    const { body } = await api.send<SourceView[]>('GET', '/api/sources');
    expect(body[0]?.problem).toBe('token_unreadable');
    expect((await api.send<RepoSetting[]>('GET', '/api/repos')).body).toHaveLength(3);

    expect((await put(api, NEXT)).body.problem).toBeNull();
    expect(api.tokens('1').now).toBe(NEXT);
    expect(api.stores.forge.repos()).toHaveLength(3);
  });

  test.each(['', 'a b', 5])('%j is refused', async (token) => {
    const api = await startApi();
    await api.add();
    expect(await api.send('PUT', '/api/sources/1/token', { token })).toEqual(INVALID);
  });

  test('that waits can be put in place all the same', async () => {
    const api = await startApi();
    await api.add();
    await api.collect('1');
    await put(api, PARTIAL);
    api.stores.sources.saveRun('1', { problem: 'unauthorized', resumeAt: NOW + 1, expiresAt: 5 });
    const { status, body } = await api.send('POST', '/api/sources/1/token/next/use', {});
    expect(status).toBe(200);
    // Nothing that was said of the old one, such as its expiry.
    expect(body).toMatchObject({
      ...{ me: 'ann', rights: null, problem: null },
      token: { expiry: 'unknown', replacement: null },
    });
    expect(api.stored('1').resumeAt).toBeNull();
    expect(api.tokens('1')).toEqual({ now: PARTIAL, next: null });
    expect(api.collector.requested).toEqual(['1']);
  });

  test('that does not wait cannot be', async () => {
    const api = await startApi();
    await api.add();
    expect(await api.send('POST', '/api/sources/1/token/next/use', {})).toEqual(NOT_FOUND);
    expect(api.tokens('1').now).toBe(TOKEN);
    expect(api.collector.requested).toEqual([]);
  });

  test('that waits can be given up', async () => {
    const api = await startApi();
    await api.add();
    await api.collect('1');
    await put(api, PARTIAL);
    const { status, body } = await api.send('DELETE', '/api/sources/1/token/next');
    expect(status).toBe(200);
    expect(body).toMatchObject({ token: { replacement: null } });
    expect(api.tokens('1')).toEqual({ now: TOKEN, next: null });
  });
});

test('a collection can be asked for', async () => {
  const { send, add, collector } = await startApi();
  await add();
  expect(await send('POST', '/api/sources/1/collect', {})).toEqual({ status: 204, body: null });
  expect(collector.requested).toEqual(['1']);
});

test('a source is removed with all it brought, once its collection has stopped', async () => {
  const { send, add, collect, collector, stores } = await startApi();
  await add();
  await collect('1');
  const { promise, resolve } = Promise.withResolvers<void>();
  const stop = vi.spyOn(collector, 'stop').mockReturnValue(promise);
  const removal = send('DELETE', '/api/sources/1');
  await vi.waitFor(() => expect(stop).toHaveBeenCalledWith('1'));
  // A collection that is still running writes: it must find its source.
  expect(stores.sources.all()).toHaveLength(1);
  resolve();
  expect(await removal).toEqual({ status: 204, body: null });
  expect([...stores.sources.all(), ...stores.forge.repos()]).toEqual([]);
});

test.each<[string, string, object?]>([
  ['PATCH', '', { name: 'x' }],
  ['DELETE', ''],
  ['PUT', '/token', { token: TOKEN }],
  ['DELETE', '/token/next'],
  ['POST', '/token/next/use', {}],
  ['POST', '/collect', {}],
])('%s /api/sources/:id%s of an unknown source is not found', async (method, path, body) => {
  const { send, add, stores, collector, forge } = await startApi();
  await add();
  const before = [stores.sources.all(), forge.requests.length];
  expect(await send(method, `/api/sources/7${path}`, body)).toEqual(NOT_FOUND);
  expect([stores.sources.all(), forge.requests.length]).toEqual(before);
  expect(collector.requested).toEqual([]);
});

describe('a demonstration', () => {
  test.each(['1', 'empty', 'late'])('DEMO=%s has sources that go with its views', async (demo) => {
    const { send } = await startApi({ demo, signedIn: false });
    const { body: sources } = await send<SourceView[]>('GET', '/api/sources');
    const { body: overview } = await send<Overview>('GET', '/api/overview');
    expect(overview.sources).toHaveLength(2);
    // The same status on both sides, `late` apart, which only the views say.
    expect(sources).toEqual(
      overview.sources.map(({ late, ...status }) => {
        expect(late).toBe(status.problem !== null);
        return expect.objectContaining(status);
      })
    );
    expect(sources.map(({ me, owners }) => [me, owners.length > 0])).toEqual([
      ['rowan-ashby', true],
      ['rowan-ashby', true],
    ]);
  });

  test('writes nothing about them, nor calls a forge', async () => {
    const { send, stores, ADD } = await startApi({ demo: '1' });
    const before = [stores.sources.all(), stores.forge.repos()];
    for (const [method, path, body] of [
      ['POST', '/api/sources/test', ADD],
      ['POST', '/api/sources', ADD],
      ['PATCH', '/api/sources/1', { name: 'x' }],
      ['DELETE', '/api/sources/1'],
      ['PUT', '/api/sources/1/token', { token: TOKEN }],
      ['DELETE', '/api/sources/1/token/next'],
      ['POST', '/api/sources/1/token/next/use', {}],
      ['POST', '/api/sources/1/collect', {}],
      ['PATCH', '/api/repos/github.example.com%2F101', { pinned: true }],
    ] as const) {
      expect(await send(method, path, body), path).toEqual(refused(403, 'demo'));
    }
    expect([stores.sources.all(), stores.forge.repos()]).toEqual(before);
    // Its settings, on the other hand, are for whoever tries it.
    expect((await send('PATCH', '/api/settings', {})).status).toBe(200);
  });

  test('a write from another site is refused as everywhere', async () => {
    const { send } = await startApi({ demo: '1' });
    const from = { 'Sec-Fetch-Site': 'cross-site' };
    expect(await send('DELETE', '/api/sources/1', undefined, from)).toEqual(
      refused(403, 'unauthorized')
    );
  });
});

// Last: it reads what all the tests above made the server say.
test('no token was ever said, in an answer, an error or the log', async () => {
  const { send, ADD, stores, world } = await startApi();
  world.repos.push(repo(4));
  stores.sources.add = () => {
    throw new Error('something unforeseen');
  };
  expect((await send('POST', '/api/sources', ADD)).status).toBe(500);
  const said = produced.join('\n');
  expect(said).toContain('something unforeseen');
  expect(said).toContain('"error":"forge_failed"');
  for (const token of TOKENS) {
    for (const form of ['utf8', 'base64', 'base64url', 'hex'] as const) {
      // Without the end, which depends on what comes after.
      const written = Buffer.from(token).toString(form).slice(0, 18);
      expect(said.includes(written), `${token} in ${form}`).toBe(false);
    }
  }
});
