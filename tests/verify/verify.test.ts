import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createBudgets } from '../../src/server/collect/budget.ts';
import { runCycle } from '../../src/server/collect/cycle.ts';
import { createSnapshot } from '../../src/server/collect/snapshot.ts';
import { openDatabase, type Db } from '../../src/server/db/database.ts';
import { tokenContext } from '../../src/server/db/sources.ts';
import { createStores, type Stores } from '../../src/server/db/stores.ts';
import { connectors } from '../../src/server/forges/registry.ts';
import { createLogger } from '../../src/server/log.ts';
import { createVault } from '../../src/server/secrets.ts';
import { compare, type CompareOptions } from '../../verify/compare.ts';
import { readInstance } from '../../verify/read.ts';
import { startFakeForge, type FakeForge } from '../fake-forge/server.ts';
import { item, NOW, repo, TOKEN, user, world, type World } from '../fake-forge/world.ts';

const ANN = user('ann');

let folder: string;
let path: string;
let db: Db;
let stores: Stores;
let given: World;
let forge: FakeForge;
let waits: number[];

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'verify-'));
  path = join(folder, 'aufait.db');
  db = openDatabase(path);
  stores = createStores(db);
  waits = [];
  given = world({
    now: () => NOW,
    repos: [
      repo(1),
      repo(2),
      repo(3, { owner: 'ann', ownerType: 'User' }),
      repo(4, { archived: true }),
    ],
    items: [
      item(1, 1, 'issue', { assignees: ['ann'] }),
      item(1, 2, 'issue'),
      item(2, 1, 'pr', { reviewers: [ANN] }),
      item(2, 2, 'pr', { reviewers: [{ __typename: 'Team' }], myTeam: true }),
      item(3, 1, 'issue', { author: ANN }),
      item(4, 1, 'issue'),
    ],
  });
  forge = await startFakeForge(given);
});
afterEach(async () => {
  await forge.close();
  db.close();
  rmSync(folder, { recursive: true });
});

async function collect() {
  const log = createLogger('error', () => {});
  const vault = createVault('a long secret, for the tests only', folder, log);
  const baseUrl = forge.url;
  stores.sources.add({
    kind: 'github',
    name: 'Work',
    baseUrl,
    publicUrl: baseUrl,
    everyMinutes: 10,
    warnDays: 30,
    addedAt: NOW - 30 * 86_400_000,
    owners: [
      { login: 'acme', kind: 'org', mode: 'all' },
      { login: 'ann', kind: 'user', mode: 'all' },
    ],
    sealToken: (id) => vault.seal(TOKEN, tokenContext({ id, baseUrl })),
  });
  const now = () => NOW;
  await runCycle('1', {
    stores,
    snapshot: createSnapshot(stores, now),
    vault,
    connectors,
    budgets: createBudgets(now),
    now,
    log,
    signal: new AbortController().signal,
  });
  expect(stores.sources.all()[0]?.problem).toBeNull();
}

const verify = (options: Partial<CompareOptions> = {}) =>
  compare(readInstance(path), {
    token: TOKEN,
    forge: forge.url,
    fetch,
    sleep: async (ms) => void waits.push(ms),
    note: () => {},
    ...options,
  });

/** The figures of a line of the table: aufait, GitHub, only aufait, only GitHub, not followed. */
function figures(output: string, label: string): number[] {
  const line = output.split('\n').find((one) => one.startsWith(`${label} `));
  return (line?.slice(label.length).match(/\d+/g) ?? []).map(Number);
}

