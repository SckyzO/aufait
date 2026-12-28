import { createHash, randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Stores } from '../db/stores.ts';

const COOKIE = 'aufait_session';
const DAYS = 30;

export function openSession(c: Context, sessions: Stores['sessions'], now: number): void {
  const id = randomBytes(32).toString('base64url');
  sessions.add(hashId(id), now + DAYS * 86_400_000, now);
  setCookie(c, COOKIE, id, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: DAYS * 86_400,
    secure: isHttps(c),
  });
}

export function hasSession(c: Context, sessions: Stores['sessions'], now: number): boolean {
  const id = getCookie(c, COOKIE);
  return id !== undefined && sessions.valid(hashId(id), now);
}

export function closeSession(c: Context, sessions: Stores['sessions']): void {
  const id = deleteCookie(c, COOKIE, { path: '/', secure: isHttps(c) });
  if (id !== undefined) sessions.remove(hashId(id));
}

// The id is random and long: a fast hash is enough to make a stolen database useless.
function hashId(id: string): string {
  return createHash('sha256').update(id).digest('hex');
}

// Anyone can send this header, but only gets a stricter cookie for themselves.
function isHttps(c: Context): boolean {
  return new URL(c.req.url).protocol === 'https:' || c.req.header('X-Forwarded-Proto') === 'https';
}
