import { type Page, expect, request } from '@playwright/test';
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
async function wasRefused(said: string[], status = 401) {
  const isRefusal = (line: string) => line.includes(`status of ${status}`);
  await expect.poll(() => said.some(isRefusal)).toBe(true);
  said.splice(0, said.length, ...said.filter((line) => !isRefusal(line)));
}

test.describe('without a session', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  // The tests of `fresh` follow each other: it is set up once, and its password changes.
  test.describe.configure({ mode: 'serial' });
  const chosen = 'a password for this test';

  test('from the setup code to the next sign-in', async ({ page, said }, { project }) => {
    // An instance is only set up once. This browser is in French, unlike the language chosen here.
    test.skip(project.name !== 'desktop-fr-dark', 'one project is enough');
    await open(page, 'http://fresh:8080/');
    await expect(heading(page, 'Installation')).toBeVisible();
    await page.getByRole('combobox').selectOption('en');
    await expect(heading(page, 'Set up')).toBeVisible();

    await page.locator('[name="code"]').fill('WRONG');
    await page.locator('[name="password"]').fill(chosen);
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
    await page.locator('[name="password"]').fill(chosen);
    await submit(page);
    // Back where I was before signing out.
    await expect(heading(page, 'Settings')).toBeVisible();
    await expect(page).toHaveURL('http://fresh:8080/settings/sources');
  });

  test('a new password, then the other sessions, with the keyboard', async ({ page, said }, {
    project,
  }) => {
    test.skip(project.name !== 'desktop-fr-dark', '`fresh` is set up in one project');
    const next = 'another password for this test';
    /** Another device: its own cookies, and the status that each request gets. */
    const device = async () => {
      const context = await request.newContext({
        baseURL: 'http://fresh:8080',
        storageState: { cookies: [], origins: [] },
      });
      return {
        login: async (password: string) =>
          (await context.post('/api/login', { data: { password } })).status(),
        read: async () => (await context.get('/api/settings')).status(),
      };
    };
    const other = await device();
    expect(await other.login(chosen)).toBe(204);

    await open(page, 'http://fresh:8080/settings/security');
    await page.locator('[name="password"]').fill(chosen);
    await submit(page);
    await expect(page.getByText('other sessions are open.')).toBeVisible();

    const field = (name: string) => page.locator(`[name="${name}"]`);
    await field('current').focus();
    await page.keyboard.type('not this one');
    await field('next').focus();
    await page.keyboard.type(next);
    await field('again').focus();
    await page.keyboard.type(next);
    await page.keyboard.press('Enter');
    // Under the field at fault, which has the focus, and the page is still there.
    await expect(field('current')).toBeFocused();
    await expect(field('current')).toHaveAccessibleDescription(/The current password is wrong\./);
    await expect(page.getByRole('alert')).toHaveText('The current password is wrong.');
    await expect(field('next')).toHaveValue(next);
    await wasRefused(said, 422);
    expect(await other.read()).toBe(200);

    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(chosen);
    await expect(page.getByRole('alert')).toBeEmpty();
    await page.keyboard.press('Enter');
    await expect(page.getByText('Password changed.')).toBeVisible();
    for (const name of ['current', 'next', 'again']) {
      await expect(field(name)).toHaveValue('');
    }
    await expect(page.getByText('No other session is open.')).toBeVisible();
    const close = page.getByRole('button', { name: 'Close the other sessions' });
    await expect(close).toHaveCount(0);
    expect(await other.read()).toBe(401);
    expect(await other.login(chosen)).toBe(401);
    expect(await other.login(next)).toBe(204);

    await page.reload();
    await expect(page.getByText('1 other session is open.')).toBeVisible();
    await close.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alertdialog')).toContainText('This session stays open');
    await page.keyboard.press('Escape');
    await expect(close).toBeFocused();
    expect(await other.read()).toBe(200);
    await page.keyboard.press('Enter');
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: /^Close the/ })
      .focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText('No other session is open.')).toBeVisible();
    await expect(page.getByText('The other sessions have been closed.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Other sessions' })).toBeFocused();
    expect(await other.read()).toBe(401);
    await page.reload();
    await expect(heading(page, 'Settings')).toBeVisible();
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

test('a password that could not be sent stays in its fields', async ({ page, say, said }) => {
  await open(page, 'http://real:8080/settings/security');
  const fields = page.locator('main input[type="password"]');
  const typed = ['the current password', 'another long password', 'another long password'];
  for (const [i, value] of typed.entries()) await fields.nth(i).fill(value);
  const values = () => fields.evaluateAll((all) => all.map((el) => (el as HTMLInputElement).value));

  await page.route(/api\/session\/password/, (route) => route.fulfill({ body: 'not JSON' }));
  await submit(page);
  const alert = page.getByRole('alert');
  await expect(alert).toContainText(say('Erreur du serveur', 'Server error'));
  expect(await values()).toEqual(typed);

  await page.unroute(/api\/session\/password/);
  await page.route(/api\/session\/password/, (route) =>
    route.fulfill({ status: 429, json: { error: 'throttled', retryAfter: 30 } })
  );
  await submit(page);
  await expect(alert).toContainText(say('Trop d’essais', 'Too many attempts'));
  await expect(alert).toContainText('30');
  await expect(fields.first()).toBeFocused();
  expect(await values()).toEqual(typed);
  await wasRefused(said, 429);
});

test('what is wrong with a new password is said before it is sent', async ({ page, say }) => {
  await open(page, 'http://real:8080/settings/security');
  const sent: string[] = [];
  page.on('request', (one) => one.method() !== 'GET' && sent.push(one.url()));
  const fields = page.locator('main input[type="password"]');
  const refused = async (index: number, text: string) => {
    await submit(page);
    await expect(fields.nth(index)).toBeFocused();
    await expect(fields.nth(index)).toHaveAccessibleDescription(new RegExp(text));
    await expect(page.locator('main [aria-invalid="true"]')).toHaveCount(1);
  };
  await refused(0, say('Saisis ton mot de passe', 'Enter your password'));
  await fields.nth(0).fill('the current password');
  await fields.nth(1).fill('elevenchars');
  await refused(1, '12');
  await fields.nth(1).fill('another long password');
  await fields.nth(2).fill('another long passwort');
  await refused(2, say('pas le même', 'not the same'));
  expect(sent).toEqual([]);
});

test('without a password here, the page says where the sign-in is', async ({ page, say }) => {
  const main = page.locator('main');
  await open(page, 'http://demo:8080/settings/security');
  await expect(main).toContainText(say('n’a pas de mot de passe', 'has no password'));
  await expect(main.locator('input')).toHaveCount(0);

  await page.route(/api\/session$/, (route) =>
    route.fulfill({ json: { state: 'open', demo: false, mode: 'proxy' } })
  );
  await open(page, 'http://real:8080/settings/security');
  await expect(main).toContainText(say('dans le proxy', 'in the proxy'));
  await expect(main.locator('input')).toHaveCount(0);
});
