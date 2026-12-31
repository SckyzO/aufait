import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createSnapshot } from '../../src/server/collect/snapshot.ts';
import { DataDirError, type Db, openDatabase } from '../../src/server/db/database.ts';
import { createStores } from '../../src/server/db/stores.ts';
import { recordVisit } from '../../src/server/routes/view.ts';
import { DEFAULT_SETTINGS } from '../../src/shared/settings.ts';
import { viewOf } from '../rules/build.ts';
import { LOT_1, LOT_2, V0_2_0 } from './released.ts';

const NOW = Date.UTC(2026, 0, 15, 12);
const D = 86_400_000;

let dir: string;
let path: string;
let opened: Db[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aufait-'));
  path = join(dir, 'aufait.db');
  opened = [];
});

afterEach(() => {
  for (const db of opened) if (db.isOpen) db.close();
  rmSync(dir, { recursive: true });
});

function open(...args: Parameters<typeof openDatabase>): Db {
  const db = openDatabase(...args);
  opened.push(db);
  return db;
}

const memory = () => createStores(open(':memory:'));

const pragma = (db: Db, name: string) => Object.values(db.prepare(`PRAGMA ${name}`).get() ?? {})[0];

function failure(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error('expected an error');
}

describe('migrations', () => {
  const FIRST = 'CREATE TABLE a (x INTEGER) STRICT; INSERT INTO a VALUES (1)';
  const SECOND = 'ALTER TABLE a ADD COLUMN y INTEGER; UPDATE a SET y = x + 1';

  test('each runs once, in order, and keeps the data', () => {
    open(path, [FIRST]).close();
    open(path, [FIRST, SECOND]).close();
    const db = open(path, [FIRST, SECOND]);
    expect(db.prepare('SELECT x, y FROM a').all()).toEqual([{ x: 1, y: 2 }]);
    expect(pragma(db, 'user_version')).toBe(2);
  });

  test('one that fails leaves nothing behind, and keeps those before it', () => {
    const broken = 'CREATE TABLE b (x INTEGER) STRICT; INSERT INTO missing VALUES (1)';
    expect(() => open(path, [FIRST, broken])).toThrow(/missing/);
    const db = open(path, [FIRST]);
    expect(pragma(db, 'user_version')).toBe(1);
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all()).toEqual([
      { name: 'a' },
    ]);
  });

  test('a database written by a newer version is refused, and left as it was', () => {
    open(path, [FIRST, SECOND]).close();
    const before = readFileSync(path);
    expect(() => open(path, [FIRST])).toThrow(/database was written by a newer version/);
    expect(readFileSync(path).equals(before)).toBe(true);
  });
});

test('a database from before the sources opens with all it holds', () => {
  open(path, [LOT_1]).close();
  const stores = createStores(open(path));
  expect(stores.auth.hash()).toBe('the hash');
  expect(stores.sessions.valid('session', 999)).toBe(true);
  expect(stores.settings.get().general.weeks).toBe(26);
  expect(stores.visit.get()).toEqual({ reference: 5, lastRequestAt: 6 });
  expect(stores.marks.all()).toEqual([
    { itemId: 'a#1', snooze: { at: 1, until: 2 }, seenAt: null, hiddenAt: null },
    { itemId: 'a#2', snooze: { at: 3, until: null }, seenAt: 4, hiddenAt: null },
  ]);
  expect(stores.sources.all()).toEqual([]);
  expect(stores.forge.repos()).toEqual([]);
});

test('a database of 0.1.0 keeps its marks, none of them hidden', () => {
  open(path, [LOT_1, LOT_2]).close();
  const db = open(path);
  expect(pragma(db, 'user_version')).toBe(6);
  const { marks } = createStores(db);
  expect(marks.all()).toEqual([
    { itemId: 'a#1', snooze: { at: 1, until: 2 }, seenAt: null, hiddenAt: null },
    { itemId: 'a#2', snooze: { at: 3, until: null }, seenAt: 4, hiddenAt: null },
  ]);
  marks.hide(['a#1'], NOW);
  expect(marks.all()[0]).toEqual({
    itemId: 'a#1',
    snooze: { at: 1, until: 2 },
    seenAt: null,
    hiddenAt: NOW,
  });
});

