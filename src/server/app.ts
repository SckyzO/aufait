import type { HttpBindings } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { secureHeaders } from 'hono/secure-headers';
import type { ErrorBody, ErrorCode, HeartbeatTry, Session } from '../shared/api.ts';
import { MAX_IMPORT_BYTES } from '../shared/export.ts';
import type { Snapshot } from '../shared/model.ts';
import { createClientAddress, createProxyCheck } from './auth/proxy.ts';
import { hasSession } from './auth/sessions.ts';
import { plainAddress } from './auth/throttle.ts';
import type { Stores } from './db/stores.ts';
import type { Env } from './env.ts';
import { connectors } from './forges/registry.ts';
import { callHeartbeat } from './heartbeat.ts';
import type { Logger } from './log.ts';
import { cyclesRoutes } from './routes/cycles.ts';
import { dataRoutes } from './routes/data.ts';
import { marksRoutes } from './routes/marks.ts';
import { reposRoutes } from './routes/repos.ts';
import { sessionRoutes } from './routes/session.ts';
import { settingsRoutes } from './routes/settings.ts';
import { type SourceAccess, sourcesRoutes } from './routes/sources.ts';
import { spacesRoutes } from './routes/spaces.ts';
import { viewRoutes } from './routes/view.ts';

const MAX_BODY_BYTES = 256 * 1024;

// Routes only throw a status: this is the one place that words it.
const CODES: Partial<Record<number, ErrorCode>> = {
  400: 'invalid_input',
  401: 'unauthorized',
  403: 'unauthorized',
  404: 'not_found',
  413: 'invalid_input',
  415: 'unsupported_media_type',
};

export function createApp(deps: {
  env: Env;
  /** In memory for a demonstration, which anyone may enter. */
  stores: Stores;
  snapshot: () => Snapshot;
  now: () => number;
  log: Logger;
  /** Null once there is a password. */
  setupCode: string | null;
  /** The address of the connection, never one that a header gives. */
  remoteAddress: (c: Context) => string;
  /** The folder of the built interface. */
  webRoot: string | null;
  /** Null for a demonstration: it shows made-up sources, and reaches no forge. */
  sources: SourceAccess | null;
  /** Aborted when the server stops: what waits for the outside must not go on. */
  stopping?: AbortSignal;
}): Hono {
  const { env, stores, now, log, remoteAddress, webRoot, sources } = deps;
  const demo = env.demo !== 'off';
  const fromProxy = env.proxy && createProxyCheck(env.proxy);
  const mode: Session['mode'] = demo ? 'demo' : fromProxy ? 'proxy' : 'password';

  function isOpen(c: Context): boolean {
    if (demo) return true;
    if (!fromProxy) return hasSession(c, stores.sessions, now());
    const address = remoteAddress(c);
    const open = fromProxy(address, (c.env as HttpBindings).incoming.headersDistinct);
    // Otherwise nothing tells the administrator which address to declare.
    if (!open) log.warn('proxy_refused', { address: plainAddress(address) });
    return open;
  }

  const app = new Hono();

  app.onError((error, c) => {
    if (error instanceof HTTPException) {
      const code = CODES[error.status];
      if (code) return c.json<ErrorBody>({ error: code }, error.status);
    }
    log.error('request_failed', { error });
    return c.json<ErrorBody>({ error: 'internal' }, 500);
  });
  app.notFound((c) => c.json<ErrorBody>({ error: 'not_found' }, 404));

  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'none'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
      xFrameOptions: 'DENY',
      // Up to the proxy, which is what serves HTTPS.
      strictTransportSecurity: false,
    })
  );

  // A cache does not look at the cookie: it would give my lists to anyone.
  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });

  if (sources === null) app.all('/api/data/*', (c) => c.json<ErrorBody>({ error: 'demo' }, 403));

  // Writes from another site. A page can only send JSON there after a preflight,
  // which nothing here ever accepts: never add CORS headers. Hono's csrf() is left
  // out because it only looks at the types of a form, all refused here already.
  app.use('/api/*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      // Absent from plain HTTP and old browsers: the JSON rule then stands alone.
      const site = c.req.header('Sec-Fetch-Site');
      if (site !== undefined && site !== 'same-origin') throw new HTTPException(403);
      const [type = ''] = (c.req.header('Content-Type') ?? '').split(';');
      if (type.trim().toLowerCase() !== 'application/json') throw new HTTPException(415);
    }
    await next();
  });

  const limit = bodyLimit({ maxSize: MAX_BODY_BYTES });
  const importLimit = bodyLimit({ maxSize: MAX_IMPORT_BYTES });
  // An export of many repositories is larger than all else that is sent here. Only once signed in:
  // without a session, no more is read than at any other address.
  app.use('/api/*', (c, next) => {
    const isImport = c.req.method === 'POST' && c.req.path === '/api/data/import';
    return (isImport && sources !== null && isOpen(c) ? importLimit : limit)(c, next);
  });

  app.get('/healthz', (c) => c.json({ status: 'ok' }));

  app.get('/api/session', (c) => {
    const closed = mode === 'password' && stores.auth.hash() === null ? 'setup' : 'login';
    return c.json<Session>({
      state: isOpen(c) ? 'open' : closed,
      demo,
      mode,
    });
  });

  const clientOf = createClientAddress(env.trustedProxies);
  const clientAddress = (c: Context) => clientOf(remoteAddress(c), c.req.header('X-Forwarded-For'));
  const session = mode === 'password' ? sessionRoutes({ ...deps, clientAddress }) : null;
  if (session) app.route('/api', session.signedOut);

  // The rest of the API needs to be signed in. The interface does not: it has no
  // data, and holds the form, or explains why the proxy is refused.
  app.use('/api/*', async (c, next) => {
    if (!isOpen(c)) throw new HTTPException(401);
    await next();
  });

  if (session) app.route('/api', session.signedIn);
  app.route('/api', settingsRoutes(stores));
  app.route('/api', viewRoutes(deps));
  app.route('/api', marksRoutes(deps));
  if (sources === null) {
    app.on(['POST', 'PUT', 'PATCH', 'DELETE'], ['/api/sources/*', '/api/spaces/*'], (c) =>
      c.json<ErrorBody>({ error: 'demo' }, 403)
    );
  }
  app.route('/api', sourcesRoutes({ ...deps, connectors: sources?.connectors ?? connectors }));
  app.route('/api', reposRoutes(deps));
  app.route('/api', spacesRoutes(deps));
  app.route('/api', cyclesRoutes(stores));
  if (sources !== null) app.route('/api', dataRoutes({ stores, now, sources }));
  // The stored address, and no other: what is asked cannot make the server call anything.
  app.post('/api/heartbeat/try', async (c) => {
    if (demo) return c.json<ErrorBody>({ error: 'demo' }, 403);
    const { heartbeatUrl } = stores.settings.get().alerts;
    if (heartbeatUrl === '') return c.notFound();
    return c.json<HeartbeatTry>(await callHeartbeat(heartbeatUrl, deps.stopping));
  });
  app.all('/api/*', (c) => c.notFound());
  // Served on a port of their own: here, the page would answer in their place.
  app.all('/metrics', (c) => c.notFound());

  if (webRoot !== null) {
    // Otherwise a browser may keep an old page, whose scripts an update removed.
    const onFound = (_: string, c: Context) => c.header('Cache-Control', 'no-cache');
    app.use(serveStatic({ root: webRoot, onFound }));
    // The other addresses belong to the interface, which reads them itself.
    app.use(serveStatic({ root: webRoot, path: 'index.html', onFound }));
  }
  return app;
}
