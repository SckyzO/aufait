import { type Page, expect } from '@playwright/test';
import type { SearchResults } from '../../src/shared/api.ts';
import { drawer, open, test } from './fixtures.ts';

type Say = (fr: string, en: string) => string;

const trigger = (page: Page, say: Say) =>
  page.getByRole('button', {
    name: say('Chercher un dépôt, une issue, une PR', 'Search a repository, an issue, a PR'),
  });
const field = (page: Page) => drawer(page).getByRole('combobox');
const results = (page: Page) => page.getByRole('listbox');
const options = (page: Page) => results(page).getByRole('option');
/** What a screen reader hears. */
const said = (page: Page) => drawer(page).getByRole('status');

const openSearch = async (page: Page, at = '/overview') => {
  await open(page, at);
  await page.keyboard.press('ControlOrMeta+k');
  await expect(field(page)).toBeFocused();
};

/** Holds the answers to these texts until they are let go. */
async function hold(page: Page, ...texts: string[]) {
  const gates = new Map(texts.map((text) => [text, Promise.withResolvers<void>()]));
  await page.route(/api\/search/, async (route) => {
    await gates.get(new URL(route.request().url()).searchParams.get('q')!)?.promise;
    await route.continue();
  });
  return (text: string) => gates.get(text)!.resolve();
}

test('the button and both shortcuts open it, and Escape gives the focus back', async ({
  page,
  say,
}) => {
  await open(page, '/overview');
  await trigger(page, say).click();
  await expect(field(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(drawer(page)).toHaveCount(0);
  await expect(trigger(page, say)).toBeFocused();
  for (const keys of ['Control+k', 'Meta+k']) {
    await page.keyboard.press(keys);
    await expect(field(page), keys).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(drawer(page), keys).toHaveCount(0);
  }
});

test('lists the pages without asking, by their names in both languages', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (request) => {
    const { pathname, searchParams } = new URL(request.url());
    if (pathname === '/api/search') asked.push(searchParams.get('q')!);
  });
  await openSearch(page);
  await expect(options(page)).not.toHaveCount(0);
  for (const name of ['réglages', 'settings']) {
    await field(page).fill(name);
    await expect(options(page).first(), name).toHaveAttribute('href', /^\/settings/);
  }
  await field(page).fill('r');
  await expect(options(page)).not.toHaveCount(0);
  await page.waitForTimeout(500);
  // The names above may have been asked, or not: it depends on how fast they followed each other.
  expect(asked.filter((text) => text.length < 2)).toEqual([]);
});

test('a page is opened with Enter', async ({ page }) => {
  await openSearch(page);
  await field(page).fill('inbox');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(drawer(page)).toHaveCount(0);
});

test('a repository found is opened in aufait', async ({ page }) => {
  await openSearch(page);
  await field(page).fill('quillf');
  const found = options(page).filter({ hasText: 'quillfern' }).first();
  await expect(found).toHaveAttribute('href', /^\/repos\?repo=/);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/repos\?repo=/);
  // The one drawer left is that of the repository.
  await expect(drawer(page).getByRole('heading', { name: 'quillfern' })).toBeVisible();
});

test('a ticket found is opened on the forge, in another tab', async ({ page, context }) => {
  await context.route(/github\.example\.com/, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>forge</title>' })
  );
  await openSearch(page);
  await field(page).fill('payment webhook');
  const ticket = options(page).filter({ hasText: 'payment webhook' });
  await expect(ticket).toHaveAttribute('rel', 'noopener noreferrer');
  const href = (await ticket.getAttribute('href'))!;
  const popup = context.waitForEvent('page');
  await page.keyboard.press('Enter');
  await expect(await popup).toHaveURL(href);
  await expect(page).toHaveURL(/\/overview$/);
});

test('the arrows, Home and End move in the results, around', async ({ page }) => {
  await openSearch(page);
  await field(page).fill('sync');
  await expect(options(page).filter({ hasText: /sync/i }).first()).toBeVisible();
  await expect(options(page).nth(2)).toBeVisible();
  const last = (await options(page).count()) - 1;
  const isAt = async (index: number) => {
    const id = (await options(page).nth(index).getAttribute('id'))!;
    await expect(field(page)).toHaveAttribute('aria-activedescendant', id);
    await expect(options(page).nth(index)).toHaveAttribute('aria-selected', 'true');
    await expect(options(page).nth(index)).toBeInViewport();
  };
  await isAt(0);
  await page.keyboard.press('ArrowDown');
  await isAt(1);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await isAt(last);
  await page.keyboard.press('Home');
  await isAt(0);
  await page.keyboard.press('End');
  await isAt(last);
  await page.keyboard.press('ArrowDown');
  await isAt(0);
});

