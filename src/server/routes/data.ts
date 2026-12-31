import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { z } from 'zod';
import type { ErrorBody } from '../../shared/api.ts';
import {
  EXPORT_VERSION,
  type ExportFile,
  exportSchema,
  exportText,
  type ImportAnswer,
} from '../../shared/export.ts';
import type { Stores } from '../db/stores.ts';
import type { SourceAccess } from './sources.ts';

/** The export and the import of the settings, and the erasing of what was collected. */
export function dataRoutes(deps: {
  stores: Stores;
  now: () => number;
  sources: SourceAccess;
}): Hono {
  const { stores, now, sources: access } = deps;

  function exported(): ExportFile {
    const settings = stores.settings.get();
    const { lateMinutes } = settings.alerts;
    const spaces = stores.spaces.all();
    const names = new Map(spaces.map(({ id, name }) => [id, name]));
    type Line = ExportFile['repos'][number];
    const repos = stores.forge.choices().map(({ space, ...choice }): Line => {
      if (space === 'auto' || space === 'none') return { ...choice, space };
      // A space that is gone counts for nothing, see `spaceOf`.
      const name = names.get(space);
      return { ...choice, space: name === undefined ? 'auto' : { name } };
    });
    return {
      app: 'aufait',
      version: EXPORT_VERSION,
      // Named one by one: the heartbeat address is worth a secret.
      settings: { ...settings, alerts: { lateMinutes } },
      spaces: spaces.map(({ name, owners }) => ({ name, owners })),
      repos: repos.filter(
        ({ follow, pinned, space }) => follow !== 'auto' || pinned || space !== 'auto'
      ),
    };
  }

  /** All or nothing. Returns what the file holds that changes nothing for now. */
  function replace(file: z.output<typeof exportSchema>): ImportAnswer {
    const known = new Set(stores.forge.repos().map(({ id }) => id));
    const ignored = stores.atomic(() => {
      const ignored = stores.settings.replace(file.settings);
      const ids = stores.spaces.replace(file.spaces);
      stores.forge.replaceChoices(
        file.repos.map(({ space, ...choice }) => ({
          ...choice,
          space: typeof space === 'string' ? space : ids.get(space.name)!,
        }))
      );
      return ignored;
    });
    return { ignored, waiting: file.repos.filter(({ id }) => !known.has(id)).length };
  }

  return new Hono()
    .get('/data/export', (c) => {
      const day = new Date(now()).toISOString().slice(0, 10);
      return c.body(exportText(exported()), 200, {
        'Content-Type': 'application/json; charset=UTF-8',
        'Content-Disposition': `attachment; filename="aufait-${day}.json"`,
      });
    })
    .post('/data/import', async (c) => {
      let body: unknown;
      try {
        const bytes = await c.req.arrayBuffer();
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        throw new HTTPException(400);
      }
      // Before the form: that of another version is not ours to judge.
      const { app, version } = (body ?? {}) as { app?: unknown; version?: unknown };
      if (app === 'aufait' && version !== undefined && version !== EXPORT_VERSION) {
        return c.json<ErrorBody>({ error: 'other_version' }, 400);
      }
      const file = exportSchema.safeParse(body);
      if (!file.success) throw new HTTPException(400);
      // A database read can fail too. Do it before committing the replacement.
      const sources = stores.sources.all();
      const answer = replace(file.data);
      // A repository may be followed in full for the first time.
      for (const { id } of sources) access.collector.request(id);
      return c.json<ImportAnswer>(answer);
    })
    .delete('/data', async (c) => {
      // One source after the other: it is only held for the time of this call, and would read into
      // what is being erased if another one were waited for in between.
      for (const { id } of stores.sources.all()) {
        await access.collector.stop(id);
        if (!stores.sources.all().some((source) => source.id === id)) continue;
        stores.atomic(() => {
          stores.forge.erase(id);
          stores.cycles.erase(id);
          // Never read: kept, these dates would have the next collection ask for what is new only.
          stores.sources.saveRun(id, { lastTryAt: null, lastSuccessAt: null, readUntil: null });
        });
        access.collector.request(id);
      }
      return c.body(null, 204);
    });
}
