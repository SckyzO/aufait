import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { snoozeDays, snoozeUntil, snoozeUntilDay } from '../../src/web/snooze.ts';

// The time zone of the browser: Node reads this again at each date.
const before = process.env['TZ'];
beforeAll(() => {
  process.env['TZ'] = 'Europe/Paris';
});
afterAll(() => {
  if (before === undefined) delete process.env['TZ'];
  else process.env['TZ'] = before;
});

test.each([
  ['a Monday at 10:00', 'monday', [2026, 11, 28, 10], '2027-01-04T07:00:00Z'],
  ['a Sunday at 23:00', 'monday', [2026, 11, 27, 23], '2026-12-28T07:00:00Z'],
  // Still early, but "Monday" said on a Monday is the next one.
  ['a Monday at 1:00', 'monday', [2026, 11, 28, 1], '2027-01-04T07:00:00Z'],
  ['a Wednesday', 'monday', [2026, 11, 30, 10], '2027-01-04T07:00:00Z'],
  ['a Monday at 1:00', 'tomorrow', [2026, 11, 28, 1], '2026-12-29T07:00:00Z'],
  ['the last day of the year', 'tomorrow', [2026, 11, 31, 23], '2027-01-01T07:00:00Z'],
  // The clocks change in between: 8:00 is only 11 hours away, then 13.
  ['the eve of summer time', 'tomorrow', [2027, 2, 27, 20], '2027-03-28T06:00:00Z'],
  ['the eve of summer time', 'monday', [2027, 2, 27, 20], '2027-03-29T06:00:00Z'],
  ['the eve of winter time', 'tomorrow', [2027, 9, 30, 20], '2027-10-31T07:00:00Z'],
] as const)('on %s, %s is at 8:00', (_, choice, [year, month, day, hour], expected) => {
  const until = snoozeUntil(choice, new Date(year, month, day, hour));
  expect(new Date(until).toISOString()).toBe(expected.replace('Z', '.000Z'));
});

describe('a day of my choice', () => {
  // Still the day before in UTC.
  const now = new Date('2027-03-26T23:30:00Z');

  test('from tomorrow, for a year', () =>
    expect(snoozeDays(now)).toEqual({ min: '2027-03-28', max: '2028-03-26' }));

  test('is at 8:00 too', () => {
    expect(snoozeUntilDay('2027-03-28', now)).toBe(Date.UTC(2027, 2, 28, 6));
    expect(snoozeUntilDay('2028-03-26', now)).toBe(Date.UTC(2028, 2, 26, 6));
  });

  test.each(['', '2027-03-27', '2026-12-31', '2028-03-27', '20270-01-01', '2027-4-1', 'soon'])(
    '"%s" cannot be chosen',
    (day) => expect(snoozeUntilDay(day, now)).toBeNull()
  );
});
