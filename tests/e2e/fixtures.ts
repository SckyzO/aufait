import { type Page, expect, test as base } from '@playwright/test';

/** Every test also checks that the console stays empty and that nothing leaves the instance. */
export const test = base.extend<{ said: string[]; say: (fr: string, en: string) => string }>({
  said: [
    async ({ page }, use) => {
      const said: string[] = [];
      page.on('console', (message) => said.push(message.text()));
      page.on('pageerror', (error) => said.push(String(error)));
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
      expect(said).toEqual([]);
    },
    { auto: true },
  ],
  say: async ({ locale }, use) => use((fr, en) => (locale?.startsWith('fr') ? fr : en)),
});

export const drawer = (page: Page) => page.getByRole('dialog');

export async function open(page: Page, address = '/') {
  await page.goto(address);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
}
