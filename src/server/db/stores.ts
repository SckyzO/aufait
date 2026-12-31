import { z } from 'zod';
import type { Mark, Visit } from '../../shared/model.ts';
import { DEFAULT_SETTINGS, type Settings, settingsSchema } from '../../shared/settings.ts';
import { cyclesStore } from './cycles.ts';
import { type Db, transaction } from './database.ts';
import { forgeStore } from './forge-data.ts';
import { sourcesStore } from './sources.ts';
import { spacesStore } from './spaces.ts';

type DeepPartial<T> = T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;

export type Stores = ReturnType<typeof createStores>;

export function createStores(db: Db) {
  const forgeChanges = { count: 0 };
  // A visit and its marks share one transaction. Let errors reach the outer caller.
  function atomic<T>(run: () => T): T {
    if (db.isTransaction) return run();
    const before = forgeChanges.count;
    try {
      return transaction(db, run);
    } catch (error) {
      // Waking a snooze can cache a snapshot of a write that just rolled back.
      if (forgeChanges.count !== before) forgeChanges.count++;
      throw error;
    }
  }
  const sessions = sessionsStore(db);
  return {
    atomic,
    settings: settingsStore(db, atomic),
    marks: marksStore(db, atomic),
    visit: visitStore(db),
    auth: authStore(db, atomic, sessions),
    sessions,
    sources: sourcesStore(db, atomic, () => forgeChanges.count++),
    forge: forgeStore(db, atomic, forgeChanges),
    cycles: cyclesStore(db, atomic),
    spaces: spacesStore(db, atomic),
  };
}

// Strict, unlike the schema itself: a misspelt setting must not look saved.
const { general, appearance, overview, rules, repos, alerts } = settingsSchema.shape;
const patchSchema = z.strictObject({
  general: z.strictObject(general.shape).exactPartial().exactOptional(),
  appearance: z.strictObject(appearance.shape).exactPartial().exactOptional(),
  overview: z.strictObject(overview.shape).exactPartial().exactOptional(),
  rules: z.strictObject(rules.shape).exactPartial().exactOptional(),
  repos: z.strictObject(repos.shape).exactPartial().exactOptional(),
  alerts: z.strictObject(alerts.shape).exactPartial().exactOptional(),
});

// Worth a secret: it is in no export, and no import writes over it.
const HEARTBEAT = 'alerts.heartbeatUrl';

/** `settings` with this one changed, or null: there is no such setting, or not with this value. */
function withSetting(
  settings: Settings,
  section: string,
  name: string,
  value: unknown
): Settings | null {
  if (!Object.hasOwn(settingsSchema.shape, section)) return null;
  const key = section as keyof Settings;
  if (!Object.hasOwn(settingsSchema.shape[key].shape, name)) return null;
  const next = settingsSchema.safeParse({
    ...settings,
    [key]: { ...settings[key], [name]: value },
  });
  return next.success ? next.data : null;
}

function settingsStore(db: Db, atomic: <T>(run: () => T) => T) {
  const removeAll = db.prepare('DELETE FROM settings WHERE key <> ?');
  const select = db.prepare('SELECT key, value FROM settings');
  const upsert = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value'
  );

  function get(): Settings {
    let settings = settingsSchema.parse(DEFAULT_SETTINGS);
    // One at a time: a value this version no longer accepts only loses itself.
    for (const { key, value } of select.all() as { key: string; value: string }[]) {
      const [section = '', name = ''] = key.split('.');
      settings = withSetting(settings, section, name, JSON.parse(value)) ?? settings;
    }
    return settings;
  }

  return {
    get,
    /**
     * The settings become those of `given`, and the defaults where it says nothing. Returns how many
     * of `given` were not taken: unknown, out of bounds, or the heartbeat address.
     */
    replace(given: Record<string, Record<string, unknown>>): number {
      let settings = settingsSchema.parse(DEFAULT_SETTINGS);
      const taken: [string, unknown][] = [];
      let ignored = 0;
      for (const [section, values] of Object.entries(given)) {
        for (const [name, value] of Object.entries(values)) {
          const key = `${section}.${name}`;
          const next = key === HEARTBEAT ? null : withSetting(settings, section, name, value);
          if (next === null) ignored++;
          else {
            settings = next;
            // As the schema gives it back: trimmed, for one.
            taken.push([key, (next[section as keyof Settings] as Record<string, unknown>)[name]]);
          }
        }
      }
      atomic(() => {
        removeAll.run(HEARTBEAT);
        for (const [key, value] of taken) upsert.run(key, JSON.stringify(value));
      });
      return ignored;
    },
    /** Throws a ZodError, and writes nothing, if any part of the patch is unknown. */
    patch(patch: DeepPartial<Settings>): Settings {
      const sections = Object.entries(patchSchema.parse(patch));
      return transaction(db, () => {
        for (const [section, values] of sections) {
          for (const [name, value] of Object.entries(values)) {
            upsert.run(`${section}.${name}`, JSON.stringify(value));
          }
        }
        return get();
      });
    },
  };
}

type MarkRow = {
  item_id: string;
  snoozed_at: number | null;
  snoozed_until: number | null;
  seen_at: number | null;
  hidden_at: number | null;
};

function toMark(row: MarkRow): Mark {
  return {
    itemId: row.item_id,
    snooze: row.snoozed_at === null ? null : { at: row.snoozed_at, until: row.snoozed_until },
    seenAt: row.seen_at,
    hiddenAt: row.hidden_at,
  };
}

