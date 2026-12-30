/**
 * The GitHub of the end-to-end tests, run by ./devctl e2e next to the instances. It only holds what
 * the Sources page needs to be tried; the dates follow the real clock, unlike those of the unit tests.
 */
import { DAY, iso, item, repo, token, user, world } from '../fake-forge/world.ts';
import { startFakeForge } from '../fake-forge/server.ts';

export const FORGE = 'http://github:8080';
/*
 * The same forge under other names, for the tests that wait for a collection: an instance counts
 * what it asks by host, and the sources added before them would have spent the searches of a minute.
 */
export const FORGE_ADDED = 'http://github-added:8080';
export const FORGE_PENDING = 'http://github-pending:8080';
export const FORGE_FIGURES = 'http://github-figures:8080';
export const FORGE_WAITING = 'http://github-waiting:8080';
export const TOKEN = 'token-of-ann';
/** Waits for the approval of the organisation. */
export const PENDING = 'pending-token-of-ann';
export const REFUSED = 'refused-token-of-nobody';

if (import.meta.main) {
  const now = Date.now();
  const expiresAt = `${iso(now + 80 * DAY)
    .slice(0, 19)
    .replace('T', ' ')} UTC`;
  const updatedAt = now - 2 * DAY;
  // Every instance asks as the same account: an hour goes by between two calls, so that the
  // allowances of the forge never run out.
  let hour = now;
  const small = world({
    now: () => (hour += 3_600_000),
    tokens: {
      [TOKEN]: token({ expiresAt }),
      [PENDING]: token({ expiresAt, state: 'pending' }),
    },
    repos: [repo(1), repo(2), repo(3, { owner: 'ann', ownerType: 'User' })],
    items: [
      item(1, 1, 'issue', {
        title: 'Widget of the test to look at',
        assignees: ['ann'],
        createdAt: updatedAt,
      }),
      item(2, 1, 'pr', {
        title: 'Widget of the test to review',
        reviewers: [user('ann')],
        createdAt: updatedAt,
      }),
    ],
  });
  await startFakeForge(small, { host: '0.0.0.0', port: 8080 });
}
