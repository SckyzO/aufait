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

  `CREATE TABLE sources (
     id INTEGER PRIMARY KEY AUTOINCREMENT, -- never given twice: tokens are sealed for it
     kind TEXT NOT NULL,
     base_url TEXT NOT NULL,
     public_url TEXT NOT NULL,
     name TEXT NOT NULL,
     every_minutes INTEGER NOT NULL,
     warn_days INTEGER NOT NULL,
     paused INTEGER NOT NULL DEFAULT 0,
     added_at INTEGER NOT NULL,
     token BLOB NOT NULL, -- sealed, like the next one
     next_token BLOB,
     me TEXT,
     rights TEXT,
     expires_at INTEGER,
     last_try_at INTEGER,
     last_success_at INTEGER,
     read_until INTEGER,
     problem TEXT,
     resume_at INTEGER,
     next_missing INTEGER
   ) STRICT;
   CREATE TABLE owners (
     host TEXT NOT NULL,
     login TEXT NOT NULL COLLATE NOCASE, -- as the forge writes it
     source_id INTEGER NOT NULL REFERENCES sources ON DELETE CASCADE,
     kind TEXT NOT NULL,
     mode TEXT NOT NULL,
     PRIMARY KEY (host, login)
   ) STRICT;
   CREATE TABLE repos (
     id TEXT PRIMARY KEY,
     source_id INTEGER NOT NULL REFERENCES sources ON DELETE CASCADE,
     listed INTEGER NOT NULL, -- 0: only here for its items
     read_at INTEGER, -- null: never read
     readable INTEGER NOT NULL DEFAULT 1,
     default_ci TEXT, -- JSON, null: never asked
     data TEXT NOT NULL -- JSON
   ) STRICT;
   CREATE INDEX repos_of_source ON repos (source_id);
   -- No foreign key: a choice outlives the repository.
   CREATE TABLE repo_choices (
     repo_id TEXT PRIMARY KEY,
     follow TEXT NOT NULL,
     pinned INTEGER NOT NULL
   ) STRICT;
   CREATE TABLE items (
     id TEXT PRIMARY KEY,
     repo_id TEXT NOT NULL REFERENCES repos ON DELETE CASCADE,
     ref TEXT NOT NULL,
     state TEXT NOT NULL,
     updated_at INTEGER NOT NULL,
     closed_at INTEGER,
     mine INTEGER NOT NULL,
     data TEXT NOT NULL -- JSON, the rest
   ) STRICT;
   CREATE INDEX items_of_repo ON items (repo_id);
   -- Here rather than in each statement that removes items: a cascade goes through it too.
   CREATE TRIGGER item_removed AFTER DELETE ON items BEGIN
     DELETE FROM marks WHERE item_id = OLD.id;
     DELETE FROM repos WHERE id = OLD.repo_id AND listed = 0
       AND NOT EXISTS (SELECT 1 FROM items WHERE repo_id = OLD.repo_id);
   END;`,

  `ALTER TABLE marks ADD COLUMN hidden_at INTEGER; -- null: not hidden`,

  // 1 until a search for what involves me has been read to its end since the repository was listed.
  `ALTER TABLE repos ADD COLUMN first_reading INTEGER NOT NULL DEFAULT 0;`,

  `CREATE TABLE cycles (
     id INTEGER PRIMARY KEY,
     source_id INTEGER NOT NULL REFERENCES sources ON DELETE CASCADE,
     started_at INTEGER NOT NULL,
     ended_at INTEGER NOT NULL,
     problem TEXT, -- null: it went well
     repos INTEGER NOT NULL,
     items INTEGER NOT NULL,
     graphql INTEGER NOT NULL,
     rest INTEGER NOT NULL,
     searches INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX cycles_of_source ON cycles (source_id);`,

  `CREATE TABLE spaces (
     id INTEGER PRIMARY KEY AUTOINCREMENT, -- never given twice: an address may still name it
     name TEXT NOT NULL,
     rank INTEGER NOT NULL
   ) STRICT;
   -- No link to the owners of the sources: what I chose outlives the source.
   CREATE TABLE space_owners (
     host TEXT NOT NULL,
     login TEXT NOT NULL COLLATE NOCASE,
     space_id INTEGER NOT NULL REFERENCES spaces ON DELETE CASCADE,
     PRIMARY KEY (host, login)
   ) STRICT;
   ALTER TABLE repo_choices ADD COLUMN space TEXT NOT NULL DEFAULT 'auto'; -- 'auto', 'none', or the id of a space`,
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

/** For a file of the data directory that cannot be read or written. */
export function accessError(path: string, cause: Error): DataDirError {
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
