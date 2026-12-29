import { describe, expect, test } from 'vitest';
import { DEFAULT_SETTINGS, settingsSchema } from '../../src/shared/settings.ts';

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
