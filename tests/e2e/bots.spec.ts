import { type Page, expect } from '@playwright/test';
import type { BotsResponse, Subset } from '../../src/shared/api.ts';
import { drawer, open, test } from './fixtures.ts';

const STATES = ['bots_ready', 'bots_failed', 'bots_waiting'] as const;
const box = (page: Page, key: string) => page.locator(`main [data-subset="${key}"]`);
const count = async (page: Page, key: string) =>
  Number(await box(page, key).getAttribute('data-count'));
/** The rows of the table, or the cards that stand for them on a phone. */
const rows = (page: Page) => page.locator('main [data-row-key]').filter({ visible: true });

const readBots = async (page: Page): Promise<BotsResponse> => {
  const answer = page.waitForResponse((response) => response.url().includes('/api/pages/bots'));
  await open(page, '/bots');
  return (await answer).json();
};

test('each box opens exactly what it counts', async ({ page }) => {
  await open(page, '/bots');
  for (const key of STATES) {
    const n = await count(page, key);
    expect(n, key).toBeGreaterThan(0);
    const answer = page.waitForResponse((response) =>
      response.url().includes(`/api/subset/${key}`)
    );
    await box(page, key).locator('xpath=ancestor::button[1]').click();
    const subset: Subset = await (await answer).json();
    await expect(drawer(page).getByRole('listitem')).toHaveCount(n);
    const links = drawer(page).locator('li a[data-row-main]');
    expect(await links.evaluateAll((all) => all.map((a) => a.getAttribute('href')))).toEqual(
      subset.items.map(({ url }) => url)
    );
    await page.keyboard.press('Escape');
    await expect(drawer(page)).toHaveCount(0);
  }
});

test('the three boxes add up to the robot updates of the overview', async ({ page }) => {
  await open(page, '/bots');
  let sum = 0;
  for (const key of STATES) sum += await count(page, key);
  await open(page, '/overview');
  expect(await count(page, 'bots')).toBe(sum);
});

test('a row for each repository, those with a failure first', async ({ page }) => {
  const { repos } = await readBots(page);
  await expect(rows(page)).toHaveCount(repos.length);
  const shown = await rows(page).evaluateAll((all) =>
    all.map((row) => row.getAttribute('data-row-key'))
  );
  expect(shown).toEqual(repos.map(({ repoId }) => repoId));
  const failing = repos.map(({ failed }) => failed.length > 0);
  expect(failing).toContain(true);
  expect(failing).toEqual([...failing].sort((a, b) => Number(b) - Number(a)));
  for (const [index, { name, ready, failed, waiting }] of repos.entries()) {
    const row = rows(page).nth(index);
    await expect(row).toContainText(name);
    const numbers = await row.locator('[data-state]').allTextContents();
    expect(numbers.map(Number), name).toEqual([ready.length, failed.length, waiting.length]);
  }
});

test('a row opens the drawer of its repository', async ({ page }) => {
  const { repos } = await readBots(page);
  const [first] = repos;
  await rows(page).first().click();
  await expect(drawer(page).getByRole('heading', { name: first!.name })).toBeVisible();
  const updates = first!.ready.length + first!.failed.length + first!.waiting.length;
  const section = drawer(page).locator('section li a[data-row-main]');
  await expect(section).toHaveCount(updates);
  await page.keyboard.press('Escape');
});

test('a row can be opened with the keyboard', async ({ page }) => {
  await open(page, '/bots');
  await rows(page).first().focus();
  await page.keyboard.press('Enter');
  await expect(drawer(page)).toBeVisible();
});

test('says why an update waits', async ({ page, say }) => {
  await open(page, '/bots');
  await expect(
    page.getByText(say('la CI n’a pas répondu, ou conflit', 'no answer from the CI, or a conflict'))
  ).toBeVisible();
});

test('without a source, says how to add one', async ({ page, say }) => {
  await open(page, 'http://real:8080/bots');
  await expect(
    page.getByText(say('Ajoute ta première source', 'Add your first source'))
  ).toBeVisible();
  await expect(page.locator('main [data-subset]')).toHaveCount(0);
});
