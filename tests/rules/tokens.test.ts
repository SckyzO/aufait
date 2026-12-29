import { expect, test } from 'vitest';
import { expiryOf, WARN_DAYS } from '../../src/rules/tokens.ts';
import { D, NOW } from './build.ts';

test('an organisation gets more notice, as it has to approve the next token', () =>
  expect(WARN_DAYS).toEqual({ user: 14, org: 30 }));

test.each<[string, number | null, string]>([
  ['in 31 days', NOW + 31 * D, 'ok'],
  ['in 30 days', NOW + 30 * D, 'soon'],
  ['in a moment', NOW + 1, 'soon'],
  ['now', NOW, 'expired'],
  ['yesterday', NOW - D, 'expired'],
  ['at a date the forge does not give', null, 'unknown'],
])('a token that expires %s is %s, with 30 days of notice', (_, expiresAt, expected) => {
  expect(expiryOf(expiresAt, 30, NOW)).toBe(expected);
});
