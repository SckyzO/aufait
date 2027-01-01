import { type Page, expect } from '@playwright/test';
import { IDLE, type Overview, type StockResponse, type Subset } from '../../src/shared/api.ts';
import { drawer, open, test } from './fixtures.ts';

const STOCK = 'http://demo:8080/repos/stock';

const api = async <T>(page: Page, path: string): Promise<T> =>
  (
    await page.request.get(new URL(path, page.url()).href, { headers: { 'X-Background': '1' } })
  ).json();

const box = (page: Page, key: string) => page.locator(`main [data-subset="${key}"]`).first();
const asleepRows = (page: Page) => page.locator('main li:has([data-row-main])');
/** The tabs are pages, so links: the one that is shown is the current one. */
const tab = (page: Page, name: string) =>
  page
    .getByRole('navigation', { name: /^(Vues des dépôts|Views of the repositories)$/ })
    .getByRole('link', { name, exact: true });

/** Clicks each number in turn: the drawer lists exactly as many tickets as it says. */
async function checkEveryNumber(page: Page, within = page.locator('main')) {
  const counts = within.locator('[data-subset]');
  const keys = await counts.evaluateAll((all) =>
    all.map((element) => element.getAttribute('data-subset')!)
  );
  for (const [index, key] of keys.entries()) {
    const source = counts.nth(index);
    const n = Number(await source.getAttribute('data-count'));
    await expect(source).toHaveText(new RegExp(`^${n}$`));
    const answer = page.waitForResponse(
      (response) => decodeURIComponent(new URL(response.url()).pathname) === `/api/subset/${key}`
    );
    await source.locator('xpath=ancestor::button[1]').click();
    const subset: Subset = await (await answer).json();
    expect(subset.items, key).toHaveLength(n);
    await expect(drawer(page).locator('li a[data-row-main]'), key).toHaveCount(n);
    await page.keyboard.press('Escape');
    await expect(drawer(page)).toHaveCount(0);
  }
  return keys;
}

test('every number opens exactly what it counts', async ({ page }) => {
  test.setTimeout(180_000);
  await open(page, `${STOCK}?weeks=4`);
  await expect(box(page, 'tickets')).toBeVisible();
  const keys = await checkEveryNumber(page);
  expect(keys.slice(0, 2)).toEqual(['tickets', 'asleep']);
  expect(keys.filter((key) => key.startsWith('cell:')).length).toBeGreaterThan(8);
});

