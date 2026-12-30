import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { createApp } from './app.ts';
import { createBudgets } from './collect/budget.ts';
import { type Collector, createCollector } from './collect/scheduler.ts';
import { createSnapshot } from './collect/snapshot.ts';
import { DataDirError, openDatabase } from './db/database.ts';
import { hostOf } from './db/sources.ts';
import { createStores } from './db/stores.ts';
import { startDemo } from './demo.ts';
import { EnvError, readEnv } from './env.ts';
import { createHttp } from './forges/http.ts';
import { connectors } from './forges/registry.ts';
import { startHeartbeat } from './heartbeat.ts';
import { createLogger } from './log.ts';
import { metricsApp } from './metrics.ts';
import type { SourceAccess } from './routes/sources.ts';
import { createVault } from './secrets.ts';

// Before any file is created: the database holds the password hash.
process.umask(0o077);

const STOP_TIMEOUT_MS = 5000;

// Without the characters that look alike: this code is read and typed.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function createSetupCode(): string {
  return Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
}

/** A port that is taken ends the process, with a message that says which variable to change. */
function listen(variable: string, port: number, fetch: Parameters<typeof serve>[0]['fetch']) {
  const server = serve({ fetch, port });
  const ready = once(server, 'listening').catch((error: NodeJS.ErrnoException) => {
    process.stderr.write(`Cannot listen on ${variable} ${port}: ${error.code}\n`);
    process.exit(1);
  });
  return { server, ready };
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
  // A demonstration reaches no forge: it has no vault, and nothing collects.
  let sources: SourceAccess | null = null;
  let collector: Collector | null = null;
  if (!demo) {
    const vault = createVault(env.appSecret, env.dataDir, log);
    const budgets = createBudgets(Date.now);
    collector = createCollector({
      stores,
      snapshot,
      vault,
      connectors,
      budgets,
      now: Date.now,
      log,
    });
    sources = {
      vault,
      connectors,
      http: (baseUrl, login) => {
        // Unknown account: an allowance of its own, or one spent token would have the next refused.
        const own = login === null ? createBudgets(Date.now) : budgets;
        const budget = own.of(hostOf(baseUrl), login ?? '');
        return createHttp({ fetch, budget, signal: stopping.signal, now: Date.now });
      },
      collector,
    };
  }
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
    stopping: stopping.signal,
  });
  const main = listen('PORT', env.port, app.fetch);
  const metrics =
    env.metricsPort === null
      ? null
      : listen('METRICS_PORT', env.metricsPort, metricsApp(snapshot, log).fetch);
  const listening = metrics ? [main, metrics] : [main];

  let heartbeat: ReturnType<typeof startHeartbeat> | null = null;
  let stopped = false;
  // Only once every port is ours: a start that fails must not tell anyone that all is well.
  void Promise.all(listening.map(({ ready }) => ready)).then(() => {
    if (stopped) return;
    log.info('started', { port: env.port });
    // Whatever the level: without this code, nobody can sign in.
    if (setupCode) createLogger('info').info('setup_code', { code: setupCode });
    collector?.start();
    heartbeat = startHeartbeat({ stores, snapshot, now: Date.now, log, demo });
  });

  const stop = () => {
    // A second signal changes nothing: the first one is being handled.
    if (stopped) return;
    stopped = true;
    heartbeat?.stop();
    const closed = listening.map(
      ({ server }) => new Promise<void>((done) => server.close(() => done()))
    );
    // Once nothing can write any more.
    void Promise.all([...closed, collector?.stop()]).then(() => db.close());
    // A client that never finishes its request would hold the server up, and so would a forge that
    // does not answer. What waits for one must not go on once the database is closed.
    setTimeout(() => {
      stopping.abort();
      for (const { server } of listening) {
        if ('closeAllConnections' in server) server.closeAllConnections();
      }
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
