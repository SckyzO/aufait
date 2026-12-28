import { expect, test } from 'vitest';
import { nextVisit } from '../../src/rules/visit.ts';
import { D, NOW } from './build.ts';

const MINUTE = 60_000;

test('the first request ever has no previous visit', () => {
  expect(nextVisit({ reference: null, lastRequestAt: null }, NOW)).toEqual({
    reference: null,
    lastRequestAt: NOW,
  });
});

test('one millisecond before 30 minutes, the visit goes on', () => {
  const visit = { reference: NOW - D, lastRequestAt: NOW - 30 * MINUTE + 1 };
  expect(nextVisit(visit, NOW)).toEqual({ reference: NOW - D, lastRequestAt: NOW });
});

test('30 minutes without a request end the visit', () => {
  const visit = { reference: NOW - D, lastRequestAt: NOW - 30 * MINUTE };
  expect(nextVisit(visit, NOW)).toEqual({ reference: NOW - 30 * MINUTE, lastRequestAt: NOW });
});

test('a long visit keeps its reference as long as requests follow each other', () => {
  let visit = { reference: NOW - D, lastRequestAt: NOW } as Parameters<typeof nextVisit>[0];
  for (let i = 1; i <= 12; i++) visit = nextVisit(visit, NOW + i * 29 * MINUTE);
  expect(visit).toEqual({ reference: NOW - D, lastRequestAt: NOW + 12 * 29 * MINUTE });
});

test('a clock set back does not end the visit', () => {
  const visit = { reference: NOW - D, lastRequestAt: NOW + D };
  expect(nextVisit(visit, NOW)).toEqual({ reference: NOW - D, lastRequestAt: NOW });
});
