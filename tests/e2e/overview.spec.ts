import { type Locator, type Page, expect, test as base } from '@playwright/test';

/** Every test also checks that the console stays empty and that nothing leaves the instance. */
const test = base.extend<{ said: string[]; say: (fr: string, en: string) => string }>({
  said: [
    async ({ page }, use) => {
      const said: string[] = [];
      page.on('console', (message) => said.push(message.text()));
      page.on('pageerror', (error) => said.push(String(error)));
      page.on('request', (request) => {
        const { host, protocol } = new URL(request.url());
        if (protocol !== 'blob:' && !/^(demo|empty|late|real):8080$/.test(host)) {
          said.push(`request to ${request.url()}`);
        }
      });
      await use(said);
      expect(said).toEqual([]);
    },
    { auto: true },
  ],
  say: async ({ locale }, use) => use((fr, en) => (locale?.startsWith('fr') ? fr : en)),
});

const counts = (page: Page) => page.locator('main [data-subset]');
const box = (page: Page, key: string) => page.locator(`main [data-subset="${key}"]`).first();
const drawer = (page: Page) => page.getByRole('dialog');

async function open(page: Page, address = '/') {
  await page.goto(address);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
}

async function checkEveryNumber(page: Page, say: (fr: string, en: string) => string) {
  await expect(box(page, 'todo')).toBeVisible();
  const keys = await counts(page).evaluateAll((all) =>
    all.map((element) => element.getAttribute('data-subset')!)
  );
  for (const key of new Set(keys)) {
    const source = page.locator(`[data-subset="${key}"]`).first();
    const n = Number(await source.getAttribute('data-count'));
    await source.click();
    await expect(drawer(page).getByRole('listitem'), key).toHaveCount(n);
    // Zero rows is also what a list still loading has.
    if (n === 0)
      await expect(drawer(page).getByText(say('Rien ici', 'Nothing here'))).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(drawer(page)).toHaveCount(0);
  }
  return keys;
}

const showTables = async (page: Page, say: (fr: string, en: string) => string) => {
  const tables = page.getByRole('radio', { name: say('Tableau', 'Table') });
  await expect(tables).toHaveCount(2);
  for (const table of await tables.all()) await table.click();
};

test('every number opens exactly what it counts', async ({ page, say }) => {
  await open(page);
  const keys = await checkEveryNumber(page, say);
  expect(keys).toEqual(
    expect.arrayContaining(['todo', 'new', 'nudge', 'ci_failed', 'bots', 'tickets', 'asleep'])
  );
});

test('so does every number of the tables', async ({ page, say }) => {
  test.setTimeout(180_000);
  await open(page, '/?weeks=4');
  await showTables(page, say);
  const keys = await checkEveryNumber(page, say);
  expect(keys.filter((key) => key.startsWith('repo:')).length).toBeGreaterThan(90);
  expect(keys).toEqual(expect.arrayContaining(['opened:0', 'closed:3']));
});

test('so do the zeros of a day with nothing to do', async ({ page, say }) => {
  await open(page, 'http://empty:8080/');
  await checkEveryNumber(page, say);
});

// The columns come from classes that Tailwind only writes if it finds them inside cosmos.
test('the boxes stand side by side', async ({ page, viewport }) => {
  await open(page);
  const boxes = ['todo', 'new', 'nudge', 'ci_failed', 'bots', 'tickets'];
  const rows = await Promise.all(
    boxes.map(async (key) => {
      const button = page
        .getByRole('button')
        .filter({ has: page.locator(`[data-subset="${key}"]`) });
      return Math.round((await button.first().boundingBox())!.y);
    })
  );
  expect(new Set(rows).size).toBe(viewport!.width === 1440 ? 1 : 3);
});

test('a bar opens the tickets of its week', async ({ page, say }) => {
  await open(page);
  await showTables(page, say);
  const expected = async (key: string) => Number(await box(page, key).getAttribute('data-count'));
  const wanted = { 'opened:1': await expected('opened:1'), 'closed:1': await expected('closed:1') };
  await page
    .getByRole('radio', { name: say('Graphique', 'Chart') })
    .first()
    .click();
  for (const [i, n] of Object.values(wanted).entries()) {
    const bar = page.locator('.recharts-bar').nth(i).locator('.recharts-bar-rectangle').nth(10);
    await bar.locator('path').click();
    await expect(drawer(page).getByRole('listitem')).toHaveCount(n);
    await expect(drawer(page).getByRole('heading').first()).toContainText(
      i === 0 ? say('Ouverts', 'Opened') : say('Fermés', 'Closed')
    );
    await page.keyboard.press('Escape');
  }
});

test('a mark of the map opens its repository', async ({ page, say }) => {
  await open(page);
  await page.getByRole('button', { name: /^quillfern, / }).click();
  await expect(drawer(page).getByRole('heading', { name: 'quillfern' })).toBeVisible();
  await expect(
    drawer(page).getByRole('link', { name: say('Ouvrir sur la forge', 'Open on the forge') })
  ).toHaveAttribute('rel', 'noopener noreferrer');
});

test('nothing to do is said, and the charts stay', async ({ page, say }) => {
  await open(page, 'http://empty:8080/');
  await expect(
    page.getByRole('heading', {
      level: 1,
      name: say('Rien ne t’attend aujourd’hui', 'Nothing needs you today'),
    })
  ).toBeVisible();
  await expect(page.locator('.recharts-bar-rectangle path').first()).toBeVisible();
  await expect(box(page, 'tickets')).not.toHaveText('0');
});

