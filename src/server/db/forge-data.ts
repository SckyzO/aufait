import type { PullState, StoredAct } from '../../shared/model.ts';
import type { RepoChoice } from '../../shared/sources.ts';
import type { BranchCi, ForgeItem, ForgeRepo } from '../forges/connector.ts';
import type { Db } from './database.ts';
import { hostOf } from './sources.ts';

// Both hold facts, never what a rule makes of them: a setting then applies to all
// that is stored, without reading the forge again.
export type StoredRepo = ForgeRepo & {
  id: string; // `${host}/${forgeId}`
  sourceId: string;
  /** False: the forge did not list it among mine. It is only here for its items. */
  listed: boolean;
  missing?: true; // absent from the last listing; a fresh repoData clears it
  firstReading?: true; // not all that was there is read yet: what is found in it is history
  readAt: number | null; // the last complete reading, null before the first
  readable: boolean;
  /** With the branch it is about: another one now means asking again. Null: never asked. */
  defaultCi: (BranchCi & Pick<ForgeRepo, 'branch'> & { askedAt?: number }) | null;
  choice: RepoChoice;
};
export type StoredItem = Omit<ForgeItem, 'repo' | 'acts' | 'pr'> & {
  id: string; // `${repoId}#${number}`
  repoId: string;
  mine: boolean; // the forge gave it, the last time, among all that involves me
  acts: StoredAct[]; // the last one of each author
  pr: (PullState & { head: string }) | null;
};
export type StoredCheck = { id: string; head: string } & Pick<PullState, 'ci' | 'conflictSince'>;
/** My choice for a repository, whether or not the database has it. */
export type StoredChoice = RepoChoice & { id: string };

/** What a repository is stored under. A rename or a transfer on its forge leaves it. */
export const repoIdOf = (baseUrl: string, forgeId: string): string =>
  `${hostOf(baseUrl)}/${forgeId}`;

type RepoRow = {
  id: string;
  sourceId: string;
  listed: number;
  readAt: number | null;
  readable: number;
  firstReading: number;
  defaultCi: string | null;
  data: string;
  follow: RepoChoice['follow'] | null;
  pinned: number | null;
  space: string | null;
};
type ItemColumns = 'id' | 'repoId' | 'ref' | 'state' | 'updatedAt' | 'closedAt';
type ItemRow = Pick<StoredItem, ItemColumns> & { mine: number; data: string };

const toRepo = ({ data, follow, pinned, space, firstReading, ...row }: RepoRow): StoredRepo => ({
  ...(JSON.parse(data) as ForgeRepo),
  ...row,
  ...(firstReading === 1 && { firstReading: true }),
  listed: row.listed === 1,
  readable: row.readable === 1,
  defaultCi: row.defaultCi === null ? null : JSON.parse(row.defaultCi),
  choice: { follow: follow ?? 'auto', pinned: pinned === 1, space: space ?? 'auto' },
});
const toItem = ({ data, ...row }: ItemRow): StoredItem => ({
  ...(JSON.parse(data) as Omit<StoredItem, ItemColumns | 'mine'>),
  ...row,
  mine: row.mine === 1,
});

// Named one by one: what is given may be a StoredRepo, whose other fields have their own columns.
function repoData(repo: ForgeRepo): string {
  const { forgeId, owner, name, archived, fork, createdAt, canAdmin, canMerge, branch } = repo;
  const data: ForgeRepo = {
    forgeId,
    owner,
    name,
    archived,
    fork,
    createdAt,
    canAdmin,
    canMerge,
    branch,
    branchUnavailable: repo.branchUnavailable,
  };
  return JSON.stringify(data);
}

