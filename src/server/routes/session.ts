import { createHash, timingSafeEqual } from 'node:crypto';
import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { ErrorBody } from '../../shared/api.ts';
import { settingsSchema } from '../../shared/settings.ts';
import { hashPassword, verifyPassword } from '../auth/password.ts';
import { closeSession, openSession } from '../auth/sessions.ts';
import { createGate, createThrottle, plainAddress } from '../auth/throttle.ts';
import type { Stores } from '../db/stores.ts';
import type { Logger } from '../log.ts';

const setupSchema = z.object({
  code: z.string(),
  password: z.string().min(12),
  language: settingsSchema.shape.general.shape.language,
});
const loginSchema = z.object({ password: z.string() });

type Deps = {
  stores: Stores;
  now: () => number;
  log: Logger;
  setupCode: string | null;
  remoteAddress: (c: Context) => string;
};

/** Setup and sign-in: the only writes that need no session. */
export function signInRoutes({ stores, now, log, setupCode, remoteAddress }: Deps): Hono {
  const { auth, sessions, settings } = stores;
  const throttle = createThrottle();
  const gate = createGate();

  /** Null if an attempt may go on, and then it counts as one. */
  function refuse(c: Context, address: string): Response | null {
    // A full queue is not the caller's doing: it does not count against them.
    const wait = throttle.wait(address, now()) || (gate.full() ? 1000 : 0);
    if (wait === 0) {
      throttle.count(address, now());
      return null;
    }
    const retryAfter = Math.ceil(wait / 1000);
    c.header('Retry-After', String(retryAfter));
    return c.json<ErrorBody>({ error: 'throttled', retryAfter }, 429);
  }

  return new Hono()
    .post('/setup', async (c) => {
      const input = setupSchema.safeParse(await readJson(c));
      if (setupCode === null || auth.hash() !== null) throw new HTTPException(404);
      if (!input.success) throw new HTTPException(400);
      const { code, password, language } = input.data;
      const address = plainAddress(remoteAddress(c));
      const refused = refuse(c, address);
      if (refused) return refused;
      if (!sameSecret(code, setupCode)) {
        log.warn('setup_failed', { address });
        throw new HTTPException(401);
      }
      const hash = await gate.run(() => hashPassword(password));
      // Another setup may have finished in the meantime.
      if (auth.hash() !== null) throw new HTTPException(404);
      settings.patch({ general: { language } });
      auth.setHash(hash);
      throttle.clear(address);
      openSession(c, sessions, now());
      return c.body(null, 204);
    })
    .post('/login', async (c) => {
      const input = loginSchema.safeParse(await readJson(c));
      if (!input.success) throw new HTTPException(400);
      const address = plainAddress(remoteAddress(c));
      const refused = refuse(c, address);
      if (refused) return refused;
      if (!(await gate.run(() => verifyPassword(input.data.password, auth.hash())))) {
        log.warn('login_failed', { address });
        throw new HTTPException(401);
      }
      throttle.clear(address);
      openSession(c, sessions, now());
      return c.body(null, 204);
    });
}

export function logoutRoute({ sessions }: Stores): Hono {
  return new Hono().post('/logout', (c) => {
    closeSession(c, sessions);
    return c.body(null, 204);
  });
}

// The error is dropped on purpose: it quotes the body, which holds a password.
function readJson(c: Context): Promise<unknown> {
  return c.req.json().catch(() => undefined);
}

// Hashed first: timingSafeEqual needs equal lengths, and must not reveal them.
function sameSecret(a: string, b: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}