test('searching, nothing found and failed are told apart', async ({ page, say }) => {
  const release = await hold(page, 'zzzz');
  await openSearch(page);
  await field(page).fill('zzzz');
  const searching = say('Recherche en cours…', 'Searching…');
  await expect(said(page)).toHaveText(searching);
  release('zzzz');
  await expect(said(page)).toHaveText(say('Aucun résultat', 'No result'));
  await expect(options(page)).toHaveCount(0);
  await expect(field(page)).toHaveAttribute('aria-expanded', 'false');

  // Not a refusal: the browser would write it in the console.
  await page.route(/api\/search/, (route) => route.fulfill({ body: 'not JSON' }));
  await field(page).fill('yyyy');
  await expect(said(page)).toHaveText(say('La recherche a échoué', 'The search failed'));
});

test('a slow answer never replaces a newer one, and Enter does not open the one before', async ({
  page,
}) => {
  const release = await hold(page, 'thim', 'quill');
  await openSearch(page);
  await field(page).fill('paperk');
  await expect(options(page).filter({ hasText: 'paperkite' }).first()).toBeVisible();

  await field(page).fill('thim');
  await page.waitForTimeout(400);
  // What was found before is still there, and cannot be chosen.
  await page.keyboard.press('Enter');
  await expect(drawer(page)).toBeVisible();
  await expect(page).toHaveURL(/\/overview$/);
  await expect(field(page)).not.toHaveAttribute('aria-activedescendant');
  // Nor with the mouse: it may be replaced under the pointer.
  const old = options(page).filter({ hasText: 'paperkite' }).first();
  const { x, y, width, height } = (await old.boundingBox())!;
  await page.mouse.click(x + width / 2, y + height / 2);
  await expect(drawer(page)).toBeVisible();
  await expect(page).toHaveURL(/\/overview$/);

  await field(page).fill('cinder');
  const cinder = options(page).filter({ hasText: 'cinder-logs' }).first();
  await expect(cinder).toBeVisible();
  const late = page.waitForResponse((response) => response.url().includes('q=thim'));
  release('thim');
  await (await late).finished().catch(() => null);
  await page.waitForTimeout(300);
  await expect(cinder).toBeVisible();
  await expect(options(page).filter({ hasText: 'thimble' })).toHaveCount(0);
  release('quill');
});

test('covers every space, and says so when one is chosen', async ({ page, say }) => {
  const all = say('La recherche porte sur tous les espaces.', 'The search covers every space.');
  await openSearch(page);
  await expect(page.getByText(all)).toHaveCount(0);
  await openSearch(page, '/overview?space=work');
  await expect(page.getByText(all)).toBeVisible();
  const answer = page.waitForResponse((response) => response.url().includes('/api/search'));
  await field(page).fill('quillf');
  const response = await answer;
  expect(new URL(response.url()).searchParams.has('space')).toBe(false);
  const found: SearchResults = await response.json();
  expect(found.repos.map(({ name }) => name)).toContain('quillfern');
  await expect(options(page).filter({ hasText: 'quillfern' }).first()).toHaveAttribute(
    'href',
    /^\/repos\?repo=[^&]+$/
  );
});

test('what is typed is written nowhere', async ({ page }) => {
  await openSearch(page);
  const answer = page.waitForResponse((response) => response.url().includes('/api/search'));
  await field(page).fill('quillfern secret');
  await answer;
  const kept = await page.evaluate(
    () => location.href + JSON.stringify([{ ...localStorage }, { ...sessionStorage }])
  );
  expect(kept).not.toContain('secret');
  await page.keyboard.press('Escape');
  await expect(drawer(page)).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+k');
  await expect(field(page)).toHaveValue('');
});

test('the shortcut leaves an open window or menu alone', async ({ page, say }) => {
  await open(page, '/overview');
  await page.locator('main [data-subset="tickets"]').first().click();
  await expect(drawer(page)).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(field(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(drawer(page)).toHaveCount(0);

  await page.getByRole('button', { name: say('Apparence', 'Appearance'), exact: true }).click();
  await expect(page.locator('[role="menu"]:visible, [role="dialog"]:visible')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(field(page)).toHaveCount(0);
});

test('the shortcut types nothing in the field one was in', async ({ page, say }) => {
  await open(page, 'http://real:8080/settings/sources');
  const address = page.getByLabel(say('Adresse de la forge', 'Address of the forge'));
  await address.fill('abc');
  await page.keyboard.press('ControlOrMeta+k');
  await expect(field(page)).toBeFocused();
  // Again, from our own field: the key is still not for the browser.
  // Listening before the key: a promise made in the page could come after it.
  await page.evaluate(() =>
    window.addEventListener('keydown', (event) => {
      if (event.key.toLowerCase() === 'k')
        document.body.dataset['prevented'] = String(event.defaultPrevented);
    })
  );
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.locator('body')).toHaveAttribute('data-prevented', 'true');
  await expect(field(page)).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(address).toHaveValue('abc');
  await expect(address).toBeFocused();
});
