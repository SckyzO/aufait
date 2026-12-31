import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DEFAULT_SETTINGS, type Settings } from '../../src/shared/settings.ts';
import { recallSettings, rememberSettings } from '../../src/web/remembered.ts';

const THEME_SCRIPT = readFileSync(`${import.meta.dirname}/../../src/web/public/theme.js`, 'utf8');

let saved: Map<string, string>;
beforeEach(() => {
  saved = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

const withTheme = (theme: Settings['appearance']['theme']): Settings => ({
  ...DEFAULT_SETTINGS,
  appearance: { ...DEFAULT_SETTINGS.appearance, theme },
});

/** Runs the script index.html loads first, and returns the classes it puts on <html>. */
function firstPaint(prefersDark: boolean): string[] {
  const classes: string[] = [];
  const document = {
    documentElement: { classList: { add: (name: string) => classes.push(name) } },
  };
  new Function('document', 'matchMedia', THEME_SCRIPT)(document, () => ({ matches: prefersDark }));
  return classes;
}

test('recalls what was remembered', () => {
  rememberSettings(withTheme('sand'));
  expect(recallSettings()).toEqual(withTheme('sand'));
});

// The copy stays after signing out, and the address of the heartbeat is a secret.
test('writes what the first paint needs, and nothing of the other sections', () => {
  rememberSettings({
    ...DEFAULT_SETTINGS,
    alerts: { lateMinutes: 30, heartbeatUrl: 'https://beat.example.com/ping/secret' },
  });
  const written = [...saved.values()].join();
  expect(written).not.toContain('beat.example.com');
  expect(Object.keys(JSON.parse(written))).toEqual(['general', 'appearance']);
});

test('a copy written before there were other sections keeps its language and theme', () => {
  const general = { language: 'fr', weeks: 4 } as const;
  const { appearance } = withTheme('sand');
  saved.set('aufait:settings', JSON.stringify({ general, appearance }));
  expect(recallSettings()).toEqual({
    ...DEFAULT_SETTINGS,
    general: { ...DEFAULT_SETTINGS.general, ...general },
    appearance,
  });
  expect(firstPaint(true)).toEqual(['sand']);
});

test('a setting added since the copy was written takes its default', () => {
  const copy = { general: { language: 'fr' }, appearance: { theme: 'sand' } } as const;
  saved.set('aufait:settings', JSON.stringify(copy));
  expect(recallSettings()).toEqual({
    ...DEFAULT_SETTINGS,
    general: { ...DEFAULT_SETTINGS.general, ...copy.general },
    appearance: { ...DEFAULT_SETTINGS.appearance, ...copy.appearance },
  });
});

test('falls back to the defaults when nothing valid was remembered', () => {
  expect(recallSettings()).toEqual(DEFAULT_SETTINGS);
  rememberSettings(withTheme('sand'));
  for (const key of saved.keys()) saved.set(key, '{"appearance":{"theme":"neon"}}');
  expect(recallSettings()).toEqual(DEFAULT_SETTINGS);
  for (const key of saved.keys()) saved.set(key, '{');
  expect(recallSettings()).toEqual(DEFAULT_SETTINGS);
});

test('works when the browser blocks the storage', () => {
  const blocked = () => {
    throw new DOMException('denied', 'SecurityError');
  };
  vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
  expect(() => rememberSettings(DEFAULT_SETTINGS)).not.toThrow();
  expect(recallSettings()).toEqual(DEFAULT_SETTINGS);
  expect(firstPaint(true)).toEqual(['dark']);
});

test.each([
  ['light', true, []],
  ['sand', true, ['sand']],
  ['dark', false, ['dark']],
  ['deep-blue', false, ['deep-blue']],
  ['system', true, ['dark']],
  ['system', false, []],
] as const)('the first paint of %s, dark device: %s', (theme, prefersDark, classes) => {
  rememberSettings(withTheme(theme));
  expect(firstPaint(prefersDark)).toEqual(classes);
});

test('the first paint follows the device on a first visit', () => {
  expect(firstPaint(true)).toEqual(['dark']);
  expect(firstPaint(false)).toEqual([]);
});
