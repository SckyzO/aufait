import { type Page, expect, test as base } from '@playwright/test';

/** Every test also checks that the console stays empty and that nothing leaves the instance. */
export const test = base.extend<{ said: string[]; say: (fr: string, en: string) => string }>({
  said: [
    async ({ page, browserName }, use, testInfo) => {
      const said: string[] = [];
      // Firefox warns of any password field over plain HTTP, and the instances of the tests have
      // nothing else: this line only, for Firefox only.
      const plainHttp =
        browserName === 'firefox' &&
        '[JavaScript Warning: "Password fields present on an insecure (http://) page. This is a security risk that allows user login credentials to be stolen."';
      page.on('console', (message) => {
        if (!plainHttp || !message.text().startsWith(plainHttp)) said.push(message.text());
      });
      page.on('pageerror', (error) => said.push(String(error)));
      // Firefox writes no line in the console for a refusal: the answer itself says it.
      page.on('response', (response) => {
        if (response.status() >= 400) said.push(`refused: ${response.status()} ${response.url()}`);
      });
      page.on('request', (request) => {
        const { host, protocol } = new URL(request.url());
        if (
          protocol !== 'blob:' &&
          !/^(demo|empty|late|real|fresh|inbox\d+|sources\d+):8080$/.test(host)
        ) {
          said.push(`request to ${request.url()}`);
        }
      });
      // What a title would open if it ran as code.
      page.on('dialog', (dialog) => {
        said.push(`dialog: ${dialog.message()}`);
        void dialog.dismiss();
      });
      await use(said);
      // The page reads by itself: a test can end while an answer is being changed on its way. Its
      // reading ends before the page closes, and still fails the test if it cannot be read. After a
      // failure, what the test was holding back is never let go: there is nothing to wait for.
      const behavior = testInfo.errors.length === 0 ? 'wait' : 'ignoreErrors';
      await page.unrouteAll({ behavior });
      expect(said).toEqual([]);
    },
    { auto: true },
  ],
  say: async ({ locale }, use) => use((fr, en) => (locale?.startsWith('fr') ? fr : en)),
});

/**
 * Takes the server's refusals with this status out of what the page said, and wants at least one.
 * Chromium also writes each of them in the console, after the answer or before it.
 */
export async function wasRefused(page: Page, said: string[], status: number) {
  const echoes = page.context().browser()!.browserType().name() === 'chromium';
  const expected = [(line: string) => line.startsWith(`refused: ${status} `)];
  if (echoes) expected.push((line) => line.includes(`status of ${status}`));
  await expect.poll(() => expected.every((is) => said.some(is))).toBe(true);
  said.splice(0, said.length, ...said.filter((line) => !expected.some((is) => is(line))));
}

export const drawer = (page: Page) => page.getByRole('dialog');

export async function open(page: Page, address = '/') {
  await page.goto(address);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
}
