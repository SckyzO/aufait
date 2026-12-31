import { createHash, timingSafeEqual } from 'node:crypto';
import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { type ErrorBody, type OtherSessions, PASSWORD_MIN } from '../../shared/api.ts';
import { settingsSchema } from '../../shared/settings.ts';
import { hashPassword, verifyPassword } from '../auth/password.ts';
import {
  closeOtherSessions,
  closeSession,
  countOtherSessions,
  createSession,
  hasSession,
  openSession,
  sendSession,
} from '../auth/sessions.ts';
import { createGate, createThrottle, plainAddress } from '../auth/throttle.ts';
import type { Stores } from '../db/stores.ts';
import type { Logger } from '../log.ts';

const newPassword = z.string().min(PASSWORD_MIN);
const setupSchema = z.object({
  code: z.string(),
  password: newPassword,
  language: settingsSchema.shape.general.shape.language,
});
const loginSchema = z.object({ password: z.string() });
const changeSchema = z.object({ current: z.string(), next: newPassword });

type Deps = {
  stores: Stores;
  now: () => number;
  log: Logger;
  setupCode: string | null;
  clientAddress: (c: Context) => string;
};

/**
 * `signedOut` holds the only writes that need no session. The others are made here too, to share the
 * attempts and the queue: a stolen session must not give more of either.
 */
export function sessionRoutes({ stores, now, log, setupCode, clientAddress }: Deps) {
  const { auth, sessions, settings } = stores;
  const throttle = createThrottle();
  const gate = createGate();

  function mustWait(c: Context, wait: number): Response | null {
    if (wait === 0) return null;
    const retryAfter = Math.ceil(wait / 1000);
    c.header('Retry-After', String(retryAfter));
    return c.json<ErrorBody>({ error: 'throttled', retryAfter }, 429);
  }

  /** To call before reading the body: whoever is blocked must not keep the parser busy. */
  const block = (c: Context, address: string) => mustWait(c, throttle.wait(address, now()));

  /**
   * Null if an attempt may go on, and then it counts as one. It looks at the address again: others
   * may have been counted while the body was read.
   */
  function refuse(c: Context, address: string): Response | null {
    // A full queue is not the caller's doing: it does not count against them.
    const wait = throttle.wait(address, now()) || (gate.full() ? 1000 : 0);
    if (wait === 0) throttle.count(address, now());
    return mustWait(c, wait);
  }

  const signedOut = new Hono()
    .post('/setup', async (c) => {
      if (setupCode === null || auth.hash() !== null) throw new HTTPException(404);
      const address = plainAddress(clientAddress(c));
      const blocked = block(c, address);
      if (blocked) return blocked;
      const input = setupSchema.safeParse(await readJson(c));
      if (!input.success) throw new HTTPException(400);
      const { code, password, language } = input.data;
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
      const address = plainAddress(clientAddress(c));
      const blocked = block(c, address);
      if (blocked) return blocked;
      const input = loginSchema.safeParse(await readJson(c));
      if (!input.success) throw new HTTPException(400);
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

  /** Gives the id of a new session, the only one left, or null if `current` is not the password. */
  async function changePassword(
    c: Context,
    address: string,
    { current, next }: z.infer<typeof changeSchema>
  ): Promise<string | null> {
    const checked = auth.hash();
    if (!(await verifyPassword(current, checked))) return null;
    throttle.clear(address);
    const hash = await hashPassword(next);
    return stores.atomic(() => {
      // Hashing takes time: never write over a password that was not the one checked, nor for a
      // session that was closed since.
      if (auth.hash() !== checked) return null;
      if (!hasSession(c, sessions, now())) throw new HTTPException(401);
      auth.setHash(hash);
      return createSession(sessions, now());
    });
  }

  const signedIn = new Hono()
    .post('/logout', (c) => {
      closeSession(c, sessions);
      return c.body(null, 204);
    })
    .post('/session/password', async (c) => {
      const address = plainAddress(clientAddress(c));
      const blocked = block(c, address);
      if (blocked) return blocked;
      const input = changeSchema.safeParse(await readJson(c));
      if (!input.success) throw new HTTPException(400);
      const refused = refuse(c, address);
      if (refused) return refused;
      // A single task, up to the write: a sign-in cannot check the old password in the middle.
      const id = await gate.run(() => changePassword(c, address, input.data));
      if (id === null) {
        log.warn('password_change_failed', { address });
        return c.json<ErrorBody>({ error: 'wrong_password' }, 422);
      }
      log.info('password_changed', { address });
      sendSession(c, id);
      return c.body(null, 204);
    })
    .get('/session/others', (c) =>
      c.json<OtherSessions>({ count: countOtherSessions(c, sessions, now()) })
    )
    .delete('/session/others', (c) => {
      closeOtherSessions(c, sessions);
      return c.body(null, 204);
    });

  return { signedOut, signedIn };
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
