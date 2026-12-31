import { type Locator, type Page, expect } from '@playwright/test';
import type { Inbox, InboxResponse, Overview } from '../../src/shared/api.ts';
import type { Mark } from '../../src/shared/model.ts';
import { DEFAULT_SETTINGS } from '../../src/shared/settings.ts';
import { drawer, open, test as base } from './fixtures.ts';

/** `inbox` opens a list on the instance of this worker, and leaves my marks and choices as before. */
const test = base.extend<{ inbox: (list?: string) => Promise<void> }>({
  inbox: async ({ page }, use, { parallelIndex }) => {
    const origin = `http://inbox${parallelIndex}:8080`;
    const answers: Promise<Mark[]>[] = [];
    const chosen = new Set<string>();
    page.on('request', (request) => {
      if (request.method() === 'PATCH' && request.url().includes('/api/repos/')) {
        chosen.add(request.url());
      }
    });
    page.on('response', (response) => {
      if (!response.url().endsWith('/api/marks')) return;
      if (response.request().method() !== 'POST' || !response.ok()) return;
      answers.push(
        response.json().then(
          ({ previous }: { previous: Mark[] }) => previous,
          () => [] // the answer that a test made up
        )
      );
    });
    await use((list = 'todo') => open(page, `${origin}/inbox?list=${list}`));
    for (const marks of (await Promise.all(answers)).reverse()) {
      expect((await page.request.put(`${origin}/api/marks`, { data: { marks } })).ok()).toBe(true);
    }
    for (const url of chosen) {
      expect((await page.request.patch(url, { data: { follow: 'auto' } })).ok()).toBe(true);
    }
  },
});

type Say = (fr: string, en: string) => string;
const rows = (page: Page) => page.locator('main li:has([data-row-main])');
const title = (row: Locator) => row.locator('[data-row-main] .line-clamp-2').innerText();
const count = async (page: Page, list: string) =>
  Number(await page.locator(`[data-list="${list}"]`).innerText());
const inRow = (row: Locator, name: string) =>
  row.getByRole('button', { name: new RegExp(`^${name}`) });
const snoozeRow = (row: Locator, say: Say) => inRow(row, say('Reporter', 'Snooze'));
const seeRow = (row: Locator, say: Say) => inRow(row, say('Marquer vu', 'Mark as seen'));
const choice = (page: Page, name: string) => page.getByRole('menuitem', { name });
const undo = (page: Page, say: Say) =>
  page.getByRole('status').getByRole('button', { name: say('Annuler', 'Undo') });
const api = async <T>(page: Page, path: string): Promise<T> =>
  (
    await page.request.get(new URL(path, page.url()).href, { headers: { 'X-Background': '1' } })
  ).json();

test('four lists, each with as many rows as it says', async ({ page, inbox, say }) => {
  await inbox();
  const names = {
    todo: say('À traiter', 'Needs action'),
    waiting: say('J’attends', 'Waiting'),
    new: say('Du nouveau', 'New'),
    snoozed: say('Reportés', 'Snoozed'),
  };
  for (const [list, name] of Object.entries(names)) {
    await page.locator('main nav').getByRole('link', { name }).click();
    await expect(page).toHaveURL(new RegExp(`list=${list}`));
    await expect(page.getByRole('heading', { level: 2, name })).toBeVisible();
    const n = await count(page, list);
    expect(n, list).toBeGreaterThan(0);
    await expect(rows(page)).toHaveCount(n);
  }
  await page.reload();
  await expect(page.getByRole('heading', { level: 2, name: names.snoozed })).toBeVisible();
});

test('the space filters the lists, and stays from one to the next', async ({ page, inbox }) => {
  await inbox();
  const all = await count(page, 'todo');
  await page.getByRole('radio', { name: 'Work' }).click();
  await expect.poll(() => count(page, 'todo')).toBeLessThan(all);
  await page.locator('main nav').getByRole('link').nth(1).click();
  await expect(page).toHaveURL(/space=work.*list=waiting/);
  await expect(rows(page)).toHaveCount(await count(page, 'waiting'));
});

