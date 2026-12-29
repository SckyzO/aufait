import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, onTestFinished, test } from 'vitest';
import { EnvError, readEnv } from '../../src/server/env.ts';

const ok = (v: Record<string, string>) => readEnv(v);

test('defaults', () =>
  expect(ok({})).toEqual({
    port: 8080,
    dataDir: '/data',
    logLevel: 'info',
    demo: 'off',
    proxy: null,
    trustedProxies: [],
    appSecret: null,
    metricsPort: null,
  }));

test('demo variants', () =>
  expect(['off', '1', 'empty', 'late'].map((DEMO) => ok({ DEMO }).demo)).toEqual([
    'off',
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

// Whoever sets up a proxy expects it to guard the door, and a demonstration has none.
test.each<Record<string, string>>([
  { AUTH_PROXY_HEADER: 'Remote-User', AUTH_PROXY_FROM: '10.0.0.2' },
  { AUTH_PROXY_HEADER: 'Remote-User' },
  { AUTH_PROXY_FROM: '10.0.0.2' },
])('a demonstration refuses %o, and says what to remove', (proxy) => {
  for (const DEMO of ['1', 'empty', 'late']) {
    expect(() => ok({ ...proxy, DEMO })).toThrow(EnvError);
    expect(() => ok({ ...proxy, DEMO })).toThrow(
      /Remove DEMO.*or remove AUTH_PROXY_HEADER and AUTH_PROXY_FROM/
    );
  }
});

test.each(['', 'off'])('DEMO "%s" leaves the proxy alone', (DEMO) => {
  const env = ok({ DEMO, AUTH_PROXY_HEADER: 'Remote-User', AUTH_PROXY_FROM: '10.0.0.2' });
  expect(env.demo).toBe('off');
  expect(env.proxy).toEqual({ header: 'Remote-User', from: ['10.0.0.2'] });
});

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

test('the proxies in front, with or without the sign-in proxy', () => {
  const TRUSTED_PROXIES = '10.0.0.2, fd00::/8,';
  const trustedProxies = ['10.0.0.2', 'fd00::/8'];
  expect(ok({ TRUSTED_PROXIES })).toEqual({ ...ok({}), trustedProxies });
  const proxy = { AUTH_PROXY_HEADER: 'X', AUTH_PROXY_FROM: '10.0.0.3' };
  expect(ok({ ...proxy, TRUSTED_PROXIES })).toEqual({ ...ok(proxy), trustedProxies });
  expect(ok({ TRUSTED_PROXIES: '' })).toEqual(ok({}));
});

test.each(['nope', '10.0.0.0/33', '10.0.0.0/', 'fd00::/129', 'proxy.example', '10.0.0.2:80'])(
  'refuses the proxy in front "%s", and names its variable',
  (value) => {
    const read = () => ok({ TRUSTED_PROXIES: `10.0.0.2, ${value}` });
    expect(read).toThrow(EnvError);
    expect(read).toThrow(`TRUSTED_PROXIES: "${value}" is not an IP address or a CIDR range`);
  }
);

// Whoever fills in one of the two believes the proxy protects the dashboard.
test('trusted addresses need the proxy header', () =>
  expect(() => ok({ AUTH_PROXY_FROM: '10.0.0.2' })).toThrow(/AUTH_PROXY_HEADER/));

describe('the secret that encrypts the tokens', () => {
  const SECRET = 'made-up-secret-of-32-characters!';

  function file(content: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'aufait-'));
    onTestFinished(() => rmSync(dir, { recursive: true }));
    const path = join(dir, 'secret');
    writeFileSync(path, content);
    return path;
  }

  function refusal(vars: Record<string, string>): string {
    try {
      ok(vars);
    } catch (error) {
      if (error instanceof EnvError) return `${error.message} ${String(error.cause)}`;
    }
    throw new Error('expected an EnvError');
  }

  test('as a variable', () => expect(ok({ APP_SECRET: SECRET }).appSecret).toBe(SECRET));

  test.each(['', '\n', '\r\n'])('in a file that ends with %j', (end) =>
    expect(ok({ APP_SECRET_FILE: file(SECRET + end) }).appSecret).toBe(SECRET)
  );

  test('only the end of its last line is taken out', () =>
    expect(ok({ APP_SECRET_FILE: file(` ${SECRET} \n\n`) }).appSecret).toBe(` ${SECRET} \n`));

  test('one too short is refused, with the command that makes one', () => {
    const short = SECRET.slice(1);
    for (const [name, value] of [
      ['APP_SECRET', short],
      ['APP_SECRET_FILE', file(`${short}\n`)],
    ] as const) {
      const message = refusal({ [name]: value });
      expect(message).toContain(name);
      expect(message).toContain('openssl rand -base64 32');
      expect(message).not.toContain(short);
    }
  });

  test.each(['', '\n'])('a file that only holds %j is refused', (content) =>
    expect(refusal({ APP_SECRET_FILE: file(content) })).toContain('APP_SECRET_FILE')
  );

  // The mistake to expect: the secret itself, where its path belongs.
  test('a file that is not there is refused, without repeating the value', () => {
    const message = refusal({ APP_SECRET_FILE: SECRET });
    expect(message).toContain('APP_SECRET_FILE');
    expect(message).toContain('ENOENT');
    expect(message).not.toContain(SECRET);
  });

  test('both at once are refused', () => {
    const message = refusal({ APP_SECRET: SECRET, APP_SECRET_FILE: file(SECRET) });
    expect(message).toMatch(/APP_SECRET .*APP_SECRET_FILE/);
    expect(message).not.toContain(SECRET);
  });

  test('empty variables count as absent', () =>
    expect(ok({ APP_SECRET: '', APP_SECRET_FILE: '' }).appSecret).toBeNull());
});

describe('the port of the metrics', () => {
  test('is off, or a port', () => {
    expect(ok({ METRICS_PORT: '' }).metricsPort).toBeNull();
    expect(ok({ METRICS_PORT: '9090' }).metricsPort).toBe(9090);
  });

  test.each(['abc', '0', '70000'])('refuses "%s", and names the variable', (METRICS_PORT) =>
    expect(() => ok({ METRICS_PORT })).toThrow(/^METRICS_PORT must be a number/)
  );

  // They are served without any sign-in.
  test('is never the port of the dashboard', () => {
    expect(() => ok({ METRICS_PORT: '8080' })).toThrow(EnvError);
    expect(() => ok({ PORT: '9090', METRICS_PORT: '9090' })).toThrow(EnvError);
  });
});