// What a release leaves of a source in use: an owner, a repository pinned and chosen, two items.
const IN_USE = `
  INSERT INTO sources (kind, base_url, public_url, name, every_minutes, warn_days, added_at, token, me)
    VALUES ('github', 'https://forge.example', 'https://forge.example', 'Work', 10, 30, 0, x'00', 'ann');
  INSERT INTO owners VALUES ('forge.example', 'acme', 1, 'org', 'all');
  INSERT INTO repos (id, source_id, listed, data) VALUES ('forge.example/1', 1, 1,
    '{"forgeId":"1","owner":{"login":"Acme","kind":"org"},"name":"widget","branch":null,
      "canAdmin":true,"canMerge":true,"createdAt":0,"archived":false,"fork":false}');
  INSERT INTO repo_choices VALUES ('forge.example/1', 'full', 1);`;

test.each([
  // 0.1.0 could not hide a ticket yet: it is snoozed there.
  ['0.1.0', [LOT_1, LOT_2], 'snoozed_at', { snooze: { at: 7, until: null }, hiddenAt: null }],
  ['0.2.0', V0_2_0, 'hidden_at', { snooze: null, hiddenAt: 7 }],
])('a database of %s keeps what I chose, and takes spaces', (_, release, column, mark) => {
  const old = open(path, release);
  old.exec(IN_USE);
  const insert = old.prepare(
    "INSERT INTO items VALUES (?, 'forge.example/1', ?, 'open', 1, NULL, 1, ?)"
  );
  for (const number of [1, 2]) {
    const author = { login: 'bob', bot: false };
    const data = {
      number,
      type: 'issue',
      title: `Report ${number}`,
      author,
      draft: false,
      createdAt: 1,
      assignedAt: 1,
      reviewRequest: null,
      mentionedAt: null,
      acts: [{ at: 1, knownAt: 1, by: author, kind: 'open' }],
      pr: null,
    };
    insert.run(`forge.example/1#${number}`, `r${number}`, JSON.stringify(data));
  }
  old.exec(`INSERT INTO marks (item_id, ${column}) VALUES ('forge.example/1#2', 7)`);
  old.close();

  const stores = createStores(open(path));
  expect(stores.forge.repos()).toMatchObject([
    { id: 'forge.example/1', choice: { follow: 'full', pinned: true, space: 'auto' } },
  ]);
  expect(stores.forge.items().map(({ id }) => id)).toEqual([
    'forge.example/1#1',
    'forge.example/1#2',
  ]);
  expect(stores.marks.all()).toContainEqual({ itemId: 'forge.example/1#2', seenAt: null, ...mark });
  expect(stores.spaces.all()).toEqual([]);
  const id = stores.spaces.add('Office')!;
  stores.spaces.setOwner({ host: 'forge.example', login: 'Acme' }, id);
  stores.forge.choose('forge.example/1', { space: id });
  expect(stores.forge.repos()[0]?.choice).toEqual({ follow: 'full', pinned: true, space: id });
  const snapshot = createSnapshot(stores, () => NOW)();
  const view = viewOf(snapshot, { marks: stores.marks.all(), spaceId: id });
  expect(view.inbox().todo).toMatchObject([{ title: 'Report 1', reason: 'assigned' }]);
  expect(view.inbox()[column === 'hidden_at' ? 'hidden' : 'snoozed']).toMatchObject([
    { title: 'Report 2' },
  ]);
  expect(view.overview().boxes.tickets.count).toBe(column === 'hidden_at' ? 1 : 2);
  expect(stores.settings.get().general.weeks).toBe(26);
  expect(stores.visit.get()).toEqual({ reference: 5, lastRequestAt: 6 });
});

test('a failed space deletion keeps its owners and repository choices together', () => {
  const db = open(':memory:');
  const stores = createStores(db);
  const id = stores.spaces.add('Office')!;
  stores.spaces.setOwner({ host: 'forge.example', login: 'acme' }, id);
  stores.forge.choose('forge.example/1', { space: id });
  const before = stores.spaces.all();
  db.exec("CREATE TRIGGER fail BEFORE DELETE ON spaces BEGIN SELECT RAISE(ABORT, 'full'); END");
  expect(() => stores.spaces.remove(id)).toThrow('full');
  expect(stores.spaces.all()).toEqual(before);
  expect(db.prepare('SELECT space FROM repo_choices').all()).toEqual([{ space: id }]);
});

