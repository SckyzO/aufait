import { type Page, expect } from '@playwright/test';
import { DEFAULT_SETTINGS, OVERVIEW_BLOCKS, type Settings } from '../../src/shared/settings.ts';
import { open, test } from './fixtures.ts';
import { PASSWORD } from './setup.ts';

type Say = (fr: string, en: string) => string;

/** An instance of this worker alone, since what these tests choose is saved. */
const own = (index: number) => `http://inbox${index}:8080`;
const save = async (page: Page, address: string, data: object) =>
  expect((await page.request.patch(`${address}/api/settings`, { data })).ok()).toBe(true);
const restore = (page: Page, address: string) =>
  save(page, address, {
    general: DEFAULT_SETTINGS.general,
    rules: DEFAULT_SETTINGS.rules,
    overview: DEFAULT_SETTINGS.overview,
  });

const box = (page: Page, key: string) => page.locator(`main [data-subset="${key}"]`).first();
const countOf = async (page: Page, key: string) =>
  Number(await box(page, key).getAttribute('data-count'));

/** By the links of the page, so that nothing is loaded again. */
async function follow(page: Page, width: number, name: string | RegExp) {
  if (width < 1000) await page.locator('header button').first().click();
  // Not a tab of the settings, which can bear the same name.
  await page
    .getByRole('navigation', { name: /^(Navigation principale|Main navigation)$/ })
    .getByRole('link', { name })
    .click();
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
}

const nudgeField = (page: Page, say: Say) =>
  page.getByRole('spinbutton', { name: say('Relance conseillée', 'Worth a nudge') });

test('the delay of a nudge is the one I chose, in the figures and in the words', async ({
  page,
  say,
  viewport,
}, testInfo) => {
  const address = own(testInfo.parallelIndex);
  const described = (days: number) =>
    page.getByText(
      say(`Relance conseillée après ${days} jours.`, `Worth a nudge after ${days} days.`)
    );
  const overview = say('Vue d’ensemble', 'Overview');
  try {
    await open(page, `${address}/overview`);
    const before = await countOf(page, 'nudge');
    await follow(page, viewport!.width, /^Inbox/);
    await page.getByRole('link', { name: /^(J’attends|Waiting)/ }).click();
    await expect(described(14)).toBeVisible();

    await follow(page, viewport!.width, say('Réglages', 'Settings'));
    await page.getByRole('link', { name: say('Règles', 'Rules') }).click();
    await expect(nudgeField(page, say)).toHaveValue('14');
    const saved = page.waitForResponse((r) => r.request().method() === 'PATCH');
    await nudgeField(page, say).fill('7');
    await nudgeField(page, say).press('Enter');
    await saved;

    await follow(page, viewport!.width, overview);
    await expect.poll(() => countOf(page, 'nudge')).toBeGreaterThan(before);
    await follow(page, viewport!.width, /^Inbox/);
    await page.getByRole('link', { name: /^(J’attends|Waiting)/ }).click();
    await expect(described(7)).toBeVisible();
  } finally {
    await restore(page, address);
  }
});

test('a threshold is saved once typed, and a refused one says why', async ({
  page,
  say,
}, testInfo) => {
  const address = own(testInfo.parallelIndex);
  const sent: unknown[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PATCH') sent.push(request.postDataJSON());
  });
  try {
    await open(page, `${address}/settings/rules`);
    const field = nudgeField(page, say);
    const refusal = say(
      'Saisis un nombre entier de jours, de 1 à 365.',
      'Enter a whole number of days, from 1 to 365.'
    );
    for (const value of ['0', '366', '1.5', '']) {
      await field.fill(value);
      await field.blur();
      await expect(field, value).toHaveAttribute('aria-invalid', 'true');
      await expect(field, value).toHaveAccessibleDescription(new RegExp(refusal));
    }
    expect(sent).toEqual([]);

    await field.pressSequentially('30');
    expect(sent).toEqual([]);
    await field.blur();
    await expect(field).not.toHaveAttribute('aria-invalid', 'true');
    await expect.poll(() => sent).toEqual([{ rules: { nudgeDays: 30 } }]);
    await page.reload();
    await expect(field).toHaveValue('30');

    // A refused value left in its field goes away with the reset.
    await field.fill('0');
    await field.blur();
    const section = say('Délais', 'Delays');
    await page
      .getByRole('button', {
        name: say(`Rétablir les défauts : ${section}`, `Reset to defaults: ${section}`),
      })
      .click();
    await expect(field).toHaveValue('14');
    await expect(field).not.toHaveAttribute('aria-invalid', 'true');
  } finally {
    await restore(page, address);
  }
});

