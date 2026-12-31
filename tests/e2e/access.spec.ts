import { type Page, expect } from '@playwright/test';
import { DEFAULT_SETTINGS, type Settings } from '../../src/shared/settings.ts';
import { open, test as base } from './fixtures.ts';
import { PASSWORD } from './setup.ts';

/** `settings` opens them on the instance of this worker, and leaves them as they were. */
const test = base.extend<{ settings: () => Promise<() => Promise<Settings>> }>({
  settings: async ({ page }, use, { parallelIndex }) => {
    const address = `http://inbox${parallelIndex}:8080`;
    const saved = async () => (await page.request.get(`${address}/api/settings`)).json();
    await use(async () => {
      await open(page, `${address}/settings`);
      return saved;
    });
    const reset = await page.request.patch(`${address}/api/settings`, { data: DEFAULT_SETTINGS });
    expect(reset.ok()).toBe(true);
  },
});

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });
const submit = (page: Page) => page.locator('button[type="submit"]').click();
const radio = (page: Page, name: string) =>
  page.locator('main').getByRole('radio', { name, exact: true });

/** The browser itself writes each refusal in the console: takes those out, and wants at least one. */
async function wasRefused(said: string[]) {
  const isRefusal = (line: string) => /status of 401/.test(line);
  await expect.poll(() => said.some(isRefusal)).toBe(true);
  said.splice(0, said.length, ...said.filter((line) => !isRefusal(line)));
}

test.describe('without a session', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('from the setup code to the next sign-in', async ({ page, said }, { project }) => {
    // An instance is only set up once. This browser is in French, unlike the language chosen here.
    test.skip(project.name !== 'desktop-fr-dark', 'one project is enough');
    const password = 'a password for this test';
    await open(page, 'http://fresh:8080/');
    await expect(heading(page, 'Installation')).toBeVisible();
    await page.getByRole('combobox').selectOption('en');
    await expect(heading(page, 'Set up')).toBeVisible();

    await page.locator('[name="code"]').fill('WRONG');
    await page.locator('[name="password"]').fill(password);
    await submit(page);
    await expect(page.getByText('Wrong code.').first()).toBeVisible();
    await expect(page.locator('[name="code"]')).toBeFocused();
    await wasRefused(said);

    await page.locator('[name="code"]').fill(process.env['SETUP_CODE']!);
    await submit(page);
    // The setup leads to where the first source is added.
    await expect(page).toHaveURL('http://fresh:8080/settings/sources');
    await expect(heading(page, 'Settings')).toBeVisible();
    await page.reload();
    await expect(heading(page, 'Settings')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(heading(page, 'Sign in')).toBeVisible();
    await page.reload();
    await expect(heading(page, 'Sign in')).toBeVisible();

    await page.locator('[name="password"]').fill('not this one');
    await submit(page);
    await expect(page.getByText('Wrong password.').first()).toBeVisible();
    await wasRefused(said);
    await page.locator('[name="password"]').fill(password);
    await submit(page);
    // Back where I was before signing out.
    await expect(heading(page, 'Settings')).toBeVisible();
    await expect(page).toHaveURL('http://fresh:8080/settings/sources');
  });

  // ./devctl e2e has replaced the container since the password was chosen.
  test('the password outlives the container', async ({ page, say }) => {
    await open(page, 'http://real:8080/settings');
    await expect(heading(page, say('Connexion', 'Sign in'))).toBeVisible();
    await page.locator('[name="password"]').fill(PASSWORD);
    await submit(page);
    await expect(heading(page, say('Réglages', 'Settings'))).toBeVisible();
  });
});

test('so do the session and the settings', async ({ page, say }) => {
  await open(page, 'http://real:8080/settings');
  await expect(heading(page, say('Réglages', 'Settings'))).toBeVisible();
  await expect(radio(page, say('26 semaines', '26 weeks'))).toBeChecked();
});

test('a session that ends while I work asks for the password, then goes on', async ({
  page,
  say,
  said,
}) => {
  // Both are read while the page already shows. Refused, either would bring the sign-in page before
  // the click. The overview is read twice, the second time with the period of the settings.
  const read = Promise.all([
    page.waitForResponse(/api\/settings/),
    page.waitForResponse(/api\/overview\?weeks=26/),
  ]);
  await open(page, 'http://real:8080/settings');
  await read;
  await page.context().clearCookies();
  await radio(page, say('4 semaines', '4 weeks')).click();
  await expect(heading(page, say('Connexion', 'Sign in'))).toBeVisible();
  await wasRefused(said);
  await page.locator('[name="password"]').fill(PASSWORD);
  await submit(page);
  await expect(heading(page, say('Réglages', 'Settings'))).toBeVisible();
  // Refused, so neither kept nor still complained about.
  await expect(radio(page, say('26 semaines', '26 weeks'))).toBeChecked();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a setting that is not saved comes back, and says so', async ({ page, settings, say }) => {
  const saved = await settings();
  // Not a status of error: the browser itself would write it in the console.
  await page.route(/api\/settings/, (route) =>
    route.request().method() === 'PATCH' ? route.fulfill({ body: 'not JSON' }) : route.continue()
  );
  await radio(page, say('4 semaines', '4 weeks')).click();
  await expect(page.getByRole('alert')).toContainText(
    say('Changement non enregistré', 'Change not saved')
  );
  await expect(radio(page, say('12 semaines', '12 weeks'))).toBeChecked();

  await page.unroute(/api\/settings/);
  await radio(page, say('4 semaines', '4 weeks')).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect.poll(async () => (await saved()).general.weeks).toBe(4);
  await expect(radio(page, say('4 semaines', '4 weeks'))).toBeChecked();
});

test('a second setting saved successfully does not hide a first failure', async ({
  page,
  settings,
  say,
}) => {
  const saved = await settings();
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route(/api\/settings/, async (route) => {
    if (route.request().method() === 'PATCH' && route.request().postDataJSON().general) {
      await gate;
      await route.fulfill({ body: 'not JSON' });
    } else await route.continue();
  });
  await radio(page, say('4 semaines', '4 weeks')).click();
  await expect(radio(page, say('4 semaines', '4 weeks'))).toBeChecked();
  await radio(page, say('Sable', 'Sand')).click();
  release();
  await expect.poll(async () => (await saved()).appearance.theme).toBe('sand');
  await expect(radio(page, say('12 semaines', '12 weeks'))).toBeChecked();
  await expect(page.getByRole('alert')).toContainText(
    say('Changement non enregistré', 'Change not saved')
  );
});

test('of several quick changes, the last one wins, without a flicker', async ({
  page,
  settings,
  say,
}) => {
  const saved = await settings();
  await page.route(/api\/settings/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    await route.continue();
  });
  const looks = await page.evaluateHandle(() => {
    const seen: string[] = [];
    new MutationObserver(() => {
      const look = document.documentElement.className;
      if (look !== seen.at(-1)) seen.push(look);
    }).observe(document.documentElement, { attributeFilter: ['class'] });
    return seen;
  });
  for (const theme of [say('Sable', 'Sand'), say('Sombre', 'Dark'), say('Clair', 'Light')]) {
    await radio(page, theme).click();
  }
  await expect.poll(async () => (await saved()).appearance.theme).toBe('light');
  // Saved, but its answer may still be on its way to the page.
  await page.waitForTimeout(500);
  await expect(radio(page, say('Clair', 'Light'))).toBeChecked();
  expect(await looks.jsonValue()).toHaveLength(3);
});
