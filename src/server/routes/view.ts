import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { isSnoozed } from '../../rules/lists.ts';
import { LATE_MINUTES, reasonsFor, RULE_DEFAULTS } from '../../rules/reasons.ts';
import { buildView, type View } from '../../rules/view.ts';
import { nextVisit } from '../../rules/visit.ts';
import { IDLE, type Inbox, type Overview, type Subset, type SubsetKey } from '../../shared/api.ts';
import type { Mark, Snapshot, Visit } from '../../shared/model.ts';
import { type Settings, settingsSchema } from '../../shared/settings.ts';
import type { Stores } from '../db/stores.ts';
import type { Env } from '../env.ts';
import type { Logger } from '../log.ts';

type Weeks = Settings['general']['weeks'];
const WEEKS = [...settingsSchema.shape.general.shape.weeks.values];

// A record, so that a key added to the API without its place here does not compile.
type FixedKey = Exclude<SubsetKey, `${string}:${string}`>;
const FIXED_KEYS: Record<FixedKey, true> = {
  todo: true,
  waiting: true,
  nudge: true,
  new: true,
  snoozed: true,
  ci_failed: true,
  bots: true,
  tickets: true,
  asleep: true,
};

function isSubsetKey(key: string): key is SubsetKey {
  return (
    Object.hasOwn(FIXED_KEYS, key) ||
    IDLE.some((bucket) => key === `idle:${bucket}`) ||
    /^(repo:.+|(opened|closed):(0|[1-9]\d*))$/.test(key)
  );
}

/** To call for each request I cause myself, once it is known to be valid. */
export function recordVisit({ atomic, visit }: Stores, now: number): Visit {
  return atomic(() => {
    const next = nextVisit(visit.get(), now);
    visit.set(next);
    return next;
  });
}

/** A wake-up is final, even if the reason goes away. Check the whole snapshot under the lock. */
export function currentMarks(stores: Stores, snapshot: Snapshot, now: number): Mark[] {
  const marks = stores.marks.all();
  const asleep = new Map(marks.filter((m) => m.snooze).map((m) => [m.itemId, m]));
  if (!asleep.size) return marks;
  const repos = new Map(snapshot.repos.map((repo) => [repo.id, repo]));
  const options = { ...RULE_DEFAULTS, now };
  const ended: Mark[] = [];
  for (const item of snapshot.items) {
    const mark = asleep.get(item.id);
    if (!mark) continue;
    const repo = repos.get(item.repoId);
    if (repo && !isSnoozed(item, mark, reasonsFor(item, repo, options), now)) {
      mark.snooze = null;
      ended.push(mark);
    }
  }
  if (ended.length) stores.marks.restore(ended);
  return marks;
}

export function viewRoutes(deps: {
  env: Env;
  stores: Stores;
  snapshot: () => Snapshot;
  now: () => number;
  log: Logger;
}): Hono {
  const { env, stores, log } = deps;

  function readWeeks(value: string | undefined): Weeks {
    if (value === undefined) return stores.settings.get().general.weeks;
    const weeks = WEEKS.find((known) => String(known) === value);
    if (weeks === undefined) throw new HTTPException(400);
    return weeks;
  }

  /** Whether I am the one reading, and not a page that asks by itself. */
  function isVisit(c: Context): boolean {
    // The interface refreshes itself: a tab left open is not someone reading.
    if (c.req.method === 'HEAD' || c.req.header('X-Background') === '1') return false;
    // Nor is another site that loads this address. Old browsers do not say.
    const site = c.req.header('Sec-Fetch-Site');
    return site === undefined || site === 'same-origin';
  }

  function readState(snapshot: Snapshot, now: number, visiting: boolean) {
    try {
      return stores.atomic(() => ({
        visit: visiting ? recordVisit(stores, now) : stores.visit.get(),
        marks: currentMarks(stores, snapshot, now),
      }));
    } catch (error) {
      // A full disk or a busy file must not hide what is already known. The view
      // itself leaves out the snoozes that are over.
      log.warn('visit_not_saved', { error });
      return { visit: stores.visit.get(), marks: stores.marks.all() };
    }
  }

  function read(c: Context): View {
    const snapshot = deps.snapshot();
    const now = deps.now();
    const spaceId = c.req.query('space') ?? null;
    if (spaceId !== null && !snapshot.spaces.some(({ id }) => id === spaceId)) {
      throw new HTTPException(400);
    }
    const weeks = readWeeks(c.req.query('weeks'));
    const { visit, marks } = readState(snapshot, now, isVisit(c));
    return buildView({
      snapshot,
      marks,
      visitRef: visit.reference,
      options: { ...RULE_DEFAULTS, now },
      spaceId,
      weeks,
      lateMinutes: LATE_MINUTES,
      demo: env.demo !== 'off',
    });
  }

  return (
    new Hono()
      .get('/overview', (c) => c.json<Overview>(read(c).overview()))
      .get('/inbox', (c) => c.json<Inbox>(read(c).inbox()))
      // The name of a repository contains a slash, which some proxies decode on the way.
      .get('/subset/:key{.+}', (c) => {
        const key = c.req.param('key');
        if (!isSubsetKey(key)) throw new HTTPException(404);
        return c.json<Subset>(read(c).select(key));
      })
  );
}
