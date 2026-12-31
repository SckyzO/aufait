import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { DAY } from '../../rules/reasons.ts';
import { endSnoozes, lastEventAt } from '../../rules/snooze.ts';
import type { Item, Mark, Repo, Snapshot } from '../../shared/model.ts';
import { DEFAULT_SETTINGS } from '../../shared/settings.ts';
import type { Stores } from '../db/stores.ts';
import { currentMarks } from '../marks.ts';
import { recordVisit } from './view.ts';

const MAX_ITEMS = 500;
const MAX_SNOOZE = 366 * DAY; // a year from today, even over a 29 February

// A host name has 253 characters at most; the rest is a port and two numbers.
const itemId = z.string().max(300);
const date = z.int().nonnegative();

const ids = z.array(itemId).min(1).max(MAX_ITEMS);
// The page may be old: each row says what it showed, and the page when it was drawn.
const shown = {
  items: z
    .array(z.object({ id: itemId, eventAt: date }))
    .min(1)
    .max(MAX_ITEMS),
  shownAt: date,
};
const changeSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('snooze'), ...shown, until: date.nullable() }),
  z.object({ action: z.literal('seen'), ...shown }),
  z.object({ action: z.literal('wake'), ids }),
  // Whatever has happened since the page was drawn, the ticket is the one I no longer want.
  z.object({ action: z.literal('hide'), ids }),
  z.object({ action: z.literal('show'), ids }),
]);
const undoSchema = z.object({
  marks: z
    .array(
      z.object({
        itemId,
        // Its deadline may have passed since the change that is being undone.
        snooze: z.object({ at: date, until: date.nullable() }).nullable(),
        seenAt: date.nullable(),
        hiddenAt: date.nullable(),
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
      const found = findItems(
        snapshot,
        'ids' in change ? change.ids : change.items.map(({ id }) => id)
      );
      const previous = stores.atomic(() => {
        recordVisit(stores, now);
        const marks = currentMarks(stores, snapshot, now);
        const known = found.map(({ item }) => item.id);
        if (change.action === 'hide') return stores.marks.hide(known, now);
        if (change.action === 'show') return stores.marks.show(known);
        if (change.action === 'seen') {
          const shownAt = Math.min(change.shownAt, now);
          const before = new Map(marks.map(({ itemId, seenAt }) => [itemId, seenAt]));
          // An older page must not bring back what a newer one has seen.
          return known.flatMap((id) =>
            stores.marks.seen([id], Math.max(shownAt, before.get(id) ?? 0))
          );
        }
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
        const options = { ...DEFAULT_SETTINGS.rules, now };
        const drawn = new Map(change.items.map(({ id, eventAt }) => [id, eventAt]));
        const events = new Map(
          found
            .filter(({ item }) => item.state === 'open')
            .map(({ item, repo }) => [
              item.id,
              // Not beyond what I know: a later date would silence what has not happened yet.
              Math.min(drawn.get(item.id)!, lastEventAt(item, repo, options)),
            ])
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
        stores.marks.restore(endSnoozes(restored, snapshot, { ...DEFAULT_SETTINGS.rules, now }));
      });
      return c.body(null, 204);
    });
}