describe('verify', () => {
  test('finds the same figures on both sides', async () => {
    await collect();
    const { output, code } = await verify();

    expect(figures(output, 'owner 1: open issues')).toEqual([2, 2, 0, 0, 1]);
    expect(figures(output, 'owner 1: open pull requests')).toEqual([2, 2, 0, 0, 0]);
    expect(figures(output, 'owner 2: open issues')).toEqual([1, 1, 0, 0, 0]);
    expect(figures(output, 'review asked of me')).toEqual([1, 1, 0, 0, 0]);
    expect(figures(output, 'review asked of my teams')).toEqual([1, 1, 0, 0, 0]);
    expect(figures(output, 'involves me: issues')).toEqual([2, 2, 0, 0, 0]);
    expect(figures(output, 'involves me: pull requests')).toEqual([2, 2, 0, 0, 0]);
    expect(code).toBe(0);
  });

  test('sees an item that one side lacks, and fails', async () => {
    await collect();
    given.items.push(item(1, 9, 'issue', { updatedAt: NOW + 1000 }));
    given.items = given.items.filter((one) => !(one.repo === 3 && one.number === 1));
    given.items.push(item(3, 2, 'pr'));
    const { output, code } = await verify();

    expect(figures(output, 'owner 1: open issues')).toEqual([2, 3, 0, 1, 1]);
    expect(figures(output, 'owner 2: open issues')).toEqual([1, 0, 1, 0, 0]);
    expect(code).toBe(1);
  });

  test('gives numbers only, so that the table can be pasted anywhere', async () => {
    await collect();
    given.items.push(item(1, 9, 'issue'));
    const { output } = await verify();

    expect(output).not.toMatch(/acme|widget|\bann\b|Something|http/);
    expect(output).not.toContain(TOKEN);
  });

  test('with details, names the owners and the items behind the gaps', async () => {
    await collect();
    given.items.push(item(1, 9, 'issue', { updatedAt: NOW + 1000 }));
    given.items = given.items.filter((one) => !(one.repo === 3 && one.number === 1));
    const { output } = await verify({ details: true });

    expect(output).toContain('acme: open issues');
    expect(output).toContain(
      `only on GitHub: ${forge.url}/acme/widget-1/issues/9 (changed since the last collection)`
    );
    expect(output).toContain(`only on aufait: ${forge.url}/ann/widget-3/issues/1`);
    expect(output).not.toContain(TOKEN);
  });

  test('leaves a hidden repository out of both sides', async () => {
    await collect();
    stores.forge.choose(`${new URL(forge.url).host}/2`, { follow: 'hidden' });
    const { output, code } = await verify();

    expect(figures(output, 'owner 1: open pull requests')).toEqual([0, 0, 0, 0, 2]);
    expect(figures(output, 'review asked of me')).toEqual([0, 0, 0, 0, 1]);
    expect(code).toBe(0);
  });

  test('counts what involves me in an archived repository as not followed', async () => {
    given.items.push(item(4, 2, 'issue', { assignees: ['ann'] }));
    await collect();
    const { output, code } = await verify();

    expect(figures(output, 'involves me: issues')).toEqual([2, 2, 0, 0, 1]);
    expect(code).toBe(0);
  });

  test('waits for the search allowance rather than failing', async () => {
    await collect();
    let refused = 0;
    given.fault = ({ path }) => (path.includes('/search/') && !refused++ ? 'rateLimited' : null);
    const { code } = await verify();

    expect(code).toBe(0);
    expect(waits[0]).toBeGreaterThanOrEqual(1000);
  });

  test('does not compare before a first collection has succeeded', async () => {
    const baseUrl = forge.url;
    stores.sources.add({
      kind: 'github',
      name: 'Work',
      baseUrl,
      publicUrl: baseUrl,
      everyMinutes: 10,
      warnDays: 30,
      addedAt: NOW,
      owners: [{ login: 'acme', kind: 'org', mode: 'all' }],
      sealToken: () => new Uint8Array(1),
    });

    await expect(verify()).rejects.toThrow('not finished its first collection');
  });

  test('says which sources there are when it cannot choose', async () => {
    await collect();

    await expect(verify({ source: 'Home' })).rejects.toThrow('no GitHub source named "Home"');
  });

  test('sends the token to no forge that was not named on this machine', async () => {
    await collect();
    const searchesOfCollection = forge.requests.filter(({ path }) => path.includes('q=is')).length;
    for (const named of [undefined, 'https://forge.example']) {
      await expect(verify({ forge: named })).rejects.toThrow('AUFAIT_VERIFY_FORGE');
    }

    expect(forge.requests.filter(({ path }) => path.includes('q=is'))).toHaveLength(
      searchesOfCollection
    );
  });

  test('refuses a token that GitHub refuses, without quoting it', async () => {
    await collect();
    const error = await verify({ token: 'refused-token' }).catch((e: Error) => e);

    expect(String(error)).toContain('401');
    expect(String(error)).not.toContain('refused-token');
  });
});

describe('reading the instance', () => {
  test('works while the server writes, and sees only what is committed', async () => {
    await collect();
    db.exec('BEGIN IMMEDIATE');
    db.exec('DELETE FROM items');

    expect(readInstance(path).items).toHaveLength(5);
    db.exec('ROLLBACK');
  });

  test('gives no token', async () => {
    await collect();

    expect(JSON.stringify(readInstance(path))).not.toMatch(/token/i);
  });

  test('creates nothing, and migrates nothing', () => {
    expect(() => readInstance(join(folder, 'absent.db'))).toThrow();
    expect(existsSync(join(folder, 'absent.db'))).toBe(false);

    const bare = new Database(join(folder, 'bare.db'));
    bare.close();
    expect(() => readInstance(join(folder, 'bare.db'))).toThrow();
    const again = new Database(join(folder, 'bare.db'), { readOnly: true });
    expect(again.prepare('SELECT count(*) AS n FROM sqlite_schema').get()).toEqual({ n: 0 });
    again.close();
  });
});
