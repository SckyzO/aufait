import { defineConfig, type PlaywrightTestOptions } from '@playwright/test';
import { SIGNED_IN } from './tests/e2e/setup.ts';

type Look = Pick<PlaywrightTestOptions, 'locale' | 'colorScheme'>;
const desktop = (look: Look) => ({ ...look, viewport: { width: 1440, height: 900 } });
const phone = (look: Look) => ({
  ...look,
  viewport: { width: 390, height: 844 },
  hasTouch: true,
});

// One instance for each worker, for the tests that write: ./devctl e2e says how many it started.
const WORKERS = Number(process.env['E2E_WORKERS']);
const OWN = Array.from({ length: WORKERS }, (_, i) => [`inbox${i}`, `sources${i}`]).flat();
const INSTANCES = ['demo', 'empty', 'late', 'real', 'fresh', ...OWN].map(
  (name) => `http://${name}:8080`
);

// As on localhost or behind HTTPS. Over plain HTTP, Chromium writes in the console that it ignores
// two of the security headers, and the tests want that console empty.
const chromium = {
  launchOptions: { args: [`--unsafely-treat-insecure-origin-as-secure=${INSTANCES.join(',')}`] },
};

// Run by ./devctl e2e, which starts one instance per data set and names its host after it.
export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: '/results/traces',
  fullyParallel: true,
  forbidOnly: true,
  workers: WORKERS,
  timeout: 60_000,
  reporter: 'list',
  use: {
    baseURL: 'http://demo:8080',
    storageState: SIGNED_IN,
    contextOptions: { reducedMotion: 'reduce' },
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'desktop-fr-dark',
      use: { ...chromium, ...desktop({ locale: 'fr-FR', colorScheme: 'dark' }) },
    },
    {
      name: 'desktop-en-light',
      use: { ...chromium, ...desktop({ locale: 'en-US', colorScheme: 'light' }) },
    },
    {
      name: 'phone-fr-light',
      use: { ...chromium, ...phone({ locale: 'fr-FR', colorScheme: 'light' }) },
    },
    {
      name: 'phone-en-dark',
      use: { ...chromium, ...phone({ locale: 'en-US', colorScheme: 'dark' }) },
    },
    // Only where the engines differ the most: downloads, files, the keyboard and the focus.
    {
      name: 'desktop-fr-firefox',
      testMatch: ['**/data-settings.spec.ts', '**/search.spec.ts'],
      use: { browserName: 'firefox', ...desktop({ locale: 'fr-FR', colorScheme: 'dark' }) },
    },
  ],
});