test('a snooze takes the row out and leaves the backlog alone, undoing puts it back', async ({
  page,
  inbox,
  say,
}) => {
  await inbox();
  const before = await api<Overview>(page, '/api/overview');
  const n = await count(page, 'todo');
  const snoozed = await count(page, 'snoozed');
  const first = await title(rows(page).first());
  await snoozeRow(rows(page).first(), say).click();
  await choice(page, say('Demain', 'Tomorrow')).click();
  await expect(rows(page)).toHaveCount(n - 1);
  expect(await count(page, 'todo')).toBe(n - 1);
  await expect.poll(() => count(page, 'snoozed')).toBe(snoozed + 1);

  await expect(undo(page, say)).toBeVisible();
  const after = await api<Overview>(page, '/api/overview');
  expect(after.boxes.todo.count).toBe(before.boxes.todo.count - 1);
  expect(after.boxes.tickets).toEqual(before.boxes.tickets);

  await undo(page, say).click();
  await expect(rows(page)).toHaveCount(n);
  expect(await title(rows(page).first())).toBe(first);
  expect(await count(page, 'snoozed')).toBe(snoozed);
  await expect(undo(page, say)).toHaveCount(0);
});

test('the overview and the navigation follow without a reload', async ({
  page,
  inbox,
  say,
  viewport,
}) => {
  await inbox();
  const n = await count(page, 'todo');
  await snoozeRow(rows(page).first(), say).click();
  await choice(page, say('Rien à faire', 'Nothing to do')).click();
  await expect(undo(page, say)).toBeVisible();
  if (viewport!.width < 1000) await page.locator('header button').first().click();
  const nav = page.getByRole('link', { name: /^Inbox/ });
  await expect(nav).toContainText(String(n - 1));
  await page.getByRole('link', { name: say('Vue d’ensemble', 'Overview') }).click();
  await expect(page.locator('main [data-subset="todo"]')).toHaveAttribute(
    'data-count',
    String(n - 1)
  );
  // Still there on the next page.
  await undo(page, say).click();
  await expect(page.locator('main [data-subset="todo"]')).toHaveAttribute('data-count', String(n));
});

test('three rows at once', async ({ page, inbox, say }) => {
  await inbox();
  const n = await count(page, 'todo');
  for (const i of [0, 2, 3]) await rows(page).nth(i).locator('label').click();
  await expect(page.getByText(say('3 sélectionnés', '3 selected'))).toBeVisible();
  const bar = page.locator('main li').first();
  await expect(bar.getByRole('checkbox')).toHaveJSProperty('indeterminate', true);
  await bar.getByRole('button', { name: say('Reporter', 'Snooze') }).click();
  await choice(page, say('Lundi', 'Monday')).click();
  await expect(rows(page)).toHaveCount(n - 3);
  await expect(page.getByText(say('Tout sélectionner', 'Select all'))).toBeVisible();
  await undo(page, say).click();
  await expect(rows(page)).toHaveCount(n);

  await bar.locator('label').click();
  await expect(page.getByText(say(`${n} sélectionnés`, `${n} selected`))).toBeVisible();
  await bar.locator('label').click();
  await expect(page.getByText(say('Tout sélectionner', 'Select all'))).toBeVisible();
});

test('two changes are undone one by one, in any order', async ({ page, inbox, say }) => {
  await inbox();
  const n = await count(page, 'todo');
  const names = [await title(rows(page).nth(0)), await title(rows(page).nth(1))];
  for (const left of [n - 1, n - 2]) {
    await snoozeRow(rows(page).first(), say).click();
    await choice(page, say('Demain', 'Tomorrow')).click();
    await expect(rows(page)).toHaveCount(left);
  }
  await expect(undo(page, say)).toHaveCount(2);
  await undo(page, say).first().click();
  await expect(rows(page)).toHaveCount(n - 1);
  expect(await title(rows(page).first())).toBe(names[0]);
  await undo(page, say).click();
  await expect(rows(page)).toHaveCount(n);
  expect(await title(rows(page).nth(1))).toBe(names[1]);
});

test('undo while the next change is in flight cannot revive the first change', async ({
  page,
  inbox,
  say,
}) => {
  await inbox('waiting');
  const first = rows(page).first();
  const name = await title(first);
  await seeRow(first, say).click();
  await expect(undo(page, say)).toBeVisible();
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route(/api\/marks/, async (route) => {
    if (route.request().method() === 'POST') await gate;
    await route.continue();
  });
  const row = rows(page).filter({ hasText: name });
  await snoozeRow(row, say).click();
  await choice(page, say('Demain', 'Tomorrow')).click();
  await expect(row).toHaveCount(0);
  await page.keyboard.press('Control+z');
  release();
  await expect(row).toContainText(say('À relancer', 'To nudge'));
  await expect(undo(page, say)).toHaveCount(0);
});

