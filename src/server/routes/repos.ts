import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { Snapshot } from '../../shared/model.ts';
import { repoChoiceBody, type RepoChoice, type RepoSetting } from '../../shared/sources.ts';
import type { ErrorBody } from '../../shared/api.ts';
import type { Stores } from '../db/stores.ts';
import type { SourceAccess } from './sources.ts';

/**
 * To hide a repository and to show it again: all that a demonstration takes. It reads no forge, so
 * the rest would be saved to no effect.
 */
const isForTrying = ({ follow, pinned, space }: Partial<RepoChoice>): boolean =>
  pinned === undefined && space === undefined && (follow === 'hidden' || follow === 'auto');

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

  // An identifier contains a slash, which some proxies decode on the way.
  return routes.patch('/repos/:id{.+}', async (c) => {
    const choice = repoChoiceBody.safeParse(await c.req.json().catch(() => undefined));
    if (!choice.success) throw new HTTPException(400);
    if (access === null && !isForTrying(choice.data)) {
      return c.json<ErrorBody>({ error: 'demo' }, 403);
    }
    const id = c.req.param('id');
    const find = () => list().find((repo) => repo.id === id);
    if (!find()) throw new HTTPException(404);
    const { space = 'auto' } = choice.data;
    const known = () => stores.spaces.all().some((one) => one.id === space);
    if (space !== 'auto' && space !== 'none' && !known()) throw new HTTPException(400);
    stores.forge.choose(id, choice.data, { reread: access !== null });
    const chosen = find()!;
    if (access && choice.data.follow && chosen.follow === 'full' && !chosen.read) {
      access.collector.request(chosen.sourceId);
    }
    return c.json<RepoSetting>(chosen);
  });
}