test('a cell opens from the keyboard, and an empty one is no button', async ({ page }) => {
  await open(page, STOCK);
  const cell = page.locator('main table button:has([data-subset^="cell:"])').first();
  await cell.focus();
  await page.keyboard.press('Enter');
  await expect(drawer(page).getByRole('listitem').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(cell).toBeFocused();
  const { grid } = await api<StockResponse>(page, '/api/pages/stock');
  const filled = grid.flatMap(({ counts }) => IDLE.filter((bucket) => counts[bucket] > 0));
  await expect(page.locator('main table button:has([data-subset^="cell:"])')).toHaveCount(
    filled.length
  );
});

test('with 8 repositories or less, a column adds up to the age of the overview', async ({
  page,
}) => {
  await open(page, STOCK);
  const { context } = await api<StockResponse>(page, '/api/pages/stock');
  let checked = 0;
  for (const { id } of context.spaces) {
    const { grid, open: weeks } = await api<StockResponse>(page, `/api/pages/stock?space=${id}`);
    const sum = (bucket: (typeof IDLE)[number]) =>
      grid.reduce((n, { counts }) => n + counts[bucket], 0);
    const shown = IDLE.reduce((n, bucket) => n + sum(bucket), 0);
    if (grid.length === 0 || shown < weeks.at(-1)!.count) continue;
    const { idle } = await api<Overview>(page, `/api/overview?space=${id}`);
    expect(idle).toEqual(IDLE.map((bucket) => ({ bucket, count: sum(bucket) })));
    checked += 1;
  }
  expect(checked).toBeGreaterThan(0);
});

test('the stock line ends on what is open today', async ({ page, say }) => {
  await open(page, STOCK);
  const total = await box(page, 'tickets').innerText();
  const line = page.getByRole('radiogroup', {
    name: say('Affichage : Évolution du stock', 'View: Backlog over time'),
  });
  await line.getByRole('radio', { name: say('Tableau', 'Table') }).click();
  const table = page.getByRole('table', { name: /hors robots|without bots/ });
  await expect(table.getByRole('row')).toHaveCount(13);
  await expect(table.getByRole('row').last().getByRole('cell').last()).toHaveText(total);
});

test('a past week of the line opens what was open then', async ({ page, say }) => {
  await open(page, `${STOCK}?weeks=4`);
  await page
    .getByRole('radiogroup', {
      name: say('Affichage : Évolution du stock', 'View: Backlog over time'),
    })
    .getByRole('radio', { name: say('Tableau', 'Table') })
    .click();
  const table = page.getByRole('table', { name: /hors robots|without bots/ });
  const keys = await checkEveryNumber(page, table);
  expect(keys).toEqual(['open:3', 'open:2', 'open:1', 'open:0']);

  const oldest = table.getByRole('row').nth(1);
  const date = await oldest.getByRole('cell').first().innerText();
  const button = oldest.getByRole('button');
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(
    drawer(page).getByRole('heading', { name: say(`Ouverts au ${date}`, `Open on ${date}`) })
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(button).toBeFocused();
});

test('the period is chosen on the page', async ({ page, say }) => {
  await open(page, STOCK);
  await page.getByRole('radio', { name: say('4 sem.', '4 wk') }).click();
  await expect(page).toHaveURL(/weeks=4/);
  await expect(page.getByText(say('en 4 semaines', 'over 4 weeks')).first()).toBeVisible();
});

test('“Clean up” leads here, and the number beside it still opens its list', async ({
  page,
  say,
}) => {
  await open(page, 'http://demo:8080/overview?weeks=4');
  await box(page, 'asleep').click();
  await expect(drawer(page).getByRole('listitem').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: say('Faire le ménage', 'Clean up') }).click();
  await expect(page).toHaveURL(`${STOCK}?weeks=4`);
  await expect(tab(page, say('Stock', 'Backlog'))).toHaveAttribute('aria-current', 'page');
});

test('the tabs keep the space and the period, and the menu stays on the repositories', async ({
  page,
  say,
}) => {
  await open(page, `${STOCK}?weeks=4`);
  await tab(page, say('État', 'State')).click();
  await expect(page).toHaveURL('http://demo:8080/repos?weeks=4');
  await expect(tab(page, say('État', 'State'))).toHaveAttribute('aria-current', 'page');
  await tab(page, say('Stock', 'Backlog')).click();
  await expect(page).toHaveURL(`${STOCK}?weeks=4`);
  if (page.viewportSize()!.width > 1000) {
    await expect(
      page.getByRole('link', { name: say('Dépôts', 'Repositories'), exact: true })
    ).toHaveAttribute('aria-current', 'page');
  }
});

test('with nothing asleep, nothing is said of what is snoozed', async ({ page, say }) => {
  await page.route(/api\/pages\/stock/, async (route) => {
    const response = await route.fetch();
    const stock = await response.json();
    await route.fulfill({ response, json: { ...stock, asleep: { count: 0, first: [] } } });
  });
  await open(page, STOCK);
  await expect(page.getByText(say('Aucun ticket endormi', 'No sleeping ticket'))).toBeVisible();
  await expect(
    page.getByText(say('Les tickets reportés restent comptés', 'Snoozed tickets are still'))
  ).toHaveCount(0);
});

/** The instance of this worker: these tests write. */
const own = (index: number) => `http://inbox${index}:8080`;

test('three sleeping tickets snoozed at once leave the list, and come back', async ({ page, say }, {
  parallelIndex,
}) => {
  await open(page, `${own(parallelIndex)}/repos/stock`);
  const rows = asleepRows(page);
  const all = await rows
    .locator('[data-row-main]')
    .evaluateAll((links) => links.map((link) => link.getAttribute('href')));
  expect(all.length).toBeGreaterThanOrEqual(3);
  const count = await box(page, 'asleep').getAttribute('data-count');
  for (const i of [0, 1, 2]) await rows.nth(i).locator('label').first().click();
  await expect(page.getByText(say('3 sélectionnés', '3 selected'))).toBeVisible();
  await page
    .locator('main')
    .getByRole('button', { name: say('Reporter', 'Snooze'), exact: true })
    .click();
  // Until the next activity: the row has no date to show for it.
  await page.getByRole('menuitem', { name: say('Rien à faire', 'Nothing to do') }).click();
  await expect(rows).toHaveCount(all.length - 3);
  // The rows that had the focus are gone: the one that takes their place gets it.
  await expect(rows.first().locator('[data-row-main]')).toBeFocused();
  await expect(page.getByText(say('Tout sélectionner', 'Select all'))).toBeVisible();
  await expect(box(page, 'asleep')).toHaveAttribute('data-count', count!);
  await page
    .getByRole('status')
    .getByRole('button', { name: say('Annuler', 'Undo') })
    .click();
  await expect(rows).toHaveCount(all.length);
  await expect(box(page, 'asleep')).toHaveAttribute('data-count', count!);
  await expect(page.getByText(say('Tout sélectionner', 'Select all'))).toBeVisible();
});

test('titles and texts follow the number of days of the setting', async ({ page, say }, {
  parallelIndex,
}) => {
  const address = own(parallelIndex);
  const settings = `${address}/api/settings`;
  await open(page, `${address}/repos/stock`);
  await expect(page.getByText(say('inactifs depuis 180', 'idle for 180')).first()).toBeVisible();
  const change = async (asleepDays: number) =>
    expect((await page.request.patch(settings, { data: { rules: { asleepDays } } })).ok()).toBe(
      true
    );
  await change(90);
  try {
    await page.reload();
    for (const text of [
      say('inactifs depuis 90', 'idle for 90'),
      say('après 90 jours sans activité', 'after 90 days without activity'),
    ]) {
      await expect(page.locator('main').getByText(text).first()).toBeVisible();
    }
  } finally {
    await change(180);
  }
});