test('a space takes its owners with it, and its repositories go back to theirs', () => {
  const db = open(':memory:');
  const stores = createStores(db);
  const id = stores.spaces.add('Office')!;
  stores.spaces.setOwner({ host: 'forge.example', login: 'acme' }, id);
  stores.forge.choose('forge.example/1', { space: id, pinned: true });
  stores.spaces.remove(id);
  expect(db.prepare('SELECT * FROM space_owners').all()).toEqual([]);
  expect(db.prepare('SELECT pinned, space FROM repo_choices').all()).toEqual([
    { pinned: 1, space: 'auto' },
  ]);
});

describe('data directory', () => {
  const uid = String(process.getuid?.());

  afterEach(() => chmodSync(dir, 0o755));

  test('one that is not writable is refused with the way out', () => {
    chmodSync(dir, 0o555);
    const error = failure(() => open(path));
    expect(error).toBeInstanceOf(DataDirError);
    expect(error.message).toContain(dir);
    expect(error.message).toContain(uid);
    expect(error.message).toContain('chown');
  });

  // What a first run as root leaves behind: SQLite opens such a file without a
  // word, and would only fail at the first write.
  test('a database file that is not writable is refused too', () => {
    open(path).close();
    chmodSync(path, 0o444);
    expect(failure(() => open(path))).toBeInstanceOf(DataDirError);
  });

  test('one that does not exist is not a matter of rights', () => {
    const missing = join(dir, 'missing');
    const error = failure(() => open(join(missing, 'aufait.db')));
    expect(error).toBeInstanceOf(DataDirError);
    expect(error.message).toContain(`${missing} does not exist`);
    expect(error.message).not.toContain('chown');
  });
});

describe('two processes on one file', () => {
  test('a request still being committed keeps the visit going', async () => {
    const stores = createStores(open(path));
    const minute = 60_000;
    stores.visit.set({ reference: NOW - D, lastRequestAt: NOW - 30 * minute });
    // The previous request was just before the timeout. Its write is still in progress.
    const other = spawn(process.execPath, [
      '-e',
      `const db = new (require('node:sqlite').Database)(process.argv[1]);
       db.exec('BEGIN IMMEDIATE');
       db.prepare('UPDATE visit SET last_request_at = ?').run(${NOW - 10});
       console.log('locked');
       setTimeout(() => { db.exec('COMMIT'); db.close(); }, 200);`,
      path,
    ]);
    const closed = once(other, 'close');
    await once(other.stdout, 'data');
    const visit = recordVisit(stores, NOW);
    await closed;
    expect(visit).toEqual({ reference: NOW - D, lastRequestAt: NOW });
    expect(stores.visit.get()).toEqual(visit);
  });

  test('a file uses a write-ahead log', () =>
    expect(pragma(open(path), 'journal_mode')).toBe('wal'));

  test('a write waits for the one in progress', async () => {
    const stores = createStores(open(path));
    const other = spawn(process.execPath, [
      '-e',
      `const db = new (require('node:sqlite').Database)(process.argv[1]);
       db.exec('BEGIN IMMEDIATE');
       console.log('locked');
       setTimeout(() => { db.exec('COMMIT'); db.close(); }, 200);`,
      path,
    ]);
    await once(other.stdout, 'data');
    stores.marks.seen(['a#1'], NOW);
    expect(stores.marks.all()).toHaveLength(1);
    await once(other, 'close');
  });
});