test('a refused undo keeps both overlapping changes available', async ({ page, inbox, say }) => {
  await inbox('waiting');
  await seeRow(rows(page).first(), say).click();
  await expect(undo(page, say)).toBeVisible();
  await snoozeRow(rows(page).last(), say).click();
  await choice(page, say('Demain', 'Tomorrow')).click();
  await expect(undo(page, say)).toHaveCount(2);
  await page.route(/api\/marks/, (route) => route.fulfill({ body: 'not JSON' }), { times: 1 });
  await undo(page, say).first().click();
  await expect(page.getByRole('alert')).toContainText(
    say('Annulation impossible', 'Could not undo')
  );
  await expect(undo(page, say)).toHaveCount(2);
});

test('an undo follows the language of the page', async ({ page, inbox, say, viewport }) => {
  await inbox('new');
  await seeRow(rows(page).first(), say).click();
  await expect(undo(page, say)).toBeVisible();
  if (viewport!.width < 1000) await page.locator('header button').first().click();
  await page.getByRole('link', { name: say('Réglages', 'Settings') }).click();
  const general = { weeks: 12, language: say('en', 'fr') };
  await page.route(/api\/settings/, (route) =>
    route.fulfill({ json: { ...DEFAULT_SETTINGS, general } })
  );
  await page.getByRole('combobox').first().selectOption(say('en', 'fr'));
  await expect(page.getByRole('status')).toContainText(
    say('1 ticket marked as seen', '1 ticket marqué vu')
  );
});

test('a snooze says what was on screen when I clicked, not when its menu opened', async ({
  page,
  inbox,
  say,
}) => {
  await page.clock.install();
  await inbox();
  let shown: Inbox['todo'][number] | undefined;
  let clock = 0;
  await page.route(/api\/inbox/, async (route) => {
    const response = await route.fetch();
    const body: InboxResponse = await response.json();
    const first = body.todo[0]!;
    first.eventAt += 1;
    // The read that follows the click is not the one I clicked on.
    if (!shown) [shown, clock] = [first, body.context.now];
    await route.fulfill({ response, json: body });
  });
  await snoozeRow(rows(page).first(), say).click();
  await expect(choice(page, say('Demain', 'Tomorrow'))).toBeVisible();
  const refreshed = page.waitForResponse(/api\/inbox/);
  await page.clock.fastForward(61_000);
  await refreshed;
  // Nothing on screen shows these dates: give the answer the time to be rendered.
  await page.clock.runFor(1_000);
  const sent = page.waitForRequest(/api\/marks/);
  await choice(page, say('Demain', 'Tomorrow')).click();
  expect((await sent).postDataJSON()).toMatchObject({
    items: [{ id: shown!.id, eventAt: shown!.eventAt }],
    shownAt: clock,
  });
  // Only an answered change is one the fixture can undo: the other tests share this instance.
  await expect(undo(page, say)).toBeVisible();
});

test('only what is new or waiting can be marked as seen', async ({ page, inbox, say }) => {
  await inbox();
  await expect(snoozeRow(rows(page).first(), say)).toBeVisible();
  await expect(seeRow(rows(page).first(), say)).toHaveCount(0);
  await rows(page).first().locator('label').click();
  await expect(page.getByRole('button', { name: say('Marquer vu', 'Mark as seen') })).toHaveCount(
    0
  );

  await inbox('new');
  const n = await count(page, 'new');
  await seeRow(rows(page).first(), say).click();
  await expect(rows(page)).toHaveCount(n - 1);
  await undo(page, say).click();
  await expect(rows(page)).toHaveCount(n);
});

test('what is closed cannot be snoozed', async ({ page, inbox, say }) => {
  await inbox('new');
  const closed = rows(page)
    .filter({ hasText: say('Fusionné', 'Merged') })
    .first();
  await expect(seeRow(closed, say)).toBeVisible();
  await expect(snoozeRow(closed, say)).toHaveCount(0);
  await closed.locator('label').click();
  const bar = page.locator('main li').first();
  await expect(bar.getByRole('button', { name: say('Reporter', 'Snooze') })).toBeDisabled();
  // With an open one, the menu says that only that one will be.
  await rows(page)
    .filter({ has: page.locator('[aria-haspopup="menu"]') })
    .first()
    .locator('label')
    .click();
  await bar.getByRole('button', { name: say('Reporter', 'Snooze') }).click();
  await expect(page.getByRole('menu')).toContainText(say('1 sur 2', '1 of 2'));
});