function marksStore(db: Db, atomic: <T>(run: () => T) => T) {
  const selectAll = db.prepare('SELECT * FROM marks ORDER BY item_id');
  const select = db.prepare('SELECT * FROM marks WHERE item_id = ?');
  const upsert = db.prepare(
    `INSERT INTO marks (item_id, snoozed_at, snoozed_until, seen_at, hidden_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET snoozed_at = excluded.snoozed_at,
       snoozed_until = excluded.snoozed_until, seen_at = excluded.seen_at,
       hidden_at = excluded.hidden_at`
  );
  const remove = db.prepare('DELETE FROM marks WHERE item_id = ?');

  function write({ itemId, snooze, seenAt, hiddenAt }: Mark): void {
    if (snooze || seenAt !== null || hiddenAt !== null) {
      upsert.run(itemId, snooze?.at ?? null, snooze?.until ?? null, seenAt, hiddenAt);
    } else {
      remove.run(itemId);
    }
  }

  /** Returns the marks as they were, for `restore`. */
  function change<T>(dates: Map<string, T>, next: (mark: Mark, date: T) => Mark): Mark[] {
    return atomic(() =>
      [...dates].map(([itemId, date]) => {
        const row = select.get(itemId) as MarkRow | undefined;
        const previous = row ? toMark(row) : { itemId, snooze: null, seenAt: null, hiddenAt: null };
        write(next(previous, date));
        return previous;
      })
    );
  }

  return {
    all: (): Mark[] => (selectAll.all() as MarkRow[]).map(toMark),
    /** `events` gives the last known event of each item, see `lastEventAt`. */
    snooze: (events: Map<string, number>, until: number | null): Mark[] =>
      change(events, (mark, at) => ({ ...mark, snooze: { at, until } })),
    // A map, because a second pass on the same id would return the change as the past.
    seen: (ids: string[], now: number): Mark[] =>
      change(new Map(ids.map((id) => [id, now])), (mark, seenAt) => ({ ...mark, seenAt })),
    /** Ends snoozes as their date would: without a list of its own, an item is then a return. */
    wake: (ids: string[], now: number): Mark[] =>
      change(new Map(ids.map((id) => [id, now])), ({ snooze, ...mark }, until) => ({
        ...mark,
        snooze: snooze && { ...snooze, until },
      })),
    hide: (ids: string[], now: number): Mark[] =>
      change(new Map(ids.map((id) => [id, now])), (mark, hiddenAt) => ({ ...mark, hiddenAt })),
    show: (ids: string[]): Mark[] =>
      change(new Map(ids.map((id) => [id, null])), (mark, hiddenAt) => ({ ...mark, hiddenAt })),
    restore(marks: Mark[]): void {
      atomic(() => marks.forEach(write));
    },
  };
}

function visitStore(db: Db) {
  const select = db.prepare('SELECT reference, last_request_at AS lastRequestAt FROM visit');
  const upsert = db.prepare(
    `INSERT INTO visit (id, reference, last_request_at) VALUES (1, ?, ?)
     ON CONFLICT DO UPDATE SET reference = excluded.reference,
       last_request_at = excluded.last_request_at`
  );
  return {
    get: (): Visit => {
      const row = select.get() as Visit | undefined;
      return { reference: row?.reference ?? null, lastRequestAt: row?.lastRequestAt ?? null };
    },
    set({ reference, lastRequestAt }: Visit): void {
      upsert.run(reference, lastRequestAt);
    },
  };
}

function authStore(
  db: Db,
  atomic: <T>(run: () => T) => T,
  sessions: ReturnType<typeof sessionsStore>
) {
  const select = db.prepare('SELECT password_hash AS hash FROM auth');
  const upsert = db.prepare(
    `INSERT INTO auth (id, password_hash) VALUES (1, ?)
     ON CONFLICT DO UPDATE SET password_hash = excluded.password_hash`
  );
  return {
    hash: (): string | null => (select.get() as { hash: string } | undefined)?.hash ?? null,
    /** Ends every session: whoever knew the old password may have opened one. */
    setHash(hash: string): void {
      atomic(() => {
        sessions.clear();
        upsert.run(hash);
      });
    },
  };
}

function sessionsStore(db: Db) {
  const insert = db.prepare('INSERT INTO sessions (id_hash, expires_at) VALUES (?, ?)');
  const select = db.prepare('SELECT 1 FROM sessions WHERE id_hash = ? AND expires_at > ?');
  const removeExpired = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');
  const remove = db.prepare('DELETE FROM sessions WHERE id_hash = ?');
  const removeAll = db.prepare('DELETE FROM sessions');
  const countOthers = db.prepare(
    'SELECT count(*) AS count FROM sessions WHERE id_hash <> ? AND expires_at > ?'
  );
  const removeOthers = db.prepare('DELETE FROM sessions WHERE id_hash <> ?');
  return {
    add(idHash: string, expiresAt: number, now: number): void {
      // Here and not in `valid`: a full disk or a busy file must not sign anyone out.
      removeExpired.run(now);
      insert.run(idHash, expiresAt);
    },
    valid: (idHash: string, now: number): boolean => select.get(idHash, now) !== undefined,
    remove(idHash: string): void {
      remove.run(idHash);
    },
    clear(): void {
      removeAll.run();
    },
    countOthers: (idHash: string, now: number): number =>
      (countOthers.get(idHash, now) as { count: number }).count,
    removeOthers(idHash: string): void {
      removeOthers.run(idHash);
    },
  };
}
