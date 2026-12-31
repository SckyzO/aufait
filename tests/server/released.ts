/** The database as the releases made it, copied so that a change to the code cannot change it too. */

// As the first release created it.
export const LOT_1 = `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE marks (
    item_id TEXT PRIMARY KEY, snoozed_at INTEGER, snoozed_until INTEGER, seen_at INTEGER
  ) STRICT;
  CREATE TABLE visit (
    id INTEGER PRIMARY KEY CHECK (id = 1), reference INTEGER, last_request_at INTEGER
  ) STRICT;
  CREATE TABLE auth (id INTEGER PRIMARY KEY CHECK (id = 1), password_hash TEXT NOT NULL) STRICT;
  CREATE TABLE sessions (id_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL) STRICT;
  INSERT INTO settings VALUES ('general.weeks', '26');
  INSERT INTO marks VALUES ('a#1', 1, 2, NULL), ('a#2', 3, NULL, 4);
  INSERT INTO visit VALUES (1, 5, 6);
  INSERT INTO auth VALUES (1, 'the hash');
  INSERT INTO sessions VALUES ('session', 1000);`;

// What 0.1.0 adds to the tables above: a database of that release is on someone's disk.
export const LOT_2 = `CREATE TABLE sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    base_url TEXT NOT NULL,
    public_url TEXT NOT NULL,
    name TEXT NOT NULL,
    every_minutes INTEGER NOT NULL,
    warn_days INTEGER NOT NULL,
    paused INTEGER NOT NULL DEFAULT 0,
    added_at INTEGER NOT NULL,
    token BLOB NOT NULL,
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
    login TEXT NOT NULL COLLATE NOCASE,
    source_id INTEGER NOT NULL REFERENCES sources ON DELETE CASCADE,
    kind TEXT NOT NULL,
    mode TEXT NOT NULL,
    PRIMARY KEY (host, login)
  ) STRICT;
  CREATE TABLE repos (
    id TEXT PRIMARY KEY,
    source_id INTEGER NOT NULL REFERENCES sources ON DELETE CASCADE,
    listed INTEGER NOT NULL,
    read_at INTEGER,
    readable INTEGER NOT NULL DEFAULT 1,
    default_ci TEXT,
    data TEXT NOT NULL
  ) STRICT;
  CREATE INDEX repos_of_source ON repos (source_id);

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
    data TEXT NOT NULL
  ) STRICT;
  CREATE INDEX items_of_repo ON items (repo_id);

  CREATE TRIGGER item_removed AFTER DELETE ON items BEGIN
    DELETE FROM marks WHERE item_id = OLD.id;
    DELETE FROM repos WHERE id = OLD.repo_id AND listed = 0
      AND NOT EXISTS (SELECT 1 FROM items WHERE repo_id = OLD.repo_id);
  END;`;

/** The schema of 0.2.0, the release before the version that runs these tests. */
export const V0_2_0 = [LOT_1, LOT_2, 'ALTER TABLE marks ADD COLUMN hidden_at INTEGER'];