describe('settings', () => {
  // As an older or a newer version would have left it.
  const write = (db: Db, key: string, value: unknown) =>
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));

  test('an empty database gives the defaults', () =>
    expect(memory().settings.get()).toEqual(DEFAULT_SETTINGS));

  test('a patch keeps the rest, and survives a reopening', () => {
    const db = open(path);
    const { settings } = createStores(db);
    settings.patch({ general: { language: 'fr' }, appearance: { theme: 'dark' } });
    const expected = {
      ...DEFAULT_SETTINGS,
      general: { ...DEFAULT_SETTINGS.general, language: 'fr', weeks: 4 },
      appearance: { ...DEFAULT_SETTINGS.appearance, theme: 'dark' },
    };
    expect(settings.patch({ general: { weeks: 4 } })).toEqual(expected);
    db.close();
    expect(createStores(open(path)).settings.get()).toEqual(expected);
  });

  test('what is followed and how I am warned are saved too', () => {
    const db = open(path);
    const changes = {
      repos: { forks: true },
      alerts: { lateMinutes: 30, heartbeatUrl: 'https://beat.example.com/ping/abc' },
    };
    const expected = {
      ...DEFAULT_SETTINGS,
      repos: { forks: true, archived: false, newRepos: true },
      alerts: changes.alerts,
    };
    expect(createStores(db).settings.patch(changes)).toEqual(expected);
    db.close();
    expect(createStores(open(path)).settings.get()).toEqual(expected);
  });

  test('every setting can be patched', () =>
    expect(memory().settings.patch(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS));

  test.each<[string, unknown]>([
    ['value', { general: { weeks: 4, language: 'xx' } }],
    ['setting', { general: { weeks: 4, langage: 'fr' } }],
    ['section', { general: { weeks: 4 }, generale: {} }],
    ['shape', { general: 'fr' }],
  ])('an unknown %s is refused, and nothing is written', (_, patch) => {
    const { settings } = memory();
    expect(() => settings.patch(patch as never)).toThrow();
    expect(settings.get()).toEqual(DEFAULT_SETTINGS);
  });

  test('a setting the database does not have yet takes its default', () => {
    const db = open(':memory:');
    write(db, 'general.weeks', 26);
    expect(createStores(db).settings.get()).toEqual({
      ...DEFAULT_SETTINGS,
      general: { ...DEFAULT_SETTINGS.general, weeks: 26 },
    });
  });

  test('an instance from before the looks of the boxes draws charts', () => {
    const db = open(':memory:');
    write(db, 'general.language', 'fr');
    write(db, 'appearance.sidebar', 'collapsed');
    expect(createStores(db).settings.get().overview).toEqual({ boxes: 'charts', hidden: [] });
  });

  test('a value or a setting that no longer exists does not take the others with it', () => {
    const db = open(':memory:');
    write(db, 'appearance.accent', 'mauve');
    write(db, 'appearance.density', 'compact');
    write(db, 'appearance.font', 'serif');
    write(db, 'layout.columns', 3);
    write(db, 'general.weeks', 26);
    expect(createStores(db).settings.get()).toEqual({
      ...DEFAULT_SETTINGS,
      general: { ...DEFAULT_SETTINGS.general, weeks: 26 },
      appearance: { ...DEFAULT_SETTINGS.appearance, density: 'compact' },
    });
  });
});

describe('marks', () => {
  test('snooze gives back what was there, and restore puts it back', () => {
    const { marks } = memory();
    marks.seen(['a#1'], NOW - D);
    const before = marks.all();
    const events = new Map([
      ['a#1', NOW - 2 * D],
      ['b#2', NOW - 3 * D],
    ]);
    const previous = marks.snooze(events, NOW + D);
    expect(previous).toEqual([
      { itemId: 'a#1', snooze: null, seenAt: NOW - D, hiddenAt: null },
      { itemId: 'b#2', snooze: null, seenAt: null, hiddenAt: null },
    ]);
    expect(marks.all()).toEqual([
      {
        itemId: 'a#1',
        snooze: { at: NOW - 2 * D, until: NOW + D },
        seenAt: NOW - D,
        hiddenAt: null,
      },
      { itemId: 'b#2', snooze: { at: NOW - 3 * D, until: NOW + D }, seenAt: null, hiddenAt: null },
    ]);
    marks.restore(previous);
    expect(marks.all()).toEqual(before);
  });

  test('seen gives back what was there, and keeps the snooze', () => {
    const { marks } = memory();
    marks.snooze(new Map([['a#1', NOW - D]]), null);
    const before = marks.all();
    const previous = marks.seen(['a#1'], NOW);
    expect(previous).toEqual(before);
    expect(marks.all()).toEqual([
      { itemId: 'a#1', snooze: { at: NOW - D, until: null }, seenAt: NOW, hiddenAt: null },
    ]);
    marks.restore(previous);
    expect(marks.all()).toEqual(before);
  });

  test('a hidden item is remembered by that alone, and shown again it leaves no trace', () => {
    const { marks } = memory();
    const before = marks.hide(['a#1'], NOW);
    expect(before).toEqual([{ itemId: 'a#1', snooze: null, seenAt: null, hiddenAt: null }]);
    expect(marks.all()).toEqual([{ itemId: 'a#1', snooze: null, seenAt: null, hiddenAt: NOW }]);
    const hidden = marks.show(['a#1']);
    expect(hidden).toEqual([{ itemId: 'a#1', snooze: null, seenAt: null, hiddenAt: NOW }]);
    expect(marks.all()).toEqual([]);
    marks.restore(hidden);
    expect(marks.all()).toEqual(hidden);
    marks.restore(before);
    expect(marks.all()).toEqual([]);
  });

  test('an item named twice is still restored', () => {
    const { marks } = memory();
    marks.restore(marks.seen(['a#1', 'a#1'], NOW));
    expect(marks.all()).toEqual([]);
  });

  // The trigger stands for whatever may fail halfway: a full disk, for example.
  test.each<[string, (marks: ReturnType<typeof createStores>['marks']) => unknown]>([
    [
      'snooze',
      (marks) =>
        marks.snooze(
          new Map([
            ['a#1', NOW],
            ['bad', NOW],
          ]),
          null
        ),
    ],
    ['seen', (marks) => marks.seen(['a#1', 'bad'], NOW)],
    [
      'restore',
      (marks) =>
        marks.restore(
          ['a#1', 'bad'].map((itemId) => ({ itemId, snooze: null, seenAt: NOW, hiddenAt: null }))
        ),
    ],
  ])('%s is all or nothing', (_, run) => {
    const db = open(':memory:');
    db.exec(`CREATE TRIGGER fail BEFORE INSERT ON marks WHEN NEW.item_id = 'bad'
             BEGIN SELECT RAISE(ABORT, 'halfway'); END`);
    const { marks } = createStores(db);
    expect(() => run(marks)).toThrow(/halfway/);
    expect(marks.all()).toEqual([]);
    expect(marks.seen(['c#3'], NOW)).toHaveLength(1);
  });
});

