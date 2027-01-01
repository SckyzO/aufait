import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { Forge } from '../../rules/pages.ts';
import { buildView, type View } from '../../rules/view.ts';
import { nextVisit } from '../../rules/visit.ts';
import {
  type BotsResponse,
  IDLE,
  type InboxResponse,
  type Overview,
  type ReposResponse,
  SEARCH_MAX,
  type SearchResults,
  type StockResponse,
  type Subset,
  type SubsetKey,
  type ViewContext,
} from '../../shared/api.ts';
import type { Snapshot, Visit } from '../../shared/model.ts';
import { type Settings, settingsSchema } from '../../shared/settings.ts';
import type { Stores } from '../db/stores.ts';
import type { Env } from '../env.ts';
import type { Logger } from '../log.ts';
import { currentMarks } from '../marks.ts';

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
  hidden: true,
  ci_failed: true,
  bots: true,
  tickets: true,
  asleep: true,
  bots_ready: true,
  bots_failed: true,
  bots_waiting: true,
};

function isSubsetKey(key: string): key is SubsetKey {
  return (
    /^item:.+$/.test(key) ||
    Object.hasOwn(FIXED_KEYS, key) ||
    IDLE.some((bucket) => key === `idle:${bucket}`) ||
    IDLE.some((bucket) => key.startsWith(`cell:${bucket}:`) && !key.endsWith(':')) ||
    /^(repo:.+|(open|opened|closed):(0|[1-9]\d*))$/.test(key)
  );
}

/** What a page other than the overview says of the figures it shows. */
function contextOf(view: View): ViewContext {
  const { demo, now, visitRef, sources, spaces, rules } = view.overview();
  return { demo, now, visitRef, sources, spaces, rules };
}

/** To call for each request I cause myself, once it is known to be valid. */
export function recordVisit({ atomic, visit }: Stores, now: number): Visit {
  return atomic(() => {
    const next = nextVisit(visit.get(), now);
    visit.set(next);
    return next;
  });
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

  function readTime(c: Context, name: 'now' | 'visit'): number | null {
    const value = c.req.query(name);
    if (value === undefined) return null;
    if (!/^\d{1,15}$/.test(value)) throw new HTTPException(400);
    return Number(value);
  }

  /** The sources as a pasted address is matched against them. */
  function forges(snapshot: Snapshot): Forge[] {
    const shown = new Set(snapshot.repos.map(({ id }) => id));
    const left = stores.forge.repos().filter(({ id }) => !shown.has(id));
    const leftOut = Map.groupBy(left, ({ sourceId }) => sourceId);
    return stores.sources.all().map(({ id, publicUrl, kind }) => ({
      url: publicUrl,
      kind,
      leftOut: (leftOut.get(id) ?? []).map(({ owner, name, choice }) => ({
        path: `${owner.login}/${name}`,
        hidden: choice.follow === 'hidden',
      })),
    }));
  }

  /** `shown`: the clock and the visit of the figures on screen, to repeat what they counted. */
  function read(
    c: Context,
    shown?: { now: number; visitRef: number | null },
    snapshot = deps.snapshot()
  ): View {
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
      visitRef: shown ? shown.visitRef : visit.reference,
      options: { ...stores.settings.get().rules, now: shown?.now ?? now },
      spaceId,
      weeks,
      lateMinutes: stores.settings.get().alerts.lateMinutes,
      demo: env.demo !== 'off',
    });
  }

  return (
    new Hono()
      .get('/overview', (c) => c.json<Overview>(read(c).overview()))
      .get('/inbox', (c) => {
        const view = read(c);
        return c.json<InboxResponse>({ ...view.inbox(), context: contextOf(view) });
      })
      .get('/pages/repos', (c) => {
        const view = read(c);
        return c.json<ReposResponse>({ ...view.repos(), context: contextOf(view) });
      })
      .get('/pages/stock', (c) => {
        const view = read(c);
        return c.json<StockResponse>({ ...view.stock(), context: contextOf(view) });
      })
      .get('/pages/bots', (c) => {
        const view = read(c);
        return c.json<BotsResponse>({ ...view.bots(), context: contextOf(view) });
      })
      // Neither the text nor the address goes to a log: it is what I am looking for.
      .get('/search', (c) => {
        const [text, ...others] = c.req.queries('q') ?? [];
        if (text === undefined || others.length > 0 || text.length > SEARCH_MAX) {
          throw new HTTPException(400);
        }
        const snapshot = deps.snapshot();
        const view = read(c, undefined, snapshot);
        return c.json<SearchResults>(view.search(text, forges(snapshot)));
      })
      // The name of a repository contains a slash, which some proxies decode on the way.
      .get('/subset/:key{.+}', (c) => {
        const key = c.req.param('key');
        if (!isSubsetKey(key)) throw new HTTPException(404);
        // The click itself can start another visit, or come after a deadline.
        const now = readTime(c, 'now');
        const visitRef = readTime(c, 'visit');
        const view = read(c, now === null ? undefined : { now, visitRef });
        return c.json<Subset>(view.select(key));
      })
  );
}
