import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { createApp } from '../../src/server/app.ts';
import { openDatabase } from '../../src/server/db/database.ts';
import { createStores } from '../../src/server/db/stores.ts';
import { readEnv } from '../../src/server/env.ts';
import { createLogger } from '../../src/server/log.ts';
import { metricsApp, metricsText } from '../../src/server/metrics.ts';
import type { Snapshot, SourceStatus } from '../../src/shared/model.ts';

const status = (fields: Partial<SourceStatus> = {}): SourceStatus => ({
  id: '1',
  name: 'Work',
  kind: 'github',
  paused: false,
  lastSuccessAt: 1_768_478_400_500,
  unreadableRepos: 2,
  problem: null,
  progress: null,
  token: { expiresAt: 1_798_675_200_000, expiry: 'ok', approval: false, replacement: null },
  ...fields,
});

const series = (sources: SourceStatus[]) =>
  metricsText(sources)
    .split('\n')
    .filter((line) => line !== '' && !line.startsWith('#'));

test('gives the three measures of each source, in seconds', () => {
  expect(metricsText([status()])).toBe(
    `# HELP aufait_source_last_success_timestamp_seconds When the source was last read with success.
# TYPE aufait_source_last_success_timestamp_seconds gauge
aufait_source_last_success_timestamp_seconds{id="1",source="Work"} 1768478400.5
# HELP aufait_source_unreadable_repos Followed repositories that the source cannot read.
# TYPE aufait_source_unreadable_repos gauge
aufait_source_unreadable_repos{id="1",source="Work"} 2
# HELP aufait_source_token_expiry_timestamp_seconds When the token of the source stops working.
# TYPE aufait_source_token_expiry_timestamp_seconds gauge
aufait_source_token_expiry_timestamp_seconds{id="1",source="Work"} 1798675200
`
  );
});

test('has no line for what is not known', () => {
  const never = status({
    lastSuccessAt: null,
    unreadableRepos: 0,
    token: { expiresAt: null, expiry: 'ok', approval: false, replacement: null },
  });
  expect(series([never])).toEqual(['aufait_source_unreadable_repos{id="1",source="Work"} 0']);
});

// Its last success would get older and older, and raise an alert.
test('has no line for a paused source', () => {
  expect(series([status({ paused: true })])).toEqual([]);
});

// Prometheus refuses the same series twice, and nothing stops two sources from having a name.
test('tells apart two sources of the same name', () => {
  const lines = series([status(), status({ id: '2' })]);
  expect(new Set(lines.map((line) => line.slice(0, line.indexOf(' ')))).size).toBe(6);
});

test('escapes what the format reads as its own', () => {
  const [line] = series([status({ name: 'a\\b "c"\nd' })]);
  expect(line).toBe(
    'aufait_source_last_success_timestamp_seconds{id="1",source="a\\\\b \\"c\\"\\nd"} 1768478400.5'
  );
});

const logged: string[] = [];
const log = createLogger('debug', (line) => void logged.push(line));

test('answers /metrics, and nothing else', async () => {
  const app = metricsApp(() => ({ sources: [status()] }) as Snapshot, log);
  const answer = await app.request('/metrics');
  expect(answer.status).toBe(200);
  expect(answer.headers.get('content-type')).toBe('text/plain; version=0.0.4; charset=utf-8');
  expect(await answer.text()).toContain('aufait_source_unreadable_repos{id="1",source="Work"} 2');
  for (const path of ['/', '/metrics/', '/healthz', '/api/session']) {
    expect((await app.request(path)).status, path).toBe(404);
  }
  expect((await app.request('/metrics', { method: 'POST' })).status).toBe(404);
});

test('logs what it cannot read', async () => {
  const app = metricsApp(() => {
    throw new Error('disk I/O error');
  }, log);
  expect((await app.request('/metrics')).status).toBe(500);
  expect(logged.join('\n')).toContain('"event":"request_failed"');
});

// The metrics ask for no sign-in: the port people publish must not give them, nor its page.
test('is not answered on the port of the interface', async () => {
  const webRoot = mkdtempSync(join(tmpdir(), 'aufait-web-'));
  writeFileSync(join(webRoot, 'index.html'), '<!doctype html>');
  const db = openDatabase(':memory:');
  onTestFinished(() => {
    db.close();
    rmSync(webRoot, { recursive: true });
  });
  const app = createApp({
    env: readEnv({ METRICS_PORT: '9090' }),
    stores: createStores(db),
    snapshot: () => ({ repos: [], items: [], spaces: [], sources: [] }),
    now: Date.now,
    log,
    setupCode: null,
    remoteAddress: () => '192.0.2.1',
    webRoot,
    sources: null,
  });
  expect((await app.request('/metrics')).status).toBe(404);
  expect((await app.request('/repos')).status).toBe(200);
});
