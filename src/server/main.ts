import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { createApp } from './app.ts';
import { createSnapshot } from './collect/snapshot.ts';
import { DataDirError, openDatabase } from './db/database.ts';
import { createStores } from './db/stores.ts';
import { startDemo } from './demo.ts';
import { EnvError, readEnv } from './env.ts';
import { createHttp } from './forges/http.ts';
import { connectors } from './forges/registry.ts';
import { createLogger } from './log.ts';
import type { SourceAccess } from './routes/sources.ts';
import { createVault } from './secrets.ts';

// Before any file is created: the database holds the password hash.
process.umask(0o077);

const STOP_TIMEOUT_MS = 5000;

// Nothing collects yet, and nothing counts what is asked of a forge.
const NO_COLLECTOR: SourceAccess['collector'] = {
  request() {},
  async stop() {},
  quota: () => null,
};
const NO_LIMIT = { take: async () => {}, report() {} };

// Without the characters that look alike: this code is read and typed.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function createSetupCode(): string {
  return Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
}

function start(): void {
  const env = readEnv(process.env);
  const log = createLogger(env.logLevel);
  const demo = env.demo !== 'off';
  // A demonstration lets anyone in: it must never open the real file.
  const db = openDatabase(demo ? ':memory:' : join(env.dataDir, 'aufait.db'));
  const stores = createStores(db);
  const snapshot =
    env.demo === 'off' ? createSnapshot(stores, Date.now) : startDemo(env.demo, stores, Date.now);
  const stopping = new AbortController();
  const sources: SourceAccess | null = demo
    ? null
    : {
        vault: createVault(env.appSecret, env.dataDir, log),
        connectors,
        http: () => createHttp({ fetch, budget: NO_LIMIT, signal: stopping.signal, now: Date.now }),
        collector: NO_COLLECTOR,
      };
  const needsSetup = !demo && !env.proxy && stores.auth.hash() === null;
  const setupCode = needsSetup ? createSetupCode() : null;
  const webRoot = join(import.meta.dirname, '../../dist/web');

  const app = createApp({
    env,
    stores,
    snapshot,
    now: Date.now,
    log,
    setupCode,
    remoteAddress: (c) => getConnInfo(c).remote.address ?? '',
    webRoot: existsSync(webRoot) ? webRoot : null,
    sources,
  });
  const server = serve({ fetch: app.fetch, port: env.port }, () => {
    log.info('started', { port: env.port });
    // Whatever the level: without this code, nobody can sign in.
    if (setupCode) createLogger('info').info('setup_code', { code: setupCode });
  });

  const stop = () => {
    // Fails for a second signal: the first one closes the database.
    server.close((error) => {
      if (!error) db.close();
    });
    // A client that never finishes its request would hold the server up, and so would a forge that
    // does not answer. What waits for one must not go on once the database is closed.
    setTimeout(() => {
      stopping.abort();
      if ('closeAllConnections' in server) server.closeAllConnections();
    }, STOP_TIMEOUT_MS).unref();
  };
  process.on('SIGTERM', stop);
  // Ctrl+C. As process 1 of a container, nothing stops it by default.
  process.on('SIGINT', stop);
}

try {
  start();
} catch (error) {
  if (!(error instanceof EnvError || error instanceof DataDirError)) throw error;
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