test('a late source is named before the figures', async ({ page, say }) => {
  await open(page, 'http://late:8080/');
  const banner = page.getByRole('alert');
  await expect(banner).toHaveCount(1);
  await expect(banner).toContainText('Forgejo at home');
  await expect(banner).toContainText(say('il y a 11 jours', '11 days ago'));
  await expect(banner).not.toContainText('GitHub');
  const top = async (locator: Locator) => (await locator.boundingBox())!.y;
  expect(await top(banner)).toBeLessThan(await top(box(page, 'todo')));
});

test('without a source, nothing is promised', async ({ page, say }) => {
  await open(page, 'http://real:8080/');
  await expect(page.getByText(say('Aucune source', 'No source'))).toBeVisible();
  await expect(page.getByText(/Rien ne t’attend|Nothing needs you/)).toHaveCount(0);
  await expect(counts(page)).toHaveCount(0);
});

test('unreadable repositories are counted beside the date of the sync', async ({ page, say }) => {
  await open(page);
  const text = say(
    'Synchronisé .+\\. \\d+ dépôts? illisibles?\\.',
    'Synced .+\\. \\d+ repositor(y|ies) could not be read\\.'
  );
  await expect(page.getByText(new RegExp(text))).toBeVisible();
});

test('the space and the period change the figures and the address', async ({ page, say }) => {
  await open(page);
  const all = await box(page, 'tickets').textContent();
  await page.getByRole('radio', { name: 'Work' }).click();
  await expect(page).toHaveURL(/space=[^&]+/);
  await expect(box(page, 'tickets')).not.toHaveText(all!);
  const work = await box(page, 'tickets').textContent();

  await page.getByRole('radio', { name: say('4 sem.', '4 wk') }).click();
  await expect(page).toHaveURL(/weeks=4/);
  await expect(
    page.locator('.recharts-bar').first().locator('.recharts-bar-rectangle')
  ).toHaveCount(4);
  await page.reload();
  await expect(box(page, 'tickets')).toHaveText(work!);
  await expect(page.getByRole('radio', { name: 'Work' })).toBeChecked();
});

test('a space that is gone shows every space', async ({ page, say, said }) => {
  await open(page, '/?space=gone&weeks=4');
  await expect(page.getByRole('radio', { name: say('Tout', 'All'), exact: true })).toBeChecked();
  await expect(page).toHaveURL(/\/\?weeks=4$/);
  // The browser writes the refusal itself.
  expect(said.splice(0)).toEqual([expect.stringContaining('status of 400')]);
});

test('the figures refresh by themselves, under an open drawer', async ({ page }) => {
  const sent: (string | undefined)[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/overview')) sent.push(request.headers()['x-background']);
  });
  await page.clock.install();
  await open(page);
  await box(page, 'todo').click();
  const rows = drawer(page).getByRole('listitem');
  await expect(rows.first()).toBeVisible();
  expect(sent).toEqual([undefined]);

  const refreshed = page.waitForResponse(/api\/overview/);
  await page.clock.fastForward(61_000);
  await refreshed;
  expect(sent).toEqual([undefined, '1']);
  await expect(rows.first()).toBeVisible();
});

test('a failed refresh keeps the last figures, and says so', async ({ page, say }) => {
  await page.clock.install();
  await open(page);
  const tickets = await box(page, 'tickets').textContent();
  // Not a status of error: the browser itself would write it in the console.
  await page.route(/api\/overview/, (route) => route.fulfill({ body: 'not JSON' }));
  await page.clock.fastForward(61_000);
  await expect(page.getByText(say('Actualisation impossible', 'Could not refresh'))).toBeVisible();
  await expect(box(page, 'tickets')).toHaveText(tickets!);
});

test('the first visit does not pretend that nothing happened', async ({ page, say }) => {
  await page.route(/api\/overview/, async (route) => {
    const response = await route.fetch();
    const overview = await response.json();
    overview.boxes.new.count = 0;
    await route.fulfill({ response, json: { ...overview, visitRef: null } });
  });
  await open(page);
  await expect(box(page, 'new')).toHaveText('–');
  await expect(page.getByText(say('première visite', 'first visit'))).toBeVisible();
});

test('the keyboard opens a number, and comes back to it', async ({ page }) => {
  await open(page);
  const button = page.getByRole('button').filter({ has: page.locator('[data-subset="nudge"]') });
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(drawer(page).getByRole('listitem').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(button).toBeFocused();
});

test('a hostile title is only text, and opens the forge in a new tab', async ({ page }) => {
  await open(page);
  await box(page, 'tickets').click();
  await expect(drawer(page).getByText('<img src=x onerror=alert(1)>')).toBeVisible();
  const link = drawer(page).getByRole('listitem').getByRole('link').first();
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  const overflow = await drawer(page).evaluate((panel) =>
    Math.max(
      ...[panel, ...panel.querySelectorAll('li, ul')].map((e) => e.scrollWidth - e.clientWidth)
    )
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

for (const instance of ['demo', 'empty', 'late', 'real']) {
  test(`the page never scrolls sideways: ${instance}`, async ({ page }) => {
    await open(page, `http://${instance}:8080/`);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    ).toBeLessThanOrEqual(0);
  });
}
