import { expect, test } from 'vitest';
import { EnvError, readEnv } from '../../src/server/env.ts';

const ok = (v: Record<string, string>) => readEnv(v);

test('defaults', () =>
  expect(ok({})).toEqual({
    port: 8080,
    dataDir: '/data',
    logLevel: 'info',
    demo: 'off',
    proxy: null,
  }));

test('demo variants', () =>
  expect(['1', 'empty', 'late'].map((DEMO) => ok({ DEMO }).demo)).toEqual([
    'normal',
    'empty',
    'late',
  ]));

test('proxy header needs trusted addresses', () =>
  expect(() => ok({ AUTH_PROXY_HEADER: 'Remote-User' })).toThrow(/AUTH_PROXY_FROM/));

test('proxy', () =>
  expect(
    ok({ AUTH_PROXY_HEADER: 'Remote-User', AUTH_PROXY_FROM: '10.0.0.2/32, fd00::/8' }).proxy
  ).toEqual({ header: 'Remote-User', from: ['10.0.0.2/32', 'fd00::/8'] }));

test.each<Record<string, string>>([
  { PORT: 'abc' },
  { PORT: '70000' },
  { DEMO: 'yes' },
  { LOG_LEVEL: 'loud' },
  { AUTH_PROXY_HEADER: 'X', AUTH_PROXY_FROM: 'nope' },
])('refuses %o', (v) => expect(() => ok(v)).toThrow(EnvError));

// Compose files write `PORT: ${PORT:-}`: the variable is then set, and empty.
test('an empty variable counts as absent', () =>
  expect(ok({ PORT: '', DEMO: '', LOG_LEVEL: '', AUTH_PROXY_HEADER: '' })).toEqual(ok({})));

test('a single address needs no prefix', () =>
  expect(ok({ AUTH_PROXY_HEADER: 'X', AUTH_PROXY_FROM: '10.0.0.2,::1' }).proxy?.from).toEqual([
    '10.0.0.2',
    '::1',
  ]));

test.each(['10.0.0.0/33', '10.0.0.0/', '10.0.0.0/8/8', 'fd00::/129', '/8', ' , '])(
  'refuses the trusted address "%s"',
  (AUTH_PROXY_FROM) =>
    expect(() => ok({ AUTH_PROXY_HEADER: 'X', AUTH_PROXY_FROM })).toThrow(/AUTH_PROXY_FROM/)
);

// Whoever fills in one of the two believes the proxy protects the dashboard.
test('trusted addresses need the proxy header', () =>
  expect(() => ok({ AUTH_PROXY_FROM: '10.0.0.2' })).toThrow(/AUTH_PROXY_HEADER/));
