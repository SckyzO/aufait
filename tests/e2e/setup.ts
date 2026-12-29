import { expect, request } from '@playwright/test';

/** The session of the real instance, the only one that has a password from the start. */
export const SIGNED_IN = '/results/signed-in.json';
export const PASSWORD = 'only for the end-to-end tests';

// Run by ./devctl e2e, which then replaces the container: the tests find what this left in /data.
if (import.meta.main) {
  const context = await request.newContext({ baseURL: 'http://real:8080' });
  const setup = await context.post('/api/setup', {
    data: { code: process.env['SETUP_CODE'], password: PASSWORD, language: 'auto' },
  });
  expect(setup.status()).toBe(204);
  const saved = await context.patch('/api/settings', { data: { general: { weeks: 26 } } });
  expect(saved.status()).toBe(200);
  await context.storageState({ path: SIGNED_IN });
  await context.dispose();
}
