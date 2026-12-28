import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { isSnoozed } from '../../rules/lists.ts';
import { DAY, reasonsFor, RULE_DEFAULTS } from '../../rules/reasons.ts';
import { lastEventAt } from '../../rules/snooze.ts';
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
        currentMarks(stores, snapshot, now);
        if (change.action === 'seen') {
          const known = found.map(({ item }) => item.id);
          return stores.marks.seen(known, now);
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
      const known = new Map(findItems(snapshot, ids).map((entry) => [entry.item.id, entry]));
      stores.atomic(() => {
        const now = deps.now();
        recordVisit(stores, now);
        currentMarks(stores, snapshot, now);
        const options = { ...RULE_DEFAULTS, now };
        const restore = marks.filter((mark) => known.has(mark.itemId));
        for (const mark of restore) {
          if (!mark.snooze) continue;
          const { item, repo } = known.get(mark.itemId)!;
          // An expired date is valid undo data, but a closure or new request cancels a live one.
          if (item.state === 'open' && mark.snooze.until !== null && mark.snooze.until <= now) {
            continue;
          }
          if (!isSnoozed(item, mark, reasonsFor(item, repo, options), now)) mark.snooze = null;
        }
        stores.marks.restore(restore);
      });
      return c.body(null, 204);
    });
}
