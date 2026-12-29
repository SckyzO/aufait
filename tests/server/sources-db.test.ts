import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, onTestFinished, test } from 'vitest';
import { type Db, openDatabase } from '../../src/server/db/database.ts';
import { type NewSource, OwnerTakenError, tokenContext } from '../../src/server/db/sources.ts';
import { createStores, type Stores } from '../../src/server/db/stores.ts';
import { createLogger } from '../../src/server/log.ts';
import { createVault, VaultError } from '../../src/server/secrets.ts';

const NOW = Date.UTC(2026, 0, 15, 12);

let db: Db;
let stores: Stores;

beforeEach(() => {
  db = openDatabase(':memory:');
  stores = createStores(db);
  onTestFinished(() => db.close());
});

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (sealed: Uint8Array | null | undefined) => sealed && new TextDecoder().decode(sealed);

const source = (fields: Partial<NewSource> = {}): NewSource => ({
  kind: 'forge',
  name: 'Work',
  baseUrl: 'https://forge.example',
  publicUrl: 'https://forge.example',
  everyMinutes: 10,
  warnDays: 30,
  addedAt: NOW,
  owners: [],
  sealToken: (id) => bytes(`token of ${id}`),
  ...fields,
});
const acme = { login: 'Acme', kind: 'org', mode: 'involved' } as const;
const only = () => {
  const [first, ...others] = stores.sources.all();
  if (!first || others.length > 0) throw new Error('expected one source');
  return first;
};

test('a source comes back as it was added, and has read nothing', () => {
  const owners = [acme, { login: 'ann', kind: 'user', mode: 'all' } as const];
  const added = stores.sources.add(source({ owners }));
  expect(added).toEqual({
    id: '1',
    kind: 'forge',
    name: 'Work',
    baseUrl: 'https://forge.example',
    publicUrl: 'https://forge.example',
    everyMinutes: 10,
    warnDays: 30,
    paused: false,
    addedAt: NOW,
    owners,
    token: bytes('token of 1'),
    nextToken: null,
    me: null,
    rights: null,
    expiresAt: null,
    lastTryAt: null,
    lastSuccessAt: null,
    readUntil: null,
    problem: null,
    resumeAt: null,
    nextMissing: null,
  });
  expect(stores.sources.all()).toEqual([added]);
});

// Tokens are sealed for the id of their source.
test('an id is never given twice, even after a restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aufait-'));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  const path = join(dir, 'aufait.db');
  const first = openDatabase(path);
  const { sources } = createStores(first);
  sources.remove(sources.add(source()).id);
  first.close();
  const second = openDatabase(path);
  onTestFinished(() => second.close());
  expect(createStores(second).sources.add(source()).id).toBe('2');
});

test('one whose token cannot be sealed is not added', () => {
  const sealToken = () => {
    throw new Error('no key');
  };
  expect(() => stores.sources.add(source({ owners: [acme], sealToken }))).toThrow('no key');
  expect(stores.sources.all()).toEqual([]);
  stores.sources.add(source({ owners: [acme] }));
});

describe('owners', () => {
  test('two sources never share an owner', () => {
    stores.sources.add(source({ owners: [{ login: 'Acme', kind: 'org', mode: 'involved' }] }));
    expect(() =>
      stores.sources.add(source({ owners: [{ login: 'acme', kind: 'org', mode: 'all' }] }))
    ).toThrow(OwnerTakenError);
    expect(stores.sources.all()).toHaveLength(1);
  });

  // The address may be written in many ways: its host is what makes a forge.
  test.each([
    ['https://forge.example', 'https://FORGE.example/path', true],
    ['https://forge.example', 'https://forge.example:443', true],
    ['https://forge.example', 'https://forge.example:8443', false],
    ['https://forge.example', 'https://other.example', false],
  ])('%s and %s are the same forge: %s', (first, second, same) => {
    stores.sources.add(source({ baseUrl: first, owners: [acme] }));
    const add = () => stores.sources.add(source({ baseUrl: second, owners: [acme] }));
    if (same) expect(add).toThrow(OwnerTakenError);
    else expect(add().owners).toEqual([acme]);
  });

  test('an update replaces them, and may keep its own', () => {
    const { id } = stores.sources.add(source({ owners: [acme] }));
    const owners = [
      { login: 'ann', kind: 'user', mode: 'all' } as const,
      { ...acme, mode: 'all' as const },
    ];
    stores.sources.update(id, { owners });
    expect(only().owners).toEqual(owners);
  });

  test('an update that takes the owner of another source changes nothing', () => {
    stores.sources.add(source({ owners: [acme] }));
    const bob = { login: 'bob', kind: 'user', mode: 'all' } as const;
    const { id } = stores.sources.add(source({ owners: [bob] }));
    const before = stores.sources.all();
    const taking = { name: 'New', owners: [{ ...acme, login: 'ACME' }] };
    expect(() => stores.sources.update(id, taking)).toThrow(OwnerTakenError);
    expect(stores.sources.all()).toEqual(before);
  });

  test('those of a removed source are free again', () => {
    stores.sources.remove(stores.sources.add(source({ owners: [acme] })).id);
    expect(stores.sources.add(source({ owners: [acme] })).owners).toEqual([acme]);
  });
});

