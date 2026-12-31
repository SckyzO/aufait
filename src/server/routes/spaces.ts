import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { z } from 'zod';
import { buildView } from '../../rules/view.ts';
import type { Repo, Snapshot } from '../../shared/model.ts';
import {
  spaceBody,
  spaceOrderBody,
  spaceOwnerBody,
  type SpaceOwner,
  type SpaceSetting,
} from '../../shared/spaces.ts';
import { hostOf } from '../db/sources.ts';
import type { Stores } from '../db/stores.ts';
import type { SourceAccess } from './sources.ts';

async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const input = schema.safeParse(await c.req.json().catch(() => undefined));
  if (!input.success) throw new HTTPException(400);
  return input.data;
}

export function spacesRoutes(deps: {
  stores: Stores;
  snapshot: () => Snapshot;
  now: () => number;
  /** Null for a demonstration, which has nothing to write. */
  sources: SourceAccess | null;
}): Hono {
  const { stores } = deps;

  /**
   * The made-up data puts its repositories in spaces, and assigns no owner: one whose repositories
   * are all in the same space stands for that.
   */
  function demoOwners(repos: Repo[]): Map<string, SpaceOwner[]> {
    const found = new Map<string, SpaceOwner[]>();
    for (const source of stores.sources.all()) {
      const host = hostOf(source.baseUrl);
      for (const { login } of source.owners) {
        const theirs = repos.filter((r) => r.sourceId === source.id && r.owner === login);
        const [first, ...others] = new Set(theirs.map(({ spaceId }) => spaceId));
        if (first && others.length === 0) {
          found.set(first, [...(found.get(first) ?? []), { host, login }]);
        }
      }
    }
    return found;
  }

  function list(): SpaceSetting[] {
    const snapshot = deps.snapshot();
    const { rules, general, alerts } = stores.settings.get();
    // A repository followed for my items leaves the map with its last visible open ticket.
    const { repos } = buildView({
      snapshot,
      marks: stores.marks.all(),
      visitRef: stores.visit.get().reference,
      options: { ...rules, now: deps.now() },
      spaceId: null,
      weeks: general.weeks,
      lateMinutes: alerts.lateMinutes,
      demo: deps.sources === null,
    }).repos();
    const owners =
      deps.sources === null
        ? demoOwners(snapshot.repos.filter(({ follow }) => follow !== 'elsewhere'))
        : new Map(stores.spaces.all().map((space) => [space.id, space.owners]));
    return snapshot.spaces.map(({ id, name }) => ({
      id,
      name,
      repos: repos.filter(({ spaceId }) => spaceId === id).length,
      owners: owners.get(id) ?? [],
    }));
  }

  const exists = (id: string): boolean => stores.spaces.all().some((space) => space.id === id);
  const find = (id: string): SpaceSetting => list().find((space) => space.id === id)!;

  return new Hono()
    .get('/spaces', (c) => c.json<SpaceSetting[]>(list()))
    .post('/spaces', async (c) => {
      const { name } = await readBody(c, spaceBody);
      const id = stores.spaces.add(name);
      if (id === null) throw new HTTPException(400);
      return c.json<SpaceSetting>(find(id), 201);
    })
    .put('/spaces/order', async (c) => {
      const { ids } = await readBody(c, spaceOrderBody);
      if (!stores.spaces.reorder(ids)) throw new HTTPException(400);
      return c.body(null, 204);
    })
    .put('/spaces/owner', async (c) => {
      const { spaceId, ...owner } = await readBody(c, spaceOwnerBody);
      if (spaceId !== null && !exists(spaceId)) throw new HTTPException(400);
      stores.spaces.setOwner(owner, spaceId);
      return c.body(null, 204);
    })
    .patch('/spaces/:id', async (c) => {
      const { name } = await readBody(c, spaceBody);
      const id = c.req.param('id');
      if (!exists(id)) throw new HTTPException(404);
      if (!stores.spaces.rename(id, name)) throw new HTTPException(400);
      return c.json<SpaceSetting>(find(id));
    })
    .delete('/spaces/:id', (c) => {
      const id = c.req.param('id');
      if (!exists(id)) throw new HTTPException(404);
      stores.spaces.remove(id);
      return c.body(null, 204);
    });
}
