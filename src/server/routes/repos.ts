import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { Snapshot } from '../../shared/model.ts';
import { repoChoiceBody, type RepoSetting } from '../../shared/sources.ts';
import type { Stores } from '../db/stores.ts';
import type { SourceAccess } from './sources.ts';

export function reposRoutes(deps: {
  stores: Stores;
  snapshot: () => Snapshot;
  /** Null for a demonstration, which has nothing to write. */
  sources: SourceAccess | null;
}): Hono {
  const { stores, sources: access } = deps;

  function list(): RepoSetting[] {
    const shown = new Map(deps.snapshot().repos.map(({ id, follow }) => [id, follow]));
    return stores.forge.repos().map((repo) => ({
      id: repo.id,
      sourceId: repo.sourceId,
      owner: repo.owner.login,
      name: repo.name,
      archived: repo.archived,
      fork: repo.fork,
      readable: repo.readable,
      read: repo.readAt !== null,
      follow: shown.get(repo.id) ?? null,
      choice: repo.choice,
    }));
  }

  const routes = new Hono().get('/repos', (c) => c.json<RepoSetting[]>(list()));
  if (access === null) return routes;

  // An identifier contains a slash, which some proxies decode on the way.
  return routes.patch('/repos/:id{.+}', async (c) => {
    const choice = repoChoiceBody.safeParse(await c.req.json().catch(() => undefined));
    if (!choice.success) throw new HTTPException(400);
    const id = c.req.param('id');
    const find = () => list().find((repo) => repo.id === id);
    if (!find()) throw new HTTPException(404);
    stores.forge.choose(id, choice.data);
    const chosen = find()!;
    if (choice.data.follow && chosen.follow === 'full' && !chosen.read) {
      access.collector.request(chosen.sourceId);
    }
    return c.json<RepoSetting>(chosen);
  });
}
