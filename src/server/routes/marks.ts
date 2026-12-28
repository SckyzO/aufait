import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { DAY, RULE_DEFAULTS } from '../../rules/reasons.ts';
import { endSnoozes, lastEventAt } from '../../rules/snooze.ts';
import type { Item, Mark, Repo, Snapshot } from '../../shared/model.ts';
import type { Stores } from '../db/stores.ts';
import { currentMarks, recordVisit } from './view.ts';

const MAX_ITEMS = 500;
const MAX_SNOOZE = 366 * DAY; // a year from today, even over a 29 February

// A host name has 253 characters at most; the rest is a port and two numbers.
const itemId = z.string().max(300);
const date = z.int().nonnegative();

const ids = z.array(itemId).min(1).max(MAX_ITEMS);
const changeSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('snooze'), ids, until: date.nullable() }),
  z.object({ action: z.literal('seen'), ids }),
  z.object({ action: z.literal('wake'), ids }),
]);
const undoSchema = z.object({
  marks: z
    .array(
      z.object({
        itemId,
        // Its deadline may have passed since the change that is being undone.
        snooze: z.object({ at: date, until: date.nullable() }).nullable(),
        seenAt: date.nullable(),
      })
    )
    .max(MAX_ITEMS),
});

async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const input = schema.safeParse(await c.req.json().catch(() => undefined));
  if (!input.success) throw new HTTPException(400);
  return input.data;
}

export function marksRoutes(deps: {
  stores: Stores;
  snapshot: () => Snapshot;
  now: () => number;
}): Hono {
  const { stores } = deps;

  /** The others are left out: they are gone, or never were. */
  function findItems({ items, repos }: Snapshot, ids: string[]): { item: Item; repo: Repo }[] {
    const wanted = new Set(ids);
    const byId = new Map(repos.map((repo) => [repo.id, repo]));
    return items.flatMap((item) => {
      const repo = wanted.has(item.id) && byId.get(item.repoId);
      return repo ? [{ item, repo }] : [];
    });
  }

  return new Hono()
    .post('/marks', async (c) => {
      const change = await readBody(c, changeSchema);
      const now = deps.now();
      if (change.action === 'snooze' && change.until !== null) {
        if (change.until <= now || change.until > now + MAX_SNOOZE) throw new HTTPException(400);
      }
      const snapshot = deps.snapshot();
      const found = findItems(snapshot, change.ids);
      const previous = stores.atomic(() => {
        recordVisit(stores, now);
        const marks = currentMarks(stores, snapshot, now);
        const known = found.map(({ item }) => item.id);
        if (change.action === 'seen') return stores.marks.seen(known, now);
        if (change.action === 'wake') {
          const asleep = new Set(
            marks
              .filter(({ snooze }) => snooze && (snooze.until === null || snooze.until > now))
              .map(({ itemId }) => itemId)
          );
          return stores.marks.wake(
            known.filter((id) => asleep.has(id)),
            now
          );
        }
        const options = { ...RULE_DEFAULTS, now };
        const events = new Map(
          found
            .filter(({ item }) => item.state === 'open')
            .map(({ item, repo }) => [item.id, lastEventAt(item, repo, options)])
        );
        return stores.marks.snooze(events, change.until);
      });
      return c.json<{ previous: Mark[] }>({ previous });
    })
    .put('/marks', async (c) => {
      const { marks } = await readBody(c, undoSchema);
      const snapshot = deps.snapshot();
      const ids = marks.map((mark) => mark.itemId);
      const known = new Set(findItems(snapshot, ids).map(({ item }) => item.id));
      stores.atomic(() => {
        const now = deps.now();
        recordVisit(stores, now);
        currentMarks(stores, snapshot, now);
        const restored = marks.filter((mark) => known.has(mark.itemId));
        // A closure or a new request may have come since the change that is being undone.
        stores.marks.restore(endSnoozes(restored, snapshot, { ...RULE_DEFAULTS, now }));
      });
      return c.body(null, 204);
    });
}