test('an account named as a robot leaves the inbox for the robots, and comes back', async ({
  page,
  say,
  viewport,
}, testInfo) => {
  const address = own(testInfo.parallelIndex);
  const inbox = async () =>
    (await (await page.request.get(`${address}/api/inbox`)).json()) as {
      todo: { type: string; author: string }[];
    };
  try {
    const { todo } = await inbox();
    const { author } = todo.find(({ type }) => type === 'pr')!;
    await open(page, `${address}/overview`);
    const needed = await countOf(page, 'todo');
    const robots = await countOf(page, 'bots');

    const change = async (act: () => Promise<void>) => {
      await follow(page, viewport!.width, say('Réglages', 'Settings'));
      await page.getByRole('link', { name: say('Règles', 'Rules') }).click();
      const saved = page.waitForResponse((r) => r.request().method() === 'PATCH');
      await act();
      await saved;
      await follow(page, viewport!.width, say('Vue d’ensemble', 'Overview'));
    };
    await change(async () => {
      const names = page.getByRole('textbox', {
        name: say('Comptes robots', 'Bot accounts'),
      });
      await names.fill(author);
      await names.press('Enter');
    });
    await expect.poll(() => countOf(page, 'todo')).toBeLessThan(needed);
    await expect.poll(() => countOf(page, 'bots')).toBeGreaterThan(robots);
    expect((await inbox()).todo.filter((row) => row.author === author)).toEqual([]);

    await change(() =>
      page.getByRole('button', { name: new RegExp(`(Retirer|Remove).*${author}`) }).click()
    );
    await expect.poll(() => countOf(page, 'todo')).toBe(needed);
    await expect.poll(() => countOf(page, 'bots')).toBe(robots);
  } finally {
    await restore(page, address);
  }
});

test('a review asked of my team becomes mine', async ({ page, say }, testInfo) => {
  const address = own(testInfo.parallelIndex);
  try {
    await open(page, `${address}/settings/rules`);
    const toggle = page.getByRole('switch', {
      name: say(
        'Une revue demandée à mon équipe est pour moi',
        'A review asked of my team is asked of me'
      ),
    });
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect
      .poll(async () => {
        const settings = await page.request.get(`${address}/api/settings`);
        return ((await settings.json()) as Settings).rules.teamReviews;
      })
      .toBe(true);
  } finally {
    await restore(page, address);
  }
});

test('the look of the boxes is the same setting as the "Display" button', async ({
  page,
  say,
}, testInfo) => {
  const address = own(testInfo.parallelIndex);
  try {
    await open(page, `${address}/settings/overview`);
    await page.getByRole('radio', { name: say('Anneaux', 'Rings') }).click();
    await expect(page.getByRole('radio', { name: say('Anneaux', 'Rings') })).toBeChecked();
    await open(page, `${address}/overview`);
    await expect(page.locator('main [data-box-drawing] circle').first()).toBeVisible();
    await page.getByRole('button', { name: say('Affichage', 'Display') }).click();
    await expect(page.getByRole('radio', { name: say('Anneaux', 'Rings') })).toBeChecked();
  } finally {
    await restore(page, address);
  }
});

test('a box and a block unchecked leave the overview, until the reset', async ({
  page,
  say,
}, testInfo) => {
  const address = own(testInfo.parallelIndex);
  try {
    await open(page, `${address}/settings/overview`);
    const checks = page.getByRole('checkbox');
    await expect(checks).toHaveCount(OVERVIEW_BLOCKS.length);
    const bots = page.getByRole('checkbox', { name: say('PR de robots', 'Bot PRs') });
    const map = page.getByRole('checkbox', {
      name: say('État des dépôts', 'State of the repositories'),
    });
    // The box of a checkbox of cosmos is not the input: its words are what is pointed at.
    await page.locator('label').filter({ has: bots }).click();
    await page.locator('label').filter({ has: map }).click();
    await expect(bots).not.toBeChecked();
    await expect(map).not.toBeChecked();

    await open(page, `${address}/overview`);
    await expect(box(page, 'todo')).toBeVisible();
    await expect(page.locator('main [data-subset="bots"]')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /à regarder sur|to look at/ })).toHaveCount(0);

    await open(page, `${address}/settings/overview`);
    await page
      .getByRole('button', {
        name: say('Rétablir les défauts : Ce qui est affiché', 'Reset to defaults: What is shown'),
      })
      .click();
    await expect(bots).toBeChecked();
    await expect(map).toBeChecked();
  } finally {
    await restore(page, address);
  }
});

