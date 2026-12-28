import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { createApp } from './app.ts';
import { DataDirError, openDatabase } from './db/database.ts';
import { createStores } from './db/stores.ts';
import { EnvError, readEnv } from './env.ts';
import { createLogger } from './log.ts';

// Before any file is created: the database holds the password hash.
process.umask(0o077);

const STOP_TIMEOUT_MS = 5000;

// Without the characters that look alike: this code is read and typed.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function createSetupCode(): string {
  return Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
}

function start(): void {
  const env = readEnv(process.env);
  const log = createLogger(env.logLevel);
  const db = openDatabase(join(env.dataDir, 'aufait.db'));
  const stores = createStores(db);
  const setupCode = env.proxy || stores.auth.hash() !== null ? null : createSetupCode();
  const webRoot = join(import.meta.dirname, '../../dist/web');

  const app = createApp({
    env,
    stores,
    now: Date.now,
    log,
    setupCode,
    remoteAddress: (c) => getConnInfo(c).remote.address ?? '',
    webRoot: existsSync(webRoot) ? webRoot : null,
  });
  const server = serve({ fetch: app.fetch, port: env.port }, () => {
    log.info('started', { port: env.port });
    // Whatever the level: without this code, nobody can sign in.
    if (setupCode) createLogger('info').info('setup_code', { code: setupCode });
  });

  process.on('SIGTERM', () => {
    server.close(() => db.close());
    // A client that never finishes its request would hold the server up.
    setTimeout(() => {
      if ('closeAllConnections' in server) server.closeAllConnections();
    }, STOP_TIMEOUT_MS).unref();
  });
}

try {
  start();
} catch (error) {
  if (!(error instanceof EnvError || error instanceof DataDirError)) throw error;
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
