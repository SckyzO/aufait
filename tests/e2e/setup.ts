import { expect, request } from '@playwright/test';

/** The session of the real instance, the only one with a password. */
export const SIGNED_IN = '/results/signed-in.json';

export default async function setup(): Promise<void> {
  const context = await request.newContext({ baseURL: 'http://real:8080' });
  const answer = await context.post('/api/setup', {
    data: {
      code: process.env['SETUP_CODE'],
      password: 'only for the end-to-end tests',
      language: 'auto',
    },
  });
  expect(answer.status()).toBe(204);
  await context.storageState({ path: SIGNED_IN });
  await context.dispose();
}