test('the longest wait comes first, and seeing it starts the wait again', async ({
  page,
  inbox,
  say,
}) => {
  await inbox('waiting');
  const { waiting } = await api<Inbox>(page, '/api/inbox');
  expect(waiting[0]!.since).toBe(Math.min(...waiting.map(({ since }) => since)));
  const first = await title(rows(page).first());
  expect(first).toBe(waiting[0]!.title);
  await expect(rows(page).first()).toContainText(say('À relancer', 'To nudge'));
  await seeRow(rows(page).first(), say).click();
  await expect.poll(() => title(rows(page).last())).toBe(first);
  await expect(rows(page)).toHaveCount(waiting.length);
  await expect(undo(page, say)).toBeVisible();
});

test('a snoozed row can be put back at once', async ({ page, inbox, say }) => {
  await inbox('snoozed');
  const n = await count(page, 'snoozed');
  const wake = say('Remettre maintenant', 'Put back now');
  await inRow(rows(page).first(), wake).click();
  await expect.poll(() => count(page, 'snoozed')).toBe(n - 1);
  await undo(page, say).click();
  await expect(rows(page)).toHaveCount(n);
});

test('a snooze that ended says so, with its date', async ({ page, inbox, say }) => {
  await inbox('new');
  const back = rows(page).filter({ hasText: say('Report terminé', 'Snooze ended') });
  await expect(back).toHaveCount(1);
  await expect(back).toContainText(/2 (heures|hours)/);
});

const hideRow = async (page: Page, say: Say) => {
  await snoozeRow(rows(page).first(), say).click();
  await choice(page, say('Ne plus montrer ce ticket', 'Hide this ticket')).click();
};

test('a ticket I hide is gone until I show it again', async ({ page, inbox, say }) => {
  await inbox();
  const n = await count(page, 'todo');
  const tab = page.locator('[data-list="hidden"]');
  await expect(tab).toHaveCount(0);
  const first = await title(rows(page).first());

  await hideRow(page, say);
  await expect(rows(page)).toHaveCount(n - 1);
  await expect(tab).toHaveText('1');
  await undo(page, say).click();
  await expect(rows(page)).toHaveCount(n);
  await expect(tab).toHaveCount(0);

  await hideRow(page, say);
  await page
    .locator('main nav')
    .getByRole('link', { name: say('Masqués', 'Hidden') })
    .click();
  await expect(rows(page)).toHaveCount(1);
  expect(await title(rows(page).first())).toBe(first);
  // Five lists now, and each still shows whole on a phone.
  for (const link of await page.locator('main nav a').all()) {
    await expect(link).toBeInViewport({ ratio: 1 });
  }
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  ).toBeLessThanOrEqual(0);

  await inRow(rows(page).first(), say('Montrer à nouveau', 'Show again')).click();
  await expect(rows(page)).toHaveCount(0);
  // The tab stays while I am on its list.
  await expect(tab).toHaveText('0');
  await page.locator('main nav').getByRole('link').first().click();
  await expect(rows(page)).toHaveCount(n);
  await expect(tab).toHaveCount(0);
});

test('a selection is hidden at once, and shown again the same way', async ({
  page,
  inbox,
  say,
}) => {
  await inbox();
  const n = await count(page, 'todo');
  for (const i of [0, 1]) await rows(page).nth(i).locator('label').click();
  const bar = page.locator('main li').first();
  await bar.getByRole('button', { name: say('Reporter', 'Snooze') }).click();
  // Several tickets may be of several repositories: none is named.
  await expect(choice(page, say('ce dépôt', 'this repository'))).toHaveCount(0);
  await choice(page, say('Ne plus montrer ces tickets', 'Hide these tickets')).click();
  await expect(rows(page)).toHaveCount(n - 2);

  await page
    .locator('main nav')
    .getByRole('link', { name: say('Masqués', 'Hidden') })
    .click();
  await expect(rows(page)).toHaveCount(2);
  await bar.locator('label').click();
  await bar.getByRole('button', { name: say('Montrer à nouveau', 'Show again') }).click();
  await expect(rows(page)).toHaveCount(0);
});

