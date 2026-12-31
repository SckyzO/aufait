import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { CycleRow } from '../../shared/sources.ts';
import type { Stores } from '../db/stores.ts';

export function cyclesRoutes(stores: Stores): Hono {
  return new Hono().get('/cycles', (c) => {
    const id = c.req.query('source');
    const source = stores.sources.all().find((one) => one.id === id);
    if (!source) throw new HTTPException(404);
    return c.json<CycleRow[]>(stores.cycles.of(source.id));
  });
}
