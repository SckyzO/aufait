import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { Database } from 'node:sqlite';

// Node 26 renamed DatabaseSync, now deprecated. @types/node only knows the old
// name: remove this block as soon as it declares Database.
declare module 'node:sqlite' {
  class Database extends DatabaseSync {}
}

export type Db = Database;

/** Its message is written for the administrator, and shown to them as it is. */
export class DataDirError extends Error {
  override name = 'DataDirError';
}

// The position gives the version: only ever append, a released one never changes.
const MIGRATIONS = [
  `CREATE TABLE settings (
     key TEXT PRIMARY KEY, -- 'general.language'
     value TEXT NOT NULL -- JSON
   ) STRICT;
   CREATE TABLE marks (
     item_id TEXT PRIMARY KEY,
     snoozed_at INTEGER, -- null: not snoozed
     snoozed_until INTEGER, -- null: until the next human activity
     seen_at INTEGER
   ) STRICT;
   CREATE TABLE visit (
     id INTEGER PRIMARY KEY CHECK (id = 1),
     reference INTEGER,
     last_request_at INTEGER
   ) STRICT;
   CREATE TABLE auth (
     id INTEGER PRIMARY KEY CHECK (id = 1),
     password_hash TEXT NOT NULL
   ) STRICT;
   CREATE TABLE sessions (
     id_hash TEXT PRIMARY KEY,
     expires_at INTEGER NOT NULL
   ) STRICT;`,
];

// Node does not wait at all by default: any write of another process (a backup,
// an old container still stopping) would make ours fail.
const LOCK_TIMEOUT_MS = 5000;

export function openDatabase(path: string, migrations: readonly string[] = MIGRATIONS): Db {
  let db: Db | undefined;
  try {
    db = new Database(path, { timeout: LOCK_TIMEOUT_MS });
    // Comes first: everything below writes to the file.
    refuseNewer(db, path, migrations.length);
    db.exec('PRAGMA journal_mode = WAL');
    migrate(db, migrations);
    checkWritable(db);
    return db;
  } catch (error) {
    db?.close();
    throw isAccessError(error) ? accessError(path, error) : error;
  }
}

/** All or nothing. Does not nest. */
export function transaction<T>(db: Db, run: () => T): T {
  // IMMEDIATE: a transaction that reads first and then writes fails without
  // waiting if another process wrote in between.
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    // SQLite has already rolled back after some errors, a full disk for example.
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

function migrate(db: Db, migrations: readonly string[]): void {
  for (const [index, sql] of migrations.entries()) {
    transaction(db, () => {
      // Read under the lock: another process may be migrating the same file.
      if (readVersion(db) > index) return;
      db.exec(sql);
      db.exec(`PRAGMA user_version = ${index + 1}`);
    });
  }
}

// SQLite opens a file it cannot write without a word, and even BEGIN IMMEDIATE
// goes through: only a write tells, and it must not wait for the first click.
function checkWritable(db: Db): void {
  transaction(db, () => db.exec(`PRAGMA user_version = ${readVersion(db)}`));
}

function refuseNewer(db: Db, path: string, known: number): void {
  const version = readVersion(db);
  if (version > known) {
    throw new DataDirError(
      `${path}: database was written by a newer version (schema ${version}, this one knows ${known}). Run that version again, or restore a backup`
    );
  }
}

function readVersion(db: Db): number {
  return Number(db.prepare('PRAGMA user_version').get()?.user_version);
}

function isAccessError(error: unknown): error is Error {
  if (!(error instanceof Error && 'errcode' in error)) return false;
  // The low byte is the kind of error, the rest a detail: SQLITE_READONLY is 8
  // and SQLITE_CANTOPEN 14.
  const kind = Number(error.errcode) & 0xff;
  return kind === 8 || kind === 14;
}

function accessError(path: string, cause: Error): DataDirError {
  const dir = dirname(path);
  if (!existsSync(dir)) {
    return new DataDirError(`The data directory ${dir} does not exist: create it`, { cause });
  }
  const uid = process.getuid?.();
  return new DataDirError(
    `Cannot write to the data directory ${dir} as UID ${uid} (${cause.message}). ` +
      `Give it to this user, on the host if it is mounted from there: chown -R ${uid}:${process.getgid?.()} <directory>`,
    { cause }
  );
}