/** Ids that the database does not have are ignored, except the repository of an item to save. */
export function forgeStore(db: Db, atomic: <T>(run: () => T) => T, changes: { count: number }) {
  const selectRepos = db.prepare(
    `SELECT id, CAST(source_id AS TEXT) AS sourceId, listed, read_at AS readAt, readable,
       first_reading AS firstReading, default_ci AS defaultCi, data, follow, pinned, space
     FROM repos LEFT JOIN repo_choices ON repo_id = id ORDER BY id`
  );
  const selectBaseUrl = db.prepare('SELECT base_url AS baseUrl FROM sources WHERE id = ?');
  const selectListed = db.prepare('SELECT id FROM repos WHERE source_id = ? AND listed = 1');
  const belongs = db.prepare('SELECT 1 FROM repos WHERE id = ? AND source_id = ?');
  const upsertListed = db.prepare(
    `INSERT INTO repos (id, source_id, listed, data) VALUES (?, ?, 1, ?)
     ON CONFLICT DO UPDATE SET source_id = excluded.source_id, listed = 1, data = excluded.data`
  );
  const upsertOutside = db.prepare(
    `INSERT INTO repos (id, source_id, listed, data) VALUES (?, ?, 0, ?)
     ON CONFLICT DO UPDATE SET data = excluded.data WHERE listed = 0`
  );
  const removeRepo = db.prepare('DELETE FROM repos WHERE id = ?');
  const setReadable = db.prepare('UPDATE repos SET readable = ? WHERE id = ?');
  const missing = db.prepare(
    "UPDATE repos SET readable = 0, data = json_set(data, '$.missing', json('true')) WHERE id = ?"
  );
  const setRead = db.prepare('UPDATE repos SET readable = 1, read_at = ? WHERE id = ?');
  const forgetRead = db.prepare('UPDATE repos SET read_at = NULL WHERE id = ?');
  const beginFirstReading = db.prepare('UPDATE repos SET first_reading = 1 WHERE id = ?');
  // Of this source only: another one may have taken a repository, and not have read it yet.
  const endFirstReading = db.prepare(
    `UPDATE repos SET first_reading = 0
     WHERE first_reading = 1 AND source_id = ? AND id IN (SELECT value FROM json_each(?))`
  );
  const removeIfEmpty = db.prepare(
    `DELETE FROM repos WHERE id = ? AND listed = 0
     AND NOT EXISTS (SELECT 1 FROM items WHERE repo_id = repos.id)`
  );
  const setBranchCi = db.prepare(
    "UPDATE repos SET default_ci = json_set(?, '$.branch', data -> '$.branch') WHERE id = ?"
  );
  const selectChoice = db.prepare(
    'SELECT follow, pinned, space FROM repo_choices WHERE repo_id = ?'
  );
  const upsertChoice = db.prepare(
    `INSERT INTO repo_choices (repo_id, follow, pinned, space) VALUES (?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET follow = excluded.follow, pinned = excluded.pinned,
       space = excluded.space`
  );

  const selectChoices = db.prepare(
    'SELECT repo_id AS id, follow, pinned, space FROM repo_choices ORDER BY repo_id'
  );
  const removeChoices = db.prepare('DELETE FROM repo_choices');
  const selectHidden = db.prepare("SELECT repo_id AS id FROM repo_choices WHERE follow = 'hidden'");
  // Their items go with them, and the marks of those.
  const removeReposOf = db.prepare('DELETE FROM repos WHERE source_id = ?');

  const selectItems = db.prepare(
    `SELECT id, repo_id AS repoId, ref, state, updated_at AS updatedAt, closed_at AS closedAt,
       mine, data FROM items ORDER BY id`
  );
  const selectItemIds = db.prepare('SELECT id FROM items WHERE repo_id = ?');
  const upsertItem = db.prepare(
    `INSERT INTO items (id, repo_id, ref, state, updated_at, closed_at, mine, data)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET ref = excluded.ref, state = excluded.state,
       updated_at = excluded.updated_at, closed_at = excluded.closed_at, data = excluded.data`
  );
  const setMine = db.prepare('UPDATE items SET mine = ? WHERE id = ?');
  // As JSON: a number given as it is would be written as a decimal one.
  const setCheck = db.prepare(
    `UPDATE items SET data = json_set(data, '$.pr.head', json(?), '$.pr.ci', json(?),
       '$.pr.conflictSince', json(?)) WHERE id = ?`
  );
  const removeItem = db.prepare('DELETE FROM items WHERE id = ?');
  // The date of the last change, if the forge did not say when it was closed.
  const removeClosed = db.prepare(
    `DELETE FROM items WHERE state <> 'open' AND coalesce(closed_at, updated_at) < ?
       AND (?2 IS NULL OR repo_id IN (SELECT value FROM json_each(?2)))`
  );

  const changed = () => void changes.count++;
  function write(run: () => void): void {
    atomic(run);
    changed();
  }

  /** An item known already keeps its `mine`. */
  function upsert(item: Omit<StoredItem, 'mine'>, mine: boolean): void {
    const { id, repoId, ref, state, updatedAt, closedAt, ...rest } = item;
    const data = JSON.stringify({ ...rest, mine: undefined }); // it has its own column
    upsertItem.run(id, repoId, ref, state, updatedAt, closedAt, Number(mine), data);
  }

  /**
   * Nothing is asked about what is hidden: shown again, it is read in full without waiting for its
   * turn of the day, as one that never was.
   */
  function choosing(change: () => void): void {
    write(() => {
      const hidden = selectHidden.all() as { id: string }[];
      change();
      for (const { id } of hidden) {
        if (selectChoice.get(id)?.follow !== 'hidden') forgetRead.run(id);
      }
    });
  }

  function repoIdsIn(sourceId: string): (repo: ForgeRepo) => string {
    const source = selectBaseUrl.get(sourceId) as { baseUrl: string } | undefined;
    if (!source) throw new Error(`no source ${sourceId}`);
    return ({ forgeId }) => repoIdOf(source.baseUrl, forgeId);
  }

  return {
    /** Grows with every change of what this store gives. Starts again with the process. */
    version: (): number => changes.count,

    repos: (): StoredRepo[] => (selectRepos.all() as RepoRow[]).map(toRepo),
    isHidden: (repoId: string): boolean => selectChoice.get(repoId)?.follow === 'hidden',
    belongsTo: (repoId: string, sourceId: string): boolean => !!belongs.get(repoId, sourceId),
    /**
     * `repos` is all that the forge lists for this source: a listed repository that is no longer
     * in it is removed, with its items. Whoever calls answers for the list being complete.
     */
    saveRepos: (sourceId: string, repos: ForgeRepo[]): void =>
      write(() => {
        const idOf = repoIdsIn(sourceId);
        for (const repo of repos) upsertListed.run(idOf(repo), sourceId, repoData(repo));
        const listed = new Set(repos.map(idOf));
        for (const { id } of selectListed.all(sourceId) as { id: string }[]) {
          if (!listed.has(id)) removeRepo.run(id);
        }
      }),
    /**
     * Repositories that the forge does not list, but where something involves me. Each one leaves
     * with its last item. One already here stays with its source, and a listed one as it is.
     */
    saveOutside: (sourceId: string, repos: ForgeRepo[]): void =>
      write(() => {
        const idOf = repoIdsIn(sourceId);
        for (const repo of repos) upsertOutside.run(idOf(repo), sourceId, repoData(repo));
      }),
    setReadable: (repoId: string, readable: boolean): void =>
      write(() => setReadable.run(Number(readable), repoId)),
    setMissing: (repoId: string): void => write(() => missing.run(repoId)),
    saveBranchCi: (repoId: string, ci: BranchCi & { askedAt?: number }): void =>
      write(() => setBranchCi.run(JSON.stringify(ci), repoId)),
    beginFirstReading: (repoIds: string[]): void =>
      write(() => repoIds.forEach((id) => beginFirstReading.run(id))),
    endFirstReading: (sourceId: string, repoIds: string[]): void =>
      write(() => endFirstReading.run(sourceId, JSON.stringify(repoIds))),
    /** To be read in full again, as if it never had been. */
    forgetReading: (repoId: string): void => write(() => forgetRead.run(repoId)),
    /** `reread: false` for a demonstration, which has no forge to read it from again. */
    choose: (repoId: string, choice: Partial<RepoChoice>, { reread = true } = {}): void =>
      (reread ? choosing : write)(() => {
        const row = selectChoice.get(repoId);
        const before = { follow: 'auto', pinned: false, space: 'auto', ...row };
        const { follow, pinned, space } = { ...before, ...choice };
        upsertChoice.run(repoId, follow, Number(pinned), space);
      }),

    choices: (): StoredChoice[] =>
      (selectChoices.all() as (Omit<StoredChoice, 'pinned'> & { pinned: number })[]).map((row) => ({
        ...row,
        pinned: row.pinned === 1,
      })),
    replaceChoices: (choices: StoredChoice[]): void =>
      choosing(() => {
        removeChoices.run();
        for (const { id, follow, pinned, space } of choices) {
          upsertChoice.run(id, follow, Number(pinned), space);
        }
      }),
    /** All that was read of this source. My choices stay. */
    erase: (sourceId: string): void => write(() => removeReposOf.run(sourceId)),

    items: (): StoredItem[] => (selectItems.all() as ItemRow[]).map(toItem),
    /**
     * A complete reading of a repository: what is not in it is removed. It does not tell what
     * involves me: `mine` stays as it was, false for a new item.
     */
    replaceItems: (repoId: string, items: Omit<StoredItem, 'mine'>[], readAt: number): void =>
      write(() => {
        for (const item of items) upsert(item, false);
        const read = new Set(items.map(({ id }) => id));
        for (const { id } of selectItemIds.all(repoId) as { id: string }[]) {
          if (!read.has(id)) removeItem.run(id);
        }
        setRead.run(readAt, repoId);
        removeIfEmpty.run(repoId);
      }),
    saveItems: (items: StoredItem[]): void =>
      write(() => {
        for (const item of items) {
          upsert(item, item.mine);
          setMine.run(Number(item.mine), item.id);
        }
      }),
    setMine: (ids: string[], mine: boolean): void =>
      write(() => ids.forEach((id) => setMine.run(Number(mine), id))),
    saveChecks: (checks: StoredCheck[]): void =>
      write(() => {
        for (const { id, head, ci, conflictSince } of checks) {
          setCheck.run(JSON.stringify(head), JSON.stringify(ci), JSON.stringify(conflictSince), id);
        }
      }),
    forgetItems: (ids: string[]): void => write(() => ids.forEach((id) => removeItem.run(id))),
    /** Removes the items closed before this date. */
    purge: (closedBefore: number, repos?: string[]): void =>
      write(() => removeClosed.run(closedBefore, repos ? JSON.stringify(repos) : null)),
  };
}
