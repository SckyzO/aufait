import { createHash, randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Stores } from '../db/stores.ts';

const COOKIE = 'aufait_session';
const DAYS = 30;

export function openSession(c: Context, sessions: Stores['sessions'], now: number): void {
  sendSession(c, createSession(sessions, now));
}

/** Apart from `sendSession`: a transaction that fails must not have sent the cookie. */
export function createSession(sessions: Stores['sessions'], now: number): string {
  const id = randomBytes(32).toString('base64url');
  sessions.add(hashId(id), now + DAYS * 86_400_000, now);
  return id;
}

export function sendSession(c: Context, id: string): void {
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

/** To call with a session only, like the next one: without one, all of them are others. */
export function countOtherSessions(c: Context, sessions: Stores['sessions'], now: number): number {
  return sessions.countOthers(hashId(getCookie(c, COOKIE) ?? ''), now);
}

export function closeOtherSessions(c: Context, sessions: Stores['sessions']): void {
  sessions.removeOthers(hashId(getCookie(c, COOKIE) ?? ''));
}

// The id is random and long: a fast hash is enough to make a stolen database useless.
function hashId(id: string): string {
  return createHash('sha256').update(id).digest('hex');
}

// Anyone can send this header, but only gets a stricter cookie for themselves.
function isHttps(c: Context): boolean {
  return new URL(c.req.url).protocol === 'https:' || c.req.header('X-Forwarded-Proto') === 'https';
}
