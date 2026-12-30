import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { z } from 'zod';
import { WARN_DAYS } from '../../rules/tokens.ts';
import type { ErrorBody } from '../../shared/api.ts';
import type { Snapshot } from '../../shared/model.ts';
import {
  type ForgeKind,
  type NewTokenUrl,
  newTokenUrlQuery,
  type OwnerMode,
  type Quota,
  sourceAddBody,
  sourcePatchBody,
  type SourceTest,
  sourceTestBody,
  sourceTokenBody,
  type SourceView,
} from '../../shared/sources.ts';
import { missingRepos } from '../collect/snapshot.ts';
import { repoIdOf } from '../db/forge-data.ts';
import {
  hostOf,
  OwnerTakenError,
  type Source,
  type SourceOwner,
  tokenContext,
} from '../db/sources.ts';
import type { Stores } from '../db/stores.ts';
import {
  type Connector,
  ForgeError,
  type ForgeRepo,
  type Http,
  type Identity,
  type Owner,
} from '../forges/connector.ts';
import type { Logger } from '../log.ts';
import type { Vault } from '../secrets.ts';

/** What reaches the forges. */
export type SourceAccess = {
  vault: Vault;
  connectors: Record<string, Connector>;
  /** `login`: whose allowance the calls are counted on, null as long as nobody knows. */
  http: (baseUrl: string, login: string | null) => Http;
  collector: {
    request(id: string): void;
    stop(id: string): Promise<void>;
    quota(id: string): Quota | null;
  };
};
type Access = { kind: string; baseUrl: string; token: string };

const sameLogin = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

// Whatever is wrong with a body is dropped: an error could quote the token.
async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const input = schema.safeParse(await c.req.json().catch(() => undefined));
  if (!input.success) throw new HTTPException(400);
  return input.data;
}

/** My choices, with the name and the kind the forge gives. Collections correct a wrong guess. */
function toOwners(
  chosen: { login: string; mode: OwnerMode }[],
  known: Owner[],
  me: string | null
): SourceOwner[] {
  return chosen.map(({ login, mode }) => {
    const owner = known.find((one) => sameLogin(one.login, login));
    if (owner) return { login: owner.login, kind: owner.kind, mode };
    return { login, kind: me !== null && sameLogin(login, me) ? 'user' : 'org', mode };
  });
}