describe('update', () => {
  test('changes what it names, for that source only', () => {
    const first = stores.sources.add(source());
    const second = stores.sources.add(source());
    const patch = { name: 'Home', publicUrl: 'https://public.example', everyMinutes: 60 };
    stores.sources.update(first.id, patch);
    stores.sources.update(first.id, { warnDays: 7, paused: true });
    stores.sources.update(first.id, {});
    expect(stores.sources.all()).toEqual([
      { ...first, ...patch, warnDays: 7, paused: true },
      second,
    ]);
  });

  // The stored token would be sent to the new address.
  test('cannot change the forge', () => {
    const before = stores.sources.add(source());
    // @ts-expect-error: neither by its type
    stores.sources.update(before.id, { kind: 'other', baseUrl: 'https://evil.example' });
    expect(only()).toEqual(before);
  });
});

describe('tokens', () => {
  const tokens = () => [text(only().token), text(only().nextToken), only().nextMissing];

  test('the next one waits, then takes the place of the first', () => {
    const { id } = stores.sources.add(source());
    stores.sources.setNextToken(id, bytes('next'));
    stores.sources.saveRun(id, { nextMissing: 3 });
    expect(tokens()).toEqual(['token of 1', 'next', 3]);
    stores.sources.promoteNextToken(id);
    expect(tokens()).toEqual(['next', null, null]);
  });

  test('those of another source do not move', () => {
    const { id } = stores.sources.add(source());
    const other = stores.sources.add(source());
    expect(text(other.token)).toBe('token of 2');
    stores.sources.setNextToken(other.id, bytes('next of 2'));
    stores.sources.setNextToken(id, bytes('next of 1'));
    stores.sources.promoteNextToken(id);
    expect(stores.sources.all().map((s) => [text(s.token), text(s.nextToken)])).toEqual([
      ['next of 1', null],
      ['token of 2', 'next of 2'],
    ]);
  });

  test('without a next one, the first stays', () => {
    const { id } = stores.sources.add(source());
    stores.sources.promoteNextToken(id);
    expect(tokens()).toEqual(['token of 1', null, null]);
  });

  test('another next one has not been counted yet, and it can be given up', () => {
    const { id } = stores.sources.add(source());
    stores.sources.setNextToken(id, bytes('next'));
    stores.sources.saveRun(id, { nextMissing: 3 });
    stores.sources.setNextToken(id, bytes('other'));
    expect(tokens()).toEqual(['token of 1', 'other', null]);
    stores.sources.saveRun(id, { nextMissing: 2 });
    stores.sources.setNextToken(id, null);
    expect(tokens()).toEqual(['token of 1', null, null]);
  });

  // It would otherwise take the place of a newer one at the next collection.
  test('a new token drops the one that was waiting', () => {
    const { id } = stores.sources.add(source());
    stores.sources.setNextToken(id, bytes('next'));
    stores.sources.saveRun(id, { nextMissing: 3 });
    stores.sources.setToken(id, bytes('new'));
    expect(tokens()).toEqual(['new', null, null]);
  });
});

describe('tokens in a real vault', () => {
  // With a secret, the vault neither reads nor writes any file.
  const vault = createVault(
    'a made-up secret of forty characters, ok',
    '/none',
    createLogger('error')
  );
  const baseUrl = 'https://forge.example';
  const add = () =>
    stores.sources.add(
      source({ baseUrl, sealToken: (id) => vault.seal('first', tokenContext({ id, baseUrl })) })
    );
  const open = () => vault.open(only().token, tokenContext(only()));

  test('open for the source as the database gives it back', () => {
    add();
    expect(tokenContext(only())).toBe('source:1:https://forge.example:token');
    expect(open()).toBe('first');
  });

  // Whoever can write to the file, without the key, would otherwise have it sent to them.
  test('no longer open once the address was changed in the file', () => {
    add();
    db.exec("UPDATE sources SET base_url = 'https://evil.example'");
    expect(only().baseUrl).toBe('https://evil.example');
    expect(open).toThrow(VaultError);
  });

  test('still open once the next one took the place of the first', () => {
    const added = add();
    stores.sources.setNextToken(added.id, vault.seal('next', tokenContext(added)));
    stores.sources.promoteNextToken(added.id);
    expect(open()).toBe('next');
  });
});

test('a run keeps what it does not name, and can erase', () => {
  const before = stores.sources.add(source());
  const run = {
    me: 'ann',
    rights: 'unverifiable',
    expiresAt: NOW + 5,
    lastTryAt: NOW,
    lastSuccessAt: NOW - 1,
    readUntil: NOW - 2,
    problem: 'rate_limited',
    resumeAt: NOW + 9,
    nextMissing: 0,
  } as const;
  stores.sources.saveRun(before.id, run);
  expect(only()).toEqual({ ...before, ...run });
  stores.sources.saveRun(before.id, { problem: null, resumeAt: null });
  expect(only()).toEqual({ ...before, ...run, problem: null, resumeAt: null });
});
