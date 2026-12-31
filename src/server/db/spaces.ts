import { MAX_SPACES, type SpaceOwner, type SpaceSetting } from '../../shared/spaces.ts';
import type { Db } from './database.ts';

export type StoredSpace = Omit<SpaceSetting, 'repos'>;
type OwnerRow = SpaceOwner & { spaceId: string };

/** COLLATE NOCASE only knows ASCII: « École » and « école » have to be one name. */
const fold = (name: string): string => name.normalize().toLowerCase();

export function spacesStore(db: Db, atomic: <T>(run: () => T) => T) {
  const select = db.prepare('SELECT CAST(id AS TEXT) AS id, name FROM spaces ORDER BY rank');
  const selectOwners = db.prepare(
    'SELECT host, login, CAST(space_id AS TEXT) AS spaceId FROM space_owners ORDER BY host, login'
  );
  const insert = db.prepare(
    `INSERT INTO spaces (name, rank) SELECT ?, coalesce(max(rank), 0) + 1 FROM spaces
     RETURNING CAST(id AS TEXT) AS id`
  );
  const setName = db.prepare('UPDATE spaces SET name = ? WHERE id = ?');
  const setRank = db.prepare('UPDATE spaces SET rank = ? WHERE id = ?');
  const removeSpace = db.prepare('DELETE FROM spaces WHERE id = ?');
  const forgetChoices = db.prepare("UPDATE repo_choices SET space = 'auto' WHERE space = ?");
  const upsertOwner = db.prepare(
    `INSERT INTO space_owners (host, login, space_id) VALUES (?, ?, ?)
     ON CONFLICT DO UPDATE SET login = excluded.login, space_id = excluded.space_id`
  );
  const removeOwner = db.prepare('DELETE FROM space_owners WHERE host = ? AND login = ?');

  const names = () => select.all() as { id: string; name: string }[];
  const taken = (name: string, except?: string): boolean =>
    names().some((space) => space.id !== except && fold(space.name) === fold(name));

  return {
    /** In the order I put them in. */
    all(): StoredSpace[] {
      const owners = selectOwners.all() as OwnerRow[];
      return names().map(({ id, name }) => ({
        id,
        name,
        owners: owners
          .filter(({ spaceId }) => spaceId === id)
          .map(({ host, login }) => ({ host, login })),
      }));
    },
    /** The id of the new space, or null: the name is taken, or there is no room for one more. */
    add: (name: string): string | null =>
      atomic(() => {
        if (names().length >= MAX_SPACES || taken(name)) return null;
        return (insert.get(name) as { id: string }).id;
      }),
    /** False, and nothing changes, if another space has this name. */
    rename: (id: string, name: string): boolean =>
      atomic(() => {
        if (taken(name, id)) return false;
        setName.run(name, id);
        return true;
      }),
    /** False, and nothing changes, unless `ids` has each space once and nothing else. */
    reorder: (ids: string[]): boolean =>
      atomic(() => {
        const known = names();
        const complete =
          ids.length === known.length && known.every((space) => ids.includes(space.id));
        if (complete) ids.forEach((id, rank) => setRank.run(rank + 1, id));
        return complete;
      }),
    remove: (id: string): void =>
      atomic(() => {
        forgetChoices.run(id);
        removeSpace.run(id);
      }),
    setOwner({ host, login }: SpaceOwner, spaceId: string | null): void {
      if (spaceId === null) removeOwner.run(host, login);
      else upsertOwner.run(host, login, spaceId);
    },
  };
}