// What only one block says, whatever its figures.
const BLOCKS = {
  todo_list: ['Les demandes des autres d’abord', 'Requests from others first'],
  flow: ['Issues et PR ouvertes et fermées par semaine', 'Issues and PRs opened and closed'],
  map: ['Une marque par dépôt', 'One mark per repository'],
  next: ['En plus des dépôts de la liste', 'Besides the repositories'],
  stock_repo: ['Issues et PR ouvertes, hors robots', 'Open issues and PRs, without bots'],
  stock_age: ['Issues et PR ouvertes, selon', 'Open issues and PRs, by'],
} as const;
const ROWS = [
  ['todo_list', 'flow'],
  ['map', 'next'],
  ['stock_repo', 'stock_age'],
] as const;
const WIDTHS = [390, 768, 1440];

/** Every row of blocks and of boxes takes the whole width, and they follow each other evenly. */
async function expectNoHole(page: Page, where: string) {
  const { width, rows, lines } = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('main [data-overview-row]')].map((row) => {
      const own = row.getBoundingClientRect();
      return {
        width: own.width,
        top: own.top,
        bottom: own.bottom,
        children: [...row.children].map((child) => child.getBoundingClientRect().toJSON()),
      };
    });
    const lines: Record<number, DOMRect[]> = {};
    for (const card of document.querySelectorAll('main button:has([data-box-drawing])')) {
      const rect = card.getBoundingClientRect();
      (lines[Math.round(rect.top)] ??= []).push(rect.toJSON());
    }
    const width = rows[0]?.width ?? 0;
    return { width, rows, lines: Object.values(lines) };
  });
  // From the left edge of the first to the right edge of the last.
  const span = (all: DOMRect[]) =>
    Math.max(...all.map(({ right }) => right)) - Math.min(...all.map(({ left }) => left));
  for (const row of rows) {
    expect(span(row.children), `${where}: a row`).toBeCloseTo(row.width, 0);
  }
  for (let i = 1; i < rows.length; i++) {
    expect(rows[i]!.top - rows[i - 1]!.bottom, `${where}: between rows`).toBeCloseTo(24, 0);
  }
  for (const line of lines) {
    expect(span(line), `${where}: a line of boxes`).toBeCloseTo(width || span(lines[0]!), 0);
  }
}

test('a hidden block leaves no hole, in any row and at any width', async ({
  page,
  say,
  viewport,
}, testInfo) => {
  test.skip(viewport!.width < 1000, 'one browser for each language goes through every width');
  test.setTimeout(180_000);
  const address = own(testInfo.parallelIndex);
  try {
    for (const [first, second] of ROWS) {
      for (const hidden of [[first], [second], [first, second]]) {
        await save(page, address, { overview: { hidden } });
        await open(page, `${address}/overview`);
        for (const [block, [fr, en]] of Object.entries(BLOCKS)) {
          const shown = hidden.some((one) => one === block) ? 0 : 1;
          await expect(page.getByText(say(fr, en)), block).toHaveCount(shown);
        }
        await expect(page.locator('main [data-overview-row]')).toHaveCount(
          hidden.length === 2 ? 2 : 3
        );
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 900 });
          await expectNoHole(page, `without ${hidden.join(' and ')} at ${width}`);
        }
        await page.setViewportSize(viewport!);
      }
    }
  } finally {
    await restore(page, address);
  }
});

test('the boxes that stay share the width, in the three looks', async ({
  page,
  viewport,
}, testInfo) => {
  test.skip(viewport!.width < 1000, 'the words of the boxes are not what is measured');
  test.setTimeout(180_000);
  const address = own(testInfo.parallelIndex);
  const boxes = OVERVIEW_BLOCKS.slice(0, 6);
  try {
    for (const look of ['charts', 'bars', 'rings']) {
      for (let count = 1; count < boxes.length; count++) {
        const hidden = boxes.slice(count);
        await save(page, address, { overview: { boxes: look, hidden } });
        await open(page, `${address}/overview`);
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 900 });
          await expect(page.locator('main button:has([data-box-drawing])')).toHaveCount(count);
          await expectNoHole(page, `${look}, ${count} boxes at ${width}`);
        }
        await page.setViewportSize(viewport!);
      }
    }
  } finally {
    await restore(page, address);
  }
});

