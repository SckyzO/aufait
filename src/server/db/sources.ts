import type { SourceStatus } from '../../shared/model.ts';
import type { OwnerKind, OwnerMode, TokenRights } from '../../shared/sources.ts';
import type { Db } from './database.ts';

export type SourceOwner = { login: string; kind: OwnerKind; mode: OwnerMode };
/** What the last collections found. */
export type Run = {
  me: string | null; // the account of the token
  rights: TokenRights | null;
  expiresAt: number | null;
  lastTryAt: number | null;
  lastSuccessAt: number | null;
  readUntil: number | null;
  problem: SourceStatus['problem'];
  resumeAt: number | null; // not to ask again before
  nextMissing: number | null; // repositories that the next token does not read yet
};
type Forge = { kind: string; baseUrl: string };
type Options = {
  name: string;
  publicUrl: string;
  everyMinutes: number;
  warnDays: number;
  paused: boolean;
};
export type Source = Forge &
  Options &
  Run & {
    id: string;
    addedAt: number;
    owners: SourceOwner[];
    token: Uint8Array; // sealed, like the next one
    nextToken: Uint8Array | null;
  };
export type NewSource = Forge &
  Omit<Options, 'paused'> & {
    addedAt: number;
    owners: SourceOwner[];
    /** A token is sealed for its source, whose id is only known once it is added. */
    sealToken: (id: string) => Uint8Array;
  };

/**
 * What a token is sealed for. With the address: changed in the file, it would have the token sent
 * to another server. The next token takes this same context: `promoteNextToken` copies its bytes.
 */
export const tokenContext = ({ id, baseUrl }: Pick<Source, 'id' | 'baseUrl'>): string =>
  `source:${id}:${baseUrl}:token`;

/** Another source already reads this owner: its repositories would be counted twice. */
export class OwnerTakenError extends Error {
  override name = 'OwnerTakenError';
  readonly login: string;

  constructor(login: string) {
    super(`another source already has the owner ${login}`);
    this.login = login;
  }
}

/** What makes two addresses the same forge. In lower case, with the port unless it is the usual one. */
export const hostOf = (baseUrl: string): string => new URL(baseUrl).host;

// Neither the kind nor the address: the stored token would be sent to another forge.
const OPTIONS: Record<keyof Options, string> = {
  name: 'name',
  publicUrl: 'public_url',
  everyMinutes: 'every_minutes',
  warnDays: 'warn_days',
  paused: 'paused',
};
const RUN: Record<keyof Run, string> = {
  me: 'me',
  rights: 'rights',
  expiresAt: 'expires_at',
  lastTryAt: 'last_try_at',
  lastSuccessAt: 'last_success_at',
  readUntil: 'read_until',
  problem: 'problem',
  resumeAt: 'resume_at',
  nextMissing: 'next_missing',
};

type SourceRow = Omit<Source, 'paused' | 'owners'> & { paused: number };

export function sourcesStore(
  db: Db,
  atomic: <T>(run: () => T) => T,
  /** The repositories and the items of a removed source go with it. */
  forgeChanged: () => void
) {
  const names = Object.entries({ ...OPTIONS, ...RUN }).map(
    ([name, column]) => `${column} AS ${name}`
  );
  const select = db.prepare(
    `SELECT CAST(id AS TEXT) AS id, kind, base_url AS baseUrl, added_at AS addedAt, token,
       next_token AS nextToken, ${names.join(', ')} FROM sources ORDER BY sources.id`
  );
  const insert = db.prepare(
    `INSERT INTO sources (kind, base_url, public_url, name, every_minutes, warn_days, added_at, token)
     VALUES (?, ?, ?, ?, ?, ?, ?, x'')`
  );
  const remove = db.prepare('DELETE FROM sources WHERE id = ?');
  const selectBaseUrl = db.prepare('SELECT base_url AS baseUrl FROM sources WHERE id = ?');
  const setToken = db.prepare(
    'UPDATE sources SET token = ?, next_token = NULL, next_missing = NULL WHERE id = ?'
  );
  const setNextToken = db.prepare(
    'UPDATE sources SET next_token = ?, next_missing = NULL WHERE id = ?'
  );
  const promoteNextToken = db.prepare(
    `UPDATE sources SET token = next_token, next_token = NULL, next_missing = NULL
     WHERE id = ? AND next_token IS NOT NULL`
  );
  const selectOwners = db.prepare(
    'SELECT login, kind, mode FROM owners WHERE source_id = ? ORDER BY rowid'
  );
  const ownerTaken = db.prepare(
    'SELECT 1 FROM owners WHERE host = ? AND login = ? AND source_id <> ?'
  );
  const insertOwner = db.prepare(
    'INSERT INTO owners (host, login, source_id, kind, mode) VALUES (?, ?, ?, ?, ?)'
  );
  const removeOwners = db.prepare('DELETE FROM owners WHERE source_id = ?');

  const toSource = (row: SourceRow): Source => ({
    ...row,
    paused: row.paused === 1,
    owners: selectOwners.all(row.id) as SourceOwner[],
  });
  const all = (): Source[] => (select.all() as unknown as SourceRow[]).map(toSource);

  function set<T extends object>(id: string, columns: Record<keyof T, string>, patch: Partial<T>) {
    const names = (Object.keys(columns) as (keyof T)[]).filter((name) => patch[name] !== undefined);
    if (names.length === 0) return;
    const values = names.map((name) => patch[name] as string | number | boolean | null);
    db.prepare(
      `UPDATE sources SET ${names.map((name) => `${columns[name]} = ?`).join(', ')} WHERE id = ?`
    ).run(...values.map((value) => (typeof value === 'boolean' ? Number(value) : value)), id);
  }

  function setOwners(id: string, baseUrl: string, owners: SourceOwner[]): void {
    const host = hostOf(baseUrl);
    const taken = owners.find(({ login }) => ownerTaken.get(host, login, id));
    if (taken) throw new OwnerTakenError(taken.login);
    removeOwners.run(id);
    for (const { login, kind, mode } of owners) insertOwner.run(host, login, id, kind, mode);
  }

  return {
    all,
    /** Throws an OwnerTakenError, like `update`, and then changes nothing. */
    add: (source: NewSource): Source =>
      atomic(() => {
        const { kind, baseUrl, publicUrl, name, everyMinutes, warnDays, addedAt } = source;
        const id = String(
          insert.run(kind, baseUrl, publicUrl, name, everyMinutes, warnDays, addedAt)
            .lastInsertRowid
        );
        setOwners(id, baseUrl, source.owners);
        setToken.run(source.sealToken(id), id);
        return all().find((added) => added.id === id)!;
      }),
    update(id: string, patch: Partial<Options & { owners: SourceOwner[] }>): void {
      atomic(() => {
        const row = selectBaseUrl.get(id) as { baseUrl: string } | undefined;
        if (row && patch.owners) setOwners(id, row.baseUrl, patch.owners);
        set<Options>(id, OPTIONS, patch);
      });
    },
    /** With its repositories, its items and their marks. My choices for the repositories stay. */
    remove(id: string): void {
      remove.run(id);
      forgeChanged();
    },
    /** In place at once: a token that was waiting is older, and is dropped. */
    setToken(id: string, sealed: Uint8Array): void {
      setToken.run(sealed, id);
    },
    setNextToken(id: string, sealed: Uint8Array | null): void {
      setNextToken.run(sealed, id);
    },
    promoteNextToken(id: string): void {
      promoteNextToken.run(id);
    },
    saveRun(id: string, run: Partial<Run>): void {
      set<Run>(id, RUN, run);
    },
  };
}
