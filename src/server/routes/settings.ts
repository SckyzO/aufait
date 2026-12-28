import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { ZodError } from 'zod';
import type { Stores } from '../db/stores.ts';

export function settingsRoutes({ settings }: Stores): Hono {
  return new Hono()
    .get('/settings', (c) => c.json(settings.get()))
    .patch('/settings', async (c) => {
      // Anything at all: `patch` checks it.
      const patch = await c.req.json().catch(() => undefined);
      try {
        return c.json(settings.patch(patch as Parameters<typeof settings.patch>[0]));
      } catch (error) {
        throw error instanceof ZodError ? new HTTPException(400) : error;
      }
    });
}
