/** The API with what it needs to reach a forge: the fake GitHub, a real vault and a real database. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { createApp } from '../../src/server/app.ts';
import { createSnapshot } from '../../src/server/collect/snapshot.ts';
import { openDatabase } from '../../src/server/db/database.ts';
import { tokenContext } from '../../src/server/db/sources.ts';
import { createStores } from '../../src/server/db/stores.ts';
import { startDemo } from '../../src/server/demo.ts';
import { readEnv } from '../../src/server/env.ts';
import { createHttp } from '../../src/server/forges/http.ts';
import { connectors } from '../../src/server/forges/registry.ts';
import { createLogger } from '../../src/server/log.ts';
import { createVault } from '../../src/server/secrets.ts';
import type { SourceView } from '../../src/shared/sources.ts';
import { startFakeForge } from '../fake-forge/server.ts';
import { NOW, repo, TOKEN, token, world } from '../fake-forge/world.ts';

export const PENDING = 'pending-token-of-ann';
/** Reads the repositories of ann, and not yet those of acme. */
export const PARTIAL = 'partial-token-of-ann';
export const NEXT = 'next-token-of-ann';
export const WRONG = 'wrong-token-of-nobody';
export const TOKENS = [TOKEN, PENDING, PARTIAL, NEXT, WRONG];
export const EXPIRES = Date.UTC(2026, 11, 31);
export const QUOTA = {
  graphql: { used: 212, limit: 1000 },
  rest: { used: 3, limit: 1000 },
  resetAt: NOW + 60_000,
};

/** All that the tests of a file made the server say: answers with their headers, and the log. */
export const produced: string[] = [];

export async function startApi({ demo = 'off', signedIn = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aufait-'));
  const forge = await startFakeForge(
    world({
      tokens: {
        [TOKEN]: token(),
        [NEXT]: token(),
        [PENDING]: token({ state: 'pending' }),
        [PARTIAL]: token({ owners: ['ann'] }),
      },
      repos: [repo(1), repo(2), repo(3, { owner: 'ann', ownerType: 'User' })],
    })
  );
  const db = openDatabase(':memory:');
  onTestFinished(async () => {
    db.close();
    rmSync(dir, { recursive: true });
    await forge.close();
  });

  const env = readEnv({ DEMO: demo });
  const stores = createStores(db);
  if (signedIn) stores.sessions.valid = () => true;
  const log = createLogger('debug', (line) => produced.push(line));
  const vaultOf = (secret: string) => createVault(secret.repeat(32), dir, log);
  const vault = vaultOf('a');
  const now = () => NOW;
  const http = () =>
    createHttp({
      fetch,
      budget: { take: async () => {}, giveBack: () => {}, report: () => {} },
      signal: new AbortController().signal,
      now,
    });
  const collector = {
    requested: [] as string[],
    request: (id: string) => void collector.requested.push(id),
    stop: async () => {},
    quota: () => QUOTA,
  };
  const snapshot =
    env.demo === 'off' ? createSnapshot(stores, now) : startDemo(env.demo, stores, now);
  const app = createApp({
    env,
    stores,
    snapshot,
    now,
    log,
    setupCode: null,
    remoteAddress: () => '192.0.2.1',
    webRoot: null,
    sources: env.demo === 'off' ? { vault, connectors, http, collector } : null,
  });

  async function send<T = unknown>(method: string, path: string, body?: unknown, headers = {}) {
    const res = await app.request(path, {
      method,
      headers: { Cookie: 'aufait_session=abc', 'Content-Type': 'application/json', ...headers },
      ...(body !== undefined && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
    const text = await res.text();
    produced.push(text, JSON.stringify([...res.headers]));
    return { status: res.status, body: (text === '' ? null : JSON.parse(text)) as T };
  }

  const ADD = {
    kind: 'github',
    name: 'Work',
    baseUrl: forge.url,
    publicUrl: 'https://code.example.com',
    token: TOKEN,
    owners: [{ login: 'acme', mode: 'all' }],
    everyMinutes: 10,
  };
  const add = async (fields = {}) => {
    const { body } = await send<SourceView>('POST', '/api/sources', { ...ADD, ...fields });
    collector.requested = [];
    return body;
  };
  const stored = (id: string) => stores.sources.all().find((source) => source.id === id)!;
  /** The tokens of a source as the collection would read them. */
  const tokens = (id: string, by = vault) => {
    const source = stored(id);
    const open = (sealed: Uint8Array) => by.open(sealed, tokenContext(source));
    return { now: open(source.token), next: source.nextToken && open(source.nextToken) };
  };
  /** What a collection leaves: the repositories that this token reads. */
  async function collect(id: string, as = TOKEN) {
    const { baseUrl } = stored(id);
    const connection = connectors.github!.connect({ baseUrl, token: as }, http());
    stores.forge.saveRepos(id, await connection.repos());
  }
  const host = new URL(forge.url).host;
  return {
    ...{ app, db, stores, snapshot, forge, world: forge.world, host, vault, vaultOf, collector },
    ...{ send, ADD, add, stored, tokens, collect },
  };
}
export type Api = Awaited<ReturnType<typeof startApi>>;