test('the visit is empty, then the last one set', () => {
  const { visit } = memory();
  expect(visit.get()).toEqual({ reference: null, lastRequestAt: null });
  visit.set({ reference: null, lastRequestAt: NOW });
  visit.set({ reference: NOW, lastRequestAt: NOW + D });
  expect(visit.get()).toEqual({ reference: NOW, lastRequestAt: NOW + D });
});

test('the password hash is absent, then the last one set', () => {
  const { auth } = memory();
  expect(auth.hash()).toBeNull();
  auth.setHash('first');
  auth.setHash('second');
  expect(auth.hash()).toBe('second');
});

describe('sessions', () => {
  const count = (db: Db) => db.prepare('SELECT count(*) AS n FROM sessions').get()?.n;

  test('valid until it expires, and unknown otherwise', () => {
    const { sessions } = memory();
    sessions.add('a', NOW, NOW - D);
    expect(sessions.valid('a', NOW - 1)).toBe(true);
    expect(sessions.valid('b', NOW - 1)).toBe(false);
    expect(sessions.valid('a', NOW)).toBe(false);
  });

  test('a new one erases those that have expired, and only those', () => {
    const db = open(':memory:');
    const { sessions } = createStores(db);
    sessions.add('old', NOW, NOW - D);
    sessions.add('current', NOW + 1, NOW - D);
    expect(count(db)).toBe(2);
    sessions.add('new', NOW + D, NOW);
    expect(count(db)).toBe(2);
    expect(sessions.valid('current', NOW)).toBe(true);
    expect(sessions.valid('new', NOW)).toBe(true);
  });

  test('a new password ends them all, or changes nothing if it fails', () => {
    const db = open(':memory:');
    const { auth, sessions } = createStores(db);
    sessions.add('a', NOW + D, NOW);
    db.exec("CREATE TRIGGER full BEFORE INSERT ON auth BEGIN SELECT RAISE(ABORT, 'full'); END");
    expect(() => auth.setHash('first')).toThrow('full');
    expect(sessions.valid('a', NOW)).toBe(true);
    db.exec('DROP TRIGGER full');
    auth.setHash('first');
    expect(sessions.valid('a', NOW)).toBe(false);
  });

  test('remove ends one, clear ends them all', () => {
    const { sessions } = memory();
    for (const id of ['a', 'b', 'c']) sessions.add(id, NOW + D, NOW);
    const valid = () => ['a', 'b', 'c'].filter((id) => sessions.valid(id, NOW));
    sessions.remove('a');
    expect(valid()).toEqual(['b', 'c']);
    sessions.clear();
    expect(valid()).toEqual([]);
  });
});
