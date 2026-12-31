import { describe, expect, test } from 'vitest';
import { DEFAULT_SETTINGS, OVERVIEW_BLOCKS, settingsSchema } from '../../src/shared/settings.ts';

const accepts = (alerts: object) =>
  settingsSchema.shape.alerts.safeParse({ ...DEFAULT_SETTINGS.alerts, ...alerts }).success;

test('new repositories are followed, not forks nor archives, and a source may be two hours late', () => {
  expect(DEFAULT_SETTINGS.repos).toEqual({ forks: false, archived: false, newRepos: true });
  expect(DEFAULT_SETTINGS.alerts).toEqual({ lateMinutes: 120, heartbeatUrl: '' });
});

describe('the delay before an alert', () => {
  test.each([15, 120, 10_080])('%s minutes is accepted', (lateMinutes) =>
    expect(accepts({ lateMinutes })).toBe(true)
  );
  test.each([14, 10_081, 20.5, '120'])('%s is refused', (lateMinutes) =>
    expect(accepts({ lateMinutes })).toBe(false)
  );
});

describe('the address of the heartbeat', () => {
  test.each([
    '',
    'https://beat.example.com/ping/abc',
    'http://192.0.2.7:3001/api/push/abc?status=up&msg=OK', // as Uptime Kuma gives it
  ])('"%s" is accepted', (heartbeatUrl) => expect(accepts({ heartbeatUrl })).toBe(true));

  test.each([
    'beat.example.com',
    'ftp://beat.example.com',
    'https://me:secret@beat.example.com', // fetch refuses to call it
    ' ',
  ])('"%s" is refused', (heartbeatUrl) => expect(accepts({ heartbeatUrl })).toBe(false));
});

test('the rules and the overview start as they always were', () => {
  expect(DEFAULT_SETTINGS.general.home).toBe('overview');
  expect(DEFAULT_SETTINGS.rules).toEqual({
    nudgeDays: 14,
    replyDays: 3,
    watchDays: 90,
    asleepDays: 180,
    teamReviews: false,
    botNames: [],
  });
  expect(DEFAULT_SETTINGS.overview.hidden).toEqual([]);
});

describe('the thresholds of the rules', () => {
  const rules = (more: object) =>
    settingsSchema.shape.rules.safeParse({ ...DEFAULT_SETTINGS.rules, ...more }).success;

  test.each([
    ['nudgeDays', 1, 365],
    ['replyDays', 1, 90],
    ['watchDays', 7, 730],
    ['asleepDays', 7, 730],
  ])('%s goes from %s to %s days', (name, min, max) => {
    for (const days of [min, max]) expect(rules({ [name]: days })).toBe(true);
    for (const days of [min - 1, max + 1, min + 0.5, String(min)]) {
      expect(rules({ [name]: days })).toBe(false);
    }
  });

  const names = (count: number) => Array.from({ length: count }, (_, i) => `robot-${i}`);

  test.each([[[]], [['dependabot[bot]', 'renovate']], [names(50)]])(
    'robot names are accepted: %j',
    (botNames) => expect(rules({ botNames })).toBe(true)
  );

  test.each([
    [names(51)],
    [['helper', 'helper']],
    [['Helper', 'helper']], // forges do not tell logins apart by their case
    [['']],
    [[' ']],
  ])('robot names are refused: %j', (botNames) => expect(rules({ botNames })).toBe(false));
});

test('the home page and the hidden blocks are chosen among those that exist', () => {
  const { general, overview } = settingsSchema.shape;
  const home = (value: string) =>
    general.safeParse({ ...DEFAULT_SETTINGS.general, home: value }).success;
  const hidden = (value: string[]) =>
    overview.safeParse({ ...DEFAULT_SETTINGS.overview, hidden: value }).success;

  expect(['overview', 'inbox', 'repos', 'stock', 'bots'].every(home)).toBe(true);
  expect(home('settings')).toBe(false);
  expect(hidden([...OVERVIEW_BLOCKS])).toBe(true);
  expect(hidden(['todo', 'weather'])).toBe(false);
});
