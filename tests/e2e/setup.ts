import { writeFile } from 'node:fs/promises';
import { expect, request } from '@playwright/test';

/** The sessions of the instances that have a password from the start: `real` and `sources*`. */
export const SIGNED_IN = '/results/signed-in.json';
export const PASSWORD = 'only for the end-to-end tests';

async function signUp(instance: string, code: string) {
  const context = await request.newContext({ baseURL: `http://${instance}:8080` });
  const setup = await context.post('/api/setup', {
    data: { code, password: PASSWORD, language: 'auto' },
  });
  expect(setup.status()).toBe(204);
  return context;
}

// Run by ./devctl e2e, which then replaces the container: the tests find what this left in /data.
if (import.meta.main) {
  const context = await signUp('real', process.env['SETUP_CODE']!);
  const saved = await context.patch('/api/settings', { data: { general: { weeks: 26 } } });
  expect(saved.status()).toBe(200);
  const state = await context.storageState();
  await context.dispose();

  // One code for each instance that adds sources, in the order of their names.
  for (const [i, code] of process.env['SOURCES_CODES']!.trim().split('\n').entries()) {
    const other = await signUp(`sources${i}`, code);
    state.cookies.push(...(await other.storageState()).cookies);
    await other.dispose();
  }
  // Cookies are those of one host: one file holds the sessions of all.
  await writeFile(SIGNED_IN, JSON.stringify(state));
}