test('a repository I hide leaves with its tickets, and undoing brings it back', async ({
  page,
  inbox,
  say,
}) => {
  await inbox();
  const n = await count(page, 'todo');
  const { todo } = await api<Inbox>(page, '/api/inbox');
  const { repoId, repo } = todo[0]!;
  const gone = todo.filter((row) => row.repoId === repoId).length;

  await snoozeRow(rows(page).first(), say).click();
  const hide = choice(page, say('Ne plus montrer ce dépôt', 'Hide this repository'));
  await expect(hide).toContainText(repo);
  await hide.click();
  await expect(rows(page)).toHaveCount(n - gone);
  await expect(page.getByRole('status').filter({ hasText: repo })).toContainText(
    say('Réglages > Dépôts', 'Settings > Repositories')
  );
  await undo(page, say).click();
  await expect(rows(page)).toHaveCount(n);
  await expect(undo(page, say)).toHaveCount(0);
});

test('a date of my choice, never in the past', async ({ page, inbox, say }) => {
  await inbox();
  const n = await count(page, 'todo');
  await snoozeRow(rows(page).first(), say).click();
  await choice(page, say('Choisir une date…', 'Pick a date…')).click();
  const field = drawer(page).getByLabel(say('Date de retour', 'Back on'));
  await expect(field).toBeFocused();
  const day = (days: number) => {
    const date = new Date(Date.now() + days * 86_400_000);
    return date.toISOString().slice(0, 10);
  };
  expect((await field.getAttribute('min'))! > day(0)).toBe(true);
  await field.fill(day(-3));
  await page.keyboard.press('Enter');
  await expect(drawer(page)).toContainText(say('à partir de demain', 'from tomorrow on'));
  await field.fill(day(5));
  await page.keyboard.press('Enter');
  await expect(drawer(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(n - 1);
  await expect(rows(page).first().locator('[data-row-main]')).toBeFocused();
});

test.describe('across midnight in Paris', () => {
  test.use({ timezoneId: 'Europe/Paris' });

  test('tomorrow advances overnight and still means 8 AM after the clocks change', async ({
    page,
    inbox,
    say,
  }) => {
    await page.clock.install({ time: new Date('2027-03-26T22:59:30Z') });
    await inbox();
    await snoozeRow(rows(page).first(), say).click();
    const tomorrow = choice(page, say('Demain', 'Tomorrow'));
    await expect(tomorrow).toContainText('27');
    await page.clock.fastForward(40_000);
    await expect(tomorrow).toContainText('28');
    await page.route(/api\/marks/, (route) => route.fulfill({ json: { previous: [] } }));
    const request = page.waitForRequest(/api\/marks/);
    await tomorrow.click();
    expect((await request).postDataJSON().until).toBe(Date.UTC(2027, 2, 28, 6));
  });

  test('the open date picker advances its minimum', async ({ page, inbox, say }) => {
    await page.clock.install({ time: new Date('2027-03-26T22:59:30Z') });
    await inbox();
    await snoozeRow(rows(page).first(), say).click();
    await choice(page, say('Choisir une date…', 'Pick a date…')).click();
    const field = drawer(page).getByLabel(say('Date de retour', 'Back on'));
    await expect(field).toHaveAttribute('min', '2027-03-27');
    await page.clock.fastForward(40_000);
    await expect(field).toHaveAttribute('min', '2027-03-28');
  });
});

test('everything works from the keyboard', async ({ page, inbox, say }) => {
  await inbox();
  const n = await count(page, 'todo');
  const second = await title(rows(page).nth(1));
  await snoozeRow(rows(page).first(), say).focus();
  await page.keyboard.press('Enter');
  await expect(choice(page, say('Demain', 'Tomorrow'))).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(rows(page)).toHaveCount(n - 1);
  // The next row takes the place, and the focus.
  await expect(rows(page).first().locator('[data-row-main]')).toBeFocused();
  expect(await title(rows(page).first())).toBe(second);

  await expect(undo(page, say)).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(rows(page)).toHaveCount(n);
  await expect(undo(page, say)).toHaveCount(0);

  await rows(page).first().getByRole('checkbox').focus();
  await page.keyboard.press('Space');
  await expect(page.getByText(say('1 sélectionné', '1 selected'))).toBeVisible();
  await page.locator('main li').first().getByRole('button').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(rows(page)).toHaveCount(n - 1);
  await undo(page, say).focus();
  await page.keyboard.press('Enter');
  await expect(rows(page)).toHaveCount(n);
});

test('the focus never leaves what I have reached since', async ({ page, inbox, say }) => {
  // As on a slow machine: the row that takes the place asks for the focus long after the change.
  await page.addInitScript(() => {
    const next = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (run) => next(() => setTimeout(() => next(run), 500));
  });
  await inbox('new');
  await seeRow(rows(page).first(), say).click();
  await undo(page, say).focus();
  await page.waitForTimeout(1_200);
  await expect(undo(page, say)).toBeFocused();

  await seeRow(rows(page).first(), say).click();
  const reached = rows(page).nth(2).locator('[data-row-main]');
  await expect(undo(page, say)).toHaveCount(2);
  await reached.focus();
  await page.waitForTimeout(1_200);
  await expect(reached).toBeFocused();
});

test('undoing stays on offer, for longer while I am on it', async ({ page, inbox, say }) => {
  await page.clock.install();
  await inbox('new');
  await seeRow(rows(page).first(), say).click();
  await expect(undo(page, say)).toBeVisible();
  await page.clock.runFor(10_000);
  await expect(undo(page, say)).toBeVisible();
  await undo(page, say).focus();
  await page.clock.runFor(30_000);
  await expect(undo(page, say)).toBeVisible();
  await rows(page).first().locator('[data-row-main]').focus();
  await page.clock.runFor(3_000);
  await expect(undo(page, say)).toHaveCount(0);
});

test('a refused change puts the row back, and says so', async ({ page, inbox, say }) => {
  await inbox();
  const n = await count(page, 'todo');
  let answer = () => {};
  const asked = new Promise<void>((resolve) => (answer = resolve));
  // Not a status of error: the browser itself would write it in the console.
  await page.route(/api\/marks/, async (route) => {
    await asked;
    await route.fulfill({ body: 'not JSON' });
  });
  await snoozeRow(rows(page).first(), say).click();
  await choice(page, say('Demain', 'Tomorrow')).click();
  // Gone before the server says anything.
  await expect(rows(page)).toHaveCount(n - 1);
  answer();
  await expect(rows(page)).toHaveCount(n);
  await expect(page.getByRole('alert')).toContainText(
    say('Changement non enregistré', 'Change not saved')
  );
  await expect(undo(page, say)).toHaveCount(0);
});

test('a refresh keeps the selection and the place, without what left', async ({
  page,
  inbox,
  say,
}) => {
  const sent: string[] = [];
  page.on('request', (request) => {
    if (/api\/(inbox|marks)/.test(request.url())) {
      sent.push(`${request.method()} ${request.headers()['x-background'] ?? '-'}`);
    }
  });
  await page.clock.install();
  await inbox();
  const n = await count(page, 'todo');
  // The last one first: at its end, the page would move as it gets shorter.
  for (const i of [n - 1, 1]) await rows(page).nth(i).locator('label').click();
  const gone = await title(rows(page).nth(n - 1));
  const top = async () => (await rows(page).nth(1).boundingBox())!.y;
  const place = await top();
  await page.route(/api\/inbox/, async (route) => {
    const response = await route.fetch();
    const lists = (await response.json()) as Inbox;
    const todo = lists.todo.filter((row) => row.title !== gone);
    await route.fulfill({ response, json: { ...lists, todo } });
  });
  await page.clock.fastForward(61_000);
  await expect(rows(page)).toHaveCount(n - 1);
  await expect(page.getByText(say('1 sélectionné', '1 selected'))).toBeVisible();
  expect(Math.abs((await top()) - place)).toBeLessThan(2);
  expect(sent).toEqual(['GET -', 'GET 1']);

  const selected = await title(rows(page).nth(1));
  const lists = await api<Inbox>(page, '/api/inbox');
  const chosen = lists.todo.find((item) => item.title === selected)!;
  const post = page.waitForRequest(/api\/marks/);
  const bar = page.locator('main li').first();
  await bar.getByRole('button', { name: say('Reporter', 'Snooze') }).click();
  await choice(page, say('Demain', 'Tomorrow')).click();
  expect((await post).postDataJSON().items).toEqual([{ id: chosen.id, eventAt: chosen.eventAt }]);
  await expect.poll(() => sent[2]).toBe('POST -');
  await expect(undo(page, say)).toBeVisible();
});

test('every number of the grid opens exactly what it counts', async ({ page, inbox, say }) => {
  await inbox();
  const lists = await api<Inbox>(page, '/api/inbox');
  const { now } = await api<Overview>(page, '/api/overview');
  const bounds = { lt_1d: [0, 1], d1_7: [1, 7], w1_2: [7, 14], gt_2w: [14, Infinity] } as const;
  const cells = page.locator('[data-cell]');
  await expect(cells).toHaveCount(12);
  let total = 0;
  for (const cell of await cells.all()) {
    const n = Number(await cell.getAttribute('data-count'));
    await expect(cell).toHaveText(String(n));
    const key = await cell.getAttribute('data-cell');
    const [list, age] = key!.split(':') as [keyof Inbox, keyof typeof bounds];
    const [from, to] = bounds[age];
    const expected = lists[list].filter(({ since }) => {
      const days = (now - since) / 86_400_000;
      return from <= days && days < to;
    });
    expect(expected, key!).toHaveLength(n);
    total += n;
    await cell.click();
    await expect(drawer(page).getByRole('listitem')).toHaveCount(n);
    const urls = await drawer(page)
      .locator('li a[data-row-main]')
      .evaluateAll((links) => links.map((link) => link.getAttribute('href')));
    expect(urls, key!).toEqual(expected.map((row) => row.url));
    if (n === 0)
      await expect(drawer(page).getByText(say('Rien ici', 'Nothing here'))).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(drawer(page)).toHaveCount(0);
  }
  expect(total).toBe(
    (await count(page, 'todo')) + (await count(page, 'waiting')) + (await count(page, 'new'))
  );
});

test('a row opens the forge in a new tab', async ({ page, inbox }) => {
  await inbox('waiting');
  expect(await rows(page).count()).toBeGreaterThan(0);
  for (const link of await page.locator('main [data-row-main]').all()) {
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  }
});

test('an empty list has words of its own', async ({ page, say }) => {
  await open(page, 'http://empty:8080/inbox');
  await expect(page.getByText(say('Tout est traité', 'All done'))).toBeVisible();
  // Not a promise, while a source is late.
  await page.route(/api\/inbox/, async (route) => {
    const response = await route.fetch();
    const { context } = await response.json();
    const json = { context, todo: [], waiting: [], new: [], snoozed: [], hidden: [] };
    await route.fulfill({ response, json });
  });
  await open(page, 'http://late:8080/inbox');
  await expect(page.getByText(say('Aucune demande connue', 'No known request'))).toBeVisible();
  await open(page, 'http://late:8080/inbox?list=snoozed');
  await expect(page.getByText(say('Rien de reporté', 'Nothing snoozed'))).toBeVisible();
});

test('without a source, no list and no promise', async ({ page, say }) => {
  await open(page, 'http://real:8080/inbox');
  await expect(
    page.getByText(say('Ajoute ta première source', 'Add your first source'))
  ).toBeVisible();
  await expect(page.locator('[data-list]')).toHaveCount(0);
});

test('nothing scrolls sideways, and a finger reaches every control', async ({ page, inbox }) => {
  for (const list of ['todo', 'waiting', 'new', 'snoozed']) {
    await inbox(list);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    ).toBeLessThanOrEqual(0);
    for (const tab of await page.locator('main nav a').all()) {
      await expect(tab, list).toBeInViewport({ ratio: 1 });
    }
    const small = await rows(page).evaluateAll((all) =>
      all
        .flatMap((row) => [...row.querySelectorAll('button, label')])
        .map((control) => control.getBoundingClientRect())
        .filter(({ width, height }) => width < 24 || height < 24)
        .map(({ width, height }) => `${width}x${height}`)
    );
    expect(small, list).toEqual([]);
    const widths = await rows(page).evaluateAll((all) =>
      all.map((row) => row.querySelector('[data-row-main]')!.parentElement!.clientWidth)
    );
    expect(Math.min(...widths), list).toBeGreaterThan(150);
    // Nothing of the selection bar lies over the rest of it, and the grid shows whole.
    await rows(page).first().locator('label').click();
    const cut = await page.evaluate(() =>
      [...document.querySelectorAll('main li:first-child > *, main div:has(> table)')]
        .filter((element) => element.scrollWidth > element.clientWidth + 1)
        .map((element) => element.outerHTML.slice(0, 120))
    );
    expect(cut, list).toEqual([]);
  }
});
