import type { CycleRow } from '../../shared/sources.ts';
import type { Db } from './database.ts';

const LINES_OF_A_SOURCE = 200;

/** The log of the collections: figures and codes only. */
export function cyclesStore(db: Db, atomic: <T>(run: () => T) => T) {
  const insert = db.prepare(
    `INSERT INTO cycles
       (source_id, started_at, ended_at, problem, repos, items, graphql, rest, searches)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const trim = db.prepare(
    `DELETE FROM cycles WHERE source_id = ?1 AND id NOT IN
       (SELECT id FROM cycles WHERE source_id = ?1 ORDER BY id DESC LIMIT ?2)`
  );
  const remove = db.prepare('DELETE FROM cycles WHERE source_id = ?');
  const select = db.prepare(
    `SELECT started_at AS startedAt, ended_at AS endedAt, problem, repos, items, graphql, rest,
       searches FROM cycles WHERE source_id = ? ORDER BY id DESC`
  );
  return {
    add(sourceId: string, line: CycleRow): void {
      const { startedAt, endedAt, problem, repos, items, graphql, rest, searches } = line;
      atomic(() => {
        insert.run(sourceId, startedAt, endedAt, problem, repos, items, graphql, rest, searches);
        trim.run(sourceId, LINES_OF_A_SOURCE);
      });
    },
    erase(sourceId: string): void {
      remove.run(sourceId);
    },
    /** The most recent first. */
    of: (sourceId: string): CycleRow[] => select.all(sourceId) as unknown as CycleRow[],
  };
}