export function sourcesRoutes(deps: {
  stores: Stores;
  snapshot: () => Snapshot;
  now: () => number;
  log: Logger;
  connectors: Record<string, Connector>;
  /** Null for a demonstration, which has nothing to write. */
  sources: SourceAccess | null;
}): Hono {
  const { stores, now, log, connectors, sources: access } = deps;

  function connectorOf(kind: string): Connector {
    if (!Object.hasOwn(connectors, kind)) throw new HTTPException(400);
    return connectors[kind]!;
  }

  function views(): SourceView[] {
    const byId = new Map(stores.sources.all().map((source) => [source.id, source]));
    return deps.snapshot().sources.map((status) => {
      // Field by field: a stored source also holds its tokens.
      const source = byId.get(status.id)!;
      return {
        ...status,
        baseUrl: source.baseUrl,
        publicUrl: source.publicUrl,
        everyMinutes: source.everyMinutes,
        warnDays: source.warnDays,
        me: source.me,
        rights: source.rights,
        quota: access?.collector.quota(source.id) ?? null,
        owners: source.owners.map(({ login, kind, mode }) => ({ login, kind, mode })),
        newTokenUrl: newTokenUrl(source),
      };
    });
  }

  function newTokenUrl({ kind, publicUrl, name, owners }: Source): string | null {
    // The public address: this one is for a browser.
    return Object.hasOwn(connectors, kind)
      ? connectors[kind]!.newTokenUrl(publicUrl, name, owners[0] ?? null)
      : null;
  }

  const routes = new Hono()
    .get('/forges', (c) =>
      c.json<ForgeKind[]>(
        Object.values(connectors).map(({ kind, defaultUrl }) => ({ kind, defaultUrl }))
      )
    )
    .get('/forges/:kind/new-token-url', (c) => {
      const connector = connectorOf(c.req.param('kind'));
      const query = newTokenUrlQuery.safeParse(c.req.query());
      if (!query.success) throw new HTTPException(400);
      const { baseUrl, name, owner, ownerKind } = query.data;
      const target = owner && ownerKind ? { login: owner, kind: ownerKind } : null;
      return c.json<NewTokenUrl>({ url: connector.newTokenUrl(baseUrl, name, target) });
    })
    .get('/sources', (c) => c.json<SourceView[]>(views()));
  if (access === null) return routes;

  const { vault, http, collector } = access;

  const viewOf = (id: string): SourceView => views().find((view) => view.id === id)!;

  function find(id: string): Source {
    const source = stores.sources.all().find((one) => one.id === id);
    if (!source) throw new HTTPException(404);
    return source;
  }

  /** Who a token belongs to, and all it reads: nothing while it waits for an approval. */
  async function read({ kind, baseUrl, token }: Access, me: string | null) {
    const connection = connectorOf(kind).connect({ baseUrl, token }, http(baseUrl, me));
    let identity: Identity;
    try {
      identity = await connection.identify();
    } catch (error) {
      // Any token may ask whose it is: there is no such forge at this address. Said as it is, it
      // would pass for a token that waits for an approval.
      if (!(error instanceof ForgeError && error.problem === 'no_access')) throw error;
      throw new ForgeError('forge_error', null, error.message);
    }
    return { identity, repos: await connection.repos() };
  }

  /** `read`, or why the forge did not let it. */
  async function tryRead(
    asked: Access,
    me: string | null = null
  ): Promise<Awaited<ReturnType<typeof read>> | ForgeError> {
    try {
      return await read(asked, me);
    } catch (error) {
      if (!(error instanceof ForgeError)) throw error;
      log.warn('token_not_tried', { problem: error.problem, error });
      return error;
    }
  }

  function forgeFailed(c: Context, { problem, resumeAt }: ForgeError): Response {
    const body: ErrorBody = { error: 'forge_failed', problem };
    return c.json<ErrorBody>(resumeAt === null ? body : { ...body, resumeAt }, 422);
  }

  /** The answer of `write`, unless another source has one of the owners. */
  function unlessTaken(c: Context, write: () => Response): Response {
    try {
      return write();
    } catch (error) {
      if (!(error instanceof OwnerTakenError)) throw error;
      return c.json<ErrorBody>({ error: 'owner_taken' }, 409);
    }
  }

  function ownersIn(repos: ForgeRepo[], baseUrl: string) {
    const host = hostOf(baseUrl);
    const taken = new Set(
      stores.sources
        .all()
        .filter((source) => hostOf(source.baseUrl) === host)
        .flatMap(({ owners }) => owners.map(({ login }) => login.toLowerCase()))
    );
    return [...Map.groupBy(repos, ({ owner }) => owner.login.toLowerCase())].map(([key, own]) => ({
      login: own[0]!.owner.login,
      kind: own[0]!.owner.kind,
      repos: own.length,
      taken: taken.has(key),
    }));
  }

  return routes
    .post('/sources/test', async (c) => {
      const asked = await readBody(c, sourceTestBody);
      const found = await tryRead(asked);
      if (found instanceof ForgeError) return c.json<SourceTest>({ problem: found.problem });
      const { identity, repos } = found;
      if (repos.length === 0) return c.json<SourceTest>({ problem: 'no_access' });
      const { login, rights, expiresAt } = identity;
      const owners = ownersIn(repos, asked.baseUrl);
      return c.json<SourceTest>({ login, rights, expiresAt, owners });
    })
    .post('/sources', async (c) => {
      const asked = await readBody(c, sourceAddBody);
      if (asked.owners.length === 0) throw new HTTPException(400);
      const found = await tryRead(asked);
      if (found instanceof ForgeError) return forgeFailed(c, found);
      const { login: me, rights, expiresAt } = found.identity;
      const { kind, name, baseUrl, publicUrl, everyMinutes, token } = asked;
      const owners = toOwners(
        asked.owners,
        found.repos.map(({ owner }) => owner),
        me
      );
      return unlessTaken(c, () => {
        const id = stores.atomic(() => {
          const added = stores.sources.add({
            kind,
            name,
            baseUrl,
            publicUrl,
            everyMinutes,
            owners,
            warnDays: WARN_DAYS[owners.some((owner) => owner.kind === 'org') ? 'org' : 'user'],
            addedAt: now(),
            sealToken: (id) => vault.seal(token, tokenContext({ id, baseUrl })),
          });
          stores.sources.saveRun(added.id, { me, rights, expiresAt });
          return added.id;
        });
        collector.request(id);
        return c.json<SourceView>(viewOf(id), 201);
      });
    })
    .patch('/sources/:id', async (c) => {
      const { owners: chosen, ...options } = await readBody(c, sourcePatchBody);
      if (chosen?.length === 0) throw new HTTPException(400);
      const { id, owners, me, paused } = find(c.req.param('id'));
      const known = stores.forge
        .repos()
        .filter(({ sourceId }) => sourceId === id)
        .map(({ owner }) => owner);
      return unlessTaken(c, () => {
        stores.sources.update(id, {
          ...options,
          ...(chosen && { owners: toOwners(chosen, [...known, ...owners], me) }),
        });
        // There is something to read that was not.
        if (chosen || (paused && options.paused === false)) collector.request(id);
        return c.json<SourceView>(viewOf(id));
      });
    })
    .delete('/sources/:id', async (c) => {
      const { id } = find(c.req.param('id'));
      // A collection that is still running would write to a source that is gone.
      await collector.stop(id);
      stores.sources.remove(id);
      return c.body(null, 204);
    })
    .post('/sources/:id/collect', (c) => {
      collector.request(find(c.req.param('id')).id);
      return c.body(null, 204);
    })
    .put('/sources/:id/token', async (c) => {
      const { token } = await readBody(c, sourceTokenBody);
      const { kind, baseUrl, me: account } = find(c.req.param('id'));
      const found = await tryRead({ kind, baseUrl, token }, account);
      if (found instanceof ForgeError) return forgeFailed(c, found);
      // Again: it may have been removed, or read for the first time, while the forge answered.
      const source = find(c.req.param('id'));
      const { id } = source;
      const { login: me, rights, expiresAt } = found.identity;
      if (source.me !== null && !sameLogin(source.me, me)) {
        return c.json<ErrorBody>({ error: 'other_account' }, 409);
      }
      const listed = new Set(found.repos.map(({ forgeId }) => repoIdOf(baseUrl, forgeId)));
      const nextMissing = missingRepos(stores, deps.snapshot(), id, listed);
      const sealed = vault.seal(token, tokenContext(source));
      stores.atomic(() => {
        if (nextMissing > 0) {
          stores.sources.setNextToken(id, sealed);
          stores.sources.saveRun(id, { nextMissing });
        } else {
          stores.sources.setToken(id, sealed);
          stores.sources.saveRun(id, { me, rights, expiresAt, problem: null, resumeAt: null });
        }
      });
      if (nextMissing === 0) collector.request(id);
      return c.json<SourceView>(viewOf(id));
    })
    .delete('/sources/:id/token/next', (c) => {
      const { id } = find(c.req.param('id'));
      stores.sources.setNextToken(id, null);
      return c.json<SourceView>(viewOf(id));
    })
    .post('/sources/:id/token/next/use', (c) => {
      const { id, nextToken } = find(c.req.param('id'));
      if (nextToken === null) throw new HTTPException(404);
      stores.atomic(() => {
        stores.sources.promoteNextToken(id);
        // All of it was said of the old one: the next collection tells what this one is worth.
        stores.sources.saveRun(id, {
          rights: null,
          expiresAt: null,
          problem: null,
          resumeAt: null,
        });
      });
      collector.request(id);
      return c.json<SourceView>(viewOf(id));
    });
}