test('with everything hidden, a sentence leads back to the setting', async ({
  page,
  say,
}, testInfo) => {
  const address = own(testInfo.parallelIndex);
  try {
    await save(page, address, { overview: { hidden: OVERVIEW_BLOCKS } });
    await open(page, `${address}/overview`);
    await expect(page.locator('main [data-subset]')).toHaveCount(0);
    await expect(page.getByText(say('Tout est masqué', 'Everything is hidden'))).toBeVisible();
    await page
      .getByRole('link', { name: say('Choisir quoi afficher', 'Choose what to show') })
      .click();
    await expect(page).toHaveURL(/\/settings\/overview$/);
  } finally {
    await restore(page, address);
  }
});

test('the home page I chose is where the root, a lost address and the logo lead', async ({
  page,
  say,
  viewport,
}, testInfo) => {
  const address = own(testInfo.parallelIndex);
  try {
    await open(page, `${address}/settings`);
    const saved = page.waitForResponse((r) => r.request().method() === 'PATCH');
    await page
      .getByRole('combobox', { name: say('Page d’accueil', 'Home page') })
      .selectOption('inbox');
    await saved;
    for (const lost of ['/', '/nowhere']) {
      await open(page, `${address}${lost}?weeks=4`);
      await expect(page).toHaveURL(/\/inbox\?weeks=4$/);
    }
    await open(page, `${address}/settings`);
    if (viewport!.width < 1000) await page.locator('header button').first().click();
    await page.getByRole('link', { name: 'aufait' }).first().click();
    await expect(page).toHaveURL(/\/inbox$/);
  } finally {
    await restore(page, address);
  }
});

const changeHome = async (page: Page, home: Settings['general']['home']) => {
  const status = await page.evaluate(async (home) => {
    const answer = await fetch('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ general: { home } }),
    });
    return answer.status;
  }, home);
  expect(status).toBe(200);
};

test('each of the other pages can be the home page', async ({ page, say }, testInfo) => {
  const address = own(testInfo.parallelIndex);
  try {
    await open(page, `${address}/settings`);
    const field = page.getByRole('combobox', { name: say('Page d’accueil', 'Home page') });
    await expect(field.getByRole('option')).toHaveText([
      say('Vue d’ensemble', 'Overview'),
      'Inbox',
      say('Dépôts', 'Repositories'),
      say('Stock', 'Backlog'),
      say('Robots', 'Bots'),
    ]);
    for (const [home, path] of [
      ['repos', '/repos'],
      ['stock', '/repos/stock'],
      ['bots', '/bots'],
    ] as const) {
      await save(page, address, { general: { home } });
      await open(page, `${address}/`);
      await expect(page).toHaveURL(`${address}${path}`);
    }
  } finally {
    await restore(page, address);
  }
});

test('the map says the delay after which a repository is to be watched', async ({
  page,
  say,
}, testInfo) => {
  const address = own(testInfo.parallelIndex);
  const idle = (days: number) =>
    page.getByRole('cell', {
      name: new RegExp(say(`sans activité depuis ${days} jours`, `idle for ${days} days`)),
    });
  const asTable = async () => {
    await open(page, `${address}/overview`);
    await page
      .getByRole('radio', { name: say('Tableau', 'Table') })
      .nth(1)
      .click();
  };
  try {
    await asTable();
    await expect(idle(90).first()).toBeVisible();
    await save(page, address, { rules: { watchDays: 30 } });
    await asTable();
    await expect(idle(30).first()).toBeVisible();
    await expect(idle(90)).toHaveCount(0);
  } finally {
    await restore(page, address);
  }
});

test.describe('on a browser that never came', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('the home page survives signing out', async ({ page, say, viewport }, testInfo) => {
    // Its own session: the one the other tests share stays open.
    const address = `http://sources${testInfo.parallelIndex}:8080`;
    const signIn = async () => {
      await page.locator('[name="password"]').fill(PASSWORD);
      await page.locator('button[type="submit"]').click();
    };
    await open(page, `${address}/`);
    await signIn();
    await expect(page).toHaveURL(/\/overview$/);
    try {
      // From the page: a request of the test itself would leave the cookie behind over http.
      await changeHome(page, 'inbox');
      if (viewport!.width < 1000) await page.locator('header button').first().click();
      await page.getByText(say('Se déconnecter', 'Sign out'), { exact: true }).click();
      // Signing out loads the page again by itself: going elsewhere before that would cancel it.
      await expect(page.locator('[name="password"]')).toBeVisible();
      await page.evaluate(() => localStorage.clear());
      await open(page, `${address}/`);
      await signIn();
      await expect(page).toHaveURL(/\/inbox$/);
    } finally {
      await changeHome(page, 'overview');
    }
  });
});
