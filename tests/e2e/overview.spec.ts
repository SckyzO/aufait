import { type Locator, type Page, type Route, expect } from '@playwright/test';
import type { Overview, Subset } from '../../src/shared/api.ts';
import { drawer, open, test, wasRefused } from './fixtures.ts';

const counts = (page: Page) => page.locator('main [data-subset]');
const box = (page: Page, key: string) => page.locator(`main [data-subset="${key}"]`).first();

async function checkEveryNumber(page: Page, say: (fr: string, en: string) => string) {
  await expect(box(page, 'todo')).toBeVisible();
  const keys = await counts(page).evaluateAll((all) =>
    all.map((element) => element.getAttribute('data-subset')!)
  );
  for (const [index, key] of keys.entries()) {
    // A repository can be on the map, in the backlog and in the next list.
    // Click each control, including the second and third with the same key.
    const source = counts(page).nth(index);
    const n = Number(await source.getAttribute('data-count'));
    const displayed = await source.evaluate((element) => {
      const button = element.closest('button');
      if (button?.hasAttribute('data-row-main')) return null; // name only
      if (element.getAttribute('data-subset') === 'asleep') {
        return button?.parentElement?.textContent?.match(/\d+/)?.[0];
      }
      return button?.querySelector('.tabular-nums')?.textContent ?? element.textContent;
    });
    if (displayed !== null) expect(Number(displayed), key).toBe(n);
    const answer = page.waitForResponse((response) => {
      const url = new URL(response.url());
      const path = decodeURIComponent(url.pathname);
      return path === `/api/subset/${key}` && url.searchParams.has('now');
    });
    await source.locator('xpath=ancestor::button[1]').click();
    const subset: Subset = await (await answer).json();
    expect(subset.key).toBe(key);
    // The robot updates of a repository come after its tickets, and are not counted with them.
    const listed = n + subset.bots.length;
    await expect(drawer(page).getByRole('listitem'), key).toHaveCount(listed);
    const urls = [...subset.items, ...subset.repos, ...subset.bots].map((row) => row.url);
    expect(urls).toHaveLength(listed);
    const links = drawer(page).locator('li a[data-row-main]');
    expect(await links.evaluateAll((all) => all.map((a) => a.getAttribute('href')))).toEqual(urls);
    // Zero rows is also what a list still loading has.
    if (listed === 0) {
      const isUnreadable = await drawer(page)
        .getByText(say('Dépôt illisible', 'Repository unreadable'))
        .isVisible();
      const nothing = isUnreadable ? say('Inconnu', 'Unknown') : say('Rien ici', 'Nothing here');
      await expect(drawer(page).getByRole('paragraph').getByText(nothing)).toBeVisible();
      await expect(drawer(page).getByText(/^0 tickets?$/)).toHaveCount(isUnreadable ? 0 : 1);
    }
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

test('the tooltip of a mark shows its problem first, and stays back when all is well', async ({
  page,
  say,
}) => {
  await open(page);
  // Not the ones of the view switches, which wait in the page.
  const tip = page.getByRole('tooltip').filter({ has: page.locator('bdi') });
  // The mark of the state, the same as on the map: a shape inside its box.
  const mark = tip.locator('[aria-hidden="true"]:has(> [aria-hidden="true"])');
  const failing = say('CI en échec', 'CI failing');
  await page
    .getByRole('button', { name: new RegExp(`, ${failing}$`) })
    .first()
    .hover();
  const reason = tip.getByText(new RegExp(`^${failing}`)).last();
  await expect(reason).toHaveCSS('font-weight', '600');
  await expect(mark).toHaveCount(1);
  await expect(mark).toHaveCSS('opacity', '1');

  const notUrgent = say('Ouvert, sans urgence', 'Open, not urgent');
  await page
    .getByRole('button', { name: new RegExp(`, ${notUrgent}$`) })
    .first()
    .hover();
  await expect(tip.getByText(notUrgent, { exact: true })).toHaveCount(1);
  await expect(tip.getByText(/^[1-9]/)).toHaveCSS('font-weight', '400');
  await expect(mark).toHaveCSS('opacity', '0.5');

  // Nothing to count: the state is said once, and nothing else.
  const calm = say('Rien d’ouvert', 'Nothing open');
  await page
    .getByRole('button', { name: new RegExp(`, ${calm}$`) })
    .first()
    .hover();
  await expect(tip.getByText(calm, { exact: true })).toHaveCount(1);
  await expect(tip.getByText(/^\d/)).toHaveCount(0);
  await expect(mark).toHaveCount(0);
});

test('a repository with only robot updates opens on them', async ({ page, say }) => {
  await open(page);
  await page.getByRole('button', { name: /^cobble-ui, / }).click();
  await expect(
    drawer(page).getByRole('heading', { name: say('PR de robots', 'Bot PRs') })
  ).toBeVisible();
  await expect(drawer(page).getByRole('listitem')).toHaveCount(1);
  await expect(drawer(page)).toContainText(say('1 PR de robot', '1 bot PR'));
  await expect(drawer(page)).not.toContainText(say('Rien ici', 'Nothing here'));
});

test('the space and the period survive a visit to the settings', async ({
  page,
  say,
  viewport,
}) => {
  const follow = async (name: string) => {
    if (viewport!.width < 1000) await page.locator('header button').first().click();
    // Not a tab of the settings, which can bear the same name.
    await page
      .getByRole('navigation', { name: /^(Navigation principale|Main navigation)$/ })
      .getByRole('link', { name })
      .click();
  };
  await open(page, '/?space=work&weeks=4');
  await follow(say('Réglages', 'Settings'));
  await expect(page).toHaveURL(/\/settings\?space=work&weeks=4$/);
  await follow(say('Vue d’ensemble', 'Overview'));
  await expect(page).toHaveURL(/\/overview\?space=work&weeks=4$/);
});

test('an old address of the overview still leads to it, and back does not loop', async ({
  page,
}) => {
  await open(page, '/inbox');
  await open(page, '/?space=work&weeks=4');
  await expect(page).toHaveURL(/\/overview\?space=work&weeks=4$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/inbox$/);
});

test('the overview is asked once on the way there, and not from the inbox', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/overview') asked.push(request.url());
  });
  await open(page, '/inbox');
  await expect(page.locator('main [data-row-main]').first()).toBeVisible();
  expect(asked).toEqual([]);
  await open(page);
  await expect(box(page, 'todo')).toBeVisible();
  expect(asked).toHaveLength(1);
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
  await expect(
    page.getByText(say('Ajoute ta première source', 'Add your first source'))
  ).toBeVisible();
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
  await expect(page).toHaveURL(/\/overview\?weeks=4$/);
  expect(said.filter((line) => line.startsWith('refused: 400 '))).toHaveLength(1);
  await wasRefused(page, said, 400);
});

test('back closes a repository outside the previous space', async ({ page }) => {
  await open(page, '/?space=work&weeks=4');
  await page.getByRole('radio', { name: 'Personal' }).click();
  await expect(page).toHaveURL(/space=personal/);
  await page.getByRole('button', { name: /^quillfern, / }).click();
  await expect(drawer(page)).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\?space=work&weeks=4$/);
  await expect(drawer(page)).toHaveCount(0);
});

test('the figures of the other space fade while a slow filter loads', async ({ page }) => {
  await open(page);
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route(/api\/overview.*space=work/, async (route) => {
    await gate;
    await route.continue();
  });
  await page.getByRole('radio', { name: 'Work' }).click();
  await expect(page.getByRole('radio', { name: 'Work' })).toBeChecked();
  const old = page.locator('main [aria-busy="true"][inert]');
  await expect(old).toHaveCSS('opacity', '0.5');
  await expect(old.locator('[data-subset]').first()).toBeVisible();
  release();
  await expect(old).toHaveCount(0);
});

test('the figures refresh by themselves, under an open drawer', async ({ page }) => {
  const sent: (string | undefined)[] = [];
  const clocks: number[] = [];
  const drawers: (string | undefined)[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/overview')) sent.push(request.headers()['x-background']);
    if (request.url().includes('/api/subset/todo')) {
      drawers.push(request.headers()['x-background']);
      clocks.push(Number(new URL(request.url()).searchParams.get('now')));
    }
  });
  await page.clock.install();
  await open(page);
  await box(page, 'todo').click();
  const rows = drawer(page).getByRole('listitem');
  const reached = rows.first().locator('[data-row-main]');
  await reached.focus();
  expect(sent).toEqual([undefined]);

  const refreshed = page.waitForResponse(/api\/overview/);
  await page.clock.fastForward(61_000);
  await refreshed;
  expect(sent).toEqual([undefined, '1']);
  await expect.poll(() => drawers).toEqual([undefined, '1']);
  expect(clocks[0]).toBeGreaterThan(0);
  expect(clocks[1]).toBeGreaterThan(clocks[0]!);
  // The list is not taken away while the new one loads.
  await expect(reached).toBeFocused();
});

test('a failed drawer refresh cannot show old rows as current', async ({ page, say }) => {
  await page.clock.install();
  await open(page);
  await box(page, 'todo').click();
  await expect(drawer(page).getByRole('listitem').first()).toBeVisible();
  await page.route(/api\/subset/, (route) => route.fulfill({ body: 'not JSON' }));
  await page.clock.fastForward(61_000);
  await expect(drawer(page)).toContainText(say('Liste non chargée', 'List not loaded'));
});

test('a failed overview refresh is visible inside the drawer', async ({ page, say }) => {
  await page.clock.install();
  await open(page);
  await box(page, 'todo').click();
  await expect(drawer(page).getByRole('listitem').first()).toBeVisible();
  await page.route(/api\/overview/, (route) => route.fulfill({ body: 'not JSON' }));
  await page.clock.fastForward(61_000);
  await expect(drawer(page)).toContainText(say('Actualisation impossible', 'Could not refresh'));
});

test('a failed refresh keeps the last figures, and says so', async ({ page, say }) => {
  await page.clock.install();
  await open(page);
  const tickets = await box(page, 'tickets').textContent();
  // Not a status of error: the browser itself would write it in the console.
  await page.route(/api\/overview/, (route) => route.fulfill({ body: 'not JSON' }));
  await page.clock.fastForward(61_000);
  const warning = say('Actualisation impossible', 'Could not refresh');
  await expect(page.getByRole('status').filter({ hasText: warning })).toBeVisible();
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
  const link = drawer(page).getByRole('link', { name: /<img src=x onerror=alert\(1\)>/ });
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(drawer(page).getByText(/org\.example\.logging\.internal/)).toHaveCount(1);
  const arabic = drawer(page).getByText(/دعم اللغة العربية/);
  await expect(arabic).toBeVisible();
  expect(await arabic.evaluate((node) => getComputedStyle(node).direction)).toBe('rtl');
  const overflow = await drawer(page).evaluate((panel) =>
    Math.max(
      ...[panel, ...panel.querySelectorAll('li, ul')].map((e) => e.scrollWidth - e.clientWidth)
    )
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test('"See all" goes to the inbox, over the same space', async ({ page, say }) => {
  await open(page, '/?space=work&weeks=4');
  const n = await box(page, 'todo').getAttribute('data-count');
  await page.getByRole('link', { name: say(`Tout voir (${n})`, `See all (${n})`) }).click();
  await expect(page).toHaveURL(/\/inbox\?space=work&weeks=4&list=todo$/);
  await expect(page.locator('main [data-row-main]')).toHaveCount(Number(n));
});

for (const instance of ['demo', 'empty', 'late', 'real']) {
  test(`the page never scrolls sideways: ${instance}`, async ({ page }) => {
    await open(page, `http://${instance}:8080/`);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    ).toBeLessThanOrEqual(0);
  });
}

test('another period does not doubt the figures while they load', async ({ page, say }) => {
  await open(page);
  await expect(box(page, 'todo')).toBeVisible();
  const doubts = await page.evaluateHandle(
    (doubt) => {
      const seen: string[] = [];
      const main = document.querySelector('main')!;
      new MutationObserver(() => {
        if (main.textContent.includes(doubt)) seen.push(doubt);
      }).observe(main, { subtree: true, childList: true, characterData: true });
      return seen;
    },
    say('Synchronisation incomplète', 'Not fully synced')
  );
  const shown = page.waitForResponse(/\/api\/overview\?.*weeks=4/);
  await page.getByRole('radio', { name: say('4 sem.', '4 wk') }).click();
  await (await shown).finished();
  await expect(page.locator('main .opacity-50')).toHaveCount(0);
  expect(await doubts.jsonValue()).toEqual([]);
});

const LOOKS = ['charts', 'bars', 'rings'] as const;
type Look = (typeof LOOKS)[number];
// The settings of appearance, as they are set on <html>.
const SIZES = [
  { textSize: 'sm', density: 'compact' },
  { textSize: '', density: '' },
  { textSize: 'lg', density: '' },
  { textSize: 'xl', density: 'comfortable' },
];
const WIDTHS = [1920, 1440, 1024, 390];
/** What has to be at one height across a row of boxes, from top to bottom. */
const LEVELS = {
  title: '.uppercase',
  figure: '.text-3xl',
  sentence: '[data-box-sentence]',
  drawing: '[data-box-drawing]',
  words: '[data-box-words]',
  legend: '[data-box-legend]',
};

/** The tops of each level, the bottom of the drawings and the height of the boxes, row by row. */
const measure = (page: Page) =>
  page.locator('main button:has([data-box-drawing])').evaluateAll((boxes, levels) => {
    const rows: Record<string, Record<string, number[]>> = {};
    for (const box of boxes) {
      const { top, height } = box.getBoundingClientRect();
      const row = (rows[Math.round(top)] ??= {});
      const add = (level: string, value: number) => (row[level] ??= []).push(value);
      add('height', height);
      for (const [level, selector] of Object.entries(levels)) {
        // Rings have no line of words under them.
        const found = box.querySelector(selector)?.getBoundingClientRect();
        if (found) add(level, found.top - top);
        if (found && level === 'drawing') add('drawing bottom', found.bottom - top);
        if (found && level === 'title') add('title bottom', found.bottom - top);
      }
    }
    return Object.values(rows);
  }, LEVELS);

/** The lines of words under a drawing that are cut, or whose words are under 4 px apart. */
const cutWords = (page: Page) =>
  page.locator('main [data-box-words]').evaluateAll((all) =>
    all
      .filter((line) => {
        const words = [...line.children].map((word) => word.getBoundingClientRect());
        return (
          line.scrollWidth > line.clientWidth ||
          words.slice(1).some((word, i) => word.left - words[i]!.right < 3.9)
        );
      })
      .map((line) => line.textContent)
  );

async function expectAligned(page: Page, where: string) {
  const rows = await measure(page);
  expect(rows.flatMap(({ height }) => height!)).toHaveLength(6);
  for (const { 'title bottom': titles, ...row } of rows) {
    // No line is kept for a title that none of the row takes.
    const empty = Math.min(...row['figure']!) - Math.max(...titles!);
    expect(empty, `${where}, room between the titles and the figures`).toBeLessThan(5);
    for (const [level, values] of Object.entries(row)) {
      const spread = Math.max(...values) - Math.min(...values);
      expect(spread, `${where}, ${level}: ${values.join(' ')}`).toBeLessThan(0.5);
    }
  }
  // Nothing of a legend is cut, and no part of it is in two pieces.
  const broken = await page.locator('main [data-box-legend] > *').evaluateAll((parts) =>
    parts
      .filter((part) => {
        const inside = [part, ...part.querySelectorAll('*')];
        const lines =
          part.getBoundingClientRect().height / parseFloat(getComputedStyle(part).lineHeight);
        return lines > 1.5 || inside.some((one) => one.scrollWidth > one.clientWidth);
      })
      .map((part) => part.textContent)
  );
  expect(broken, `${where}, parts of a legend`).toEqual([]);
  expect(await cutWords(page), `${where}, words under a drawing`).toEqual([]);
  // Nothing of a box is wider than the box.
  const tooWide = await page
    .locator('main button:has([data-box-drawing])')
    .evaluateAll((boxes) => boxes.filter((box) => box.scrollWidth > box.clientWidth).length);
  expect(tooWide, `${where}, boxes too narrow for what they hold`).toBe(0);
}

/** An instance of this worker alone, since the look is saved. */
const own = (index: number) => `http://inbox${index}:8080`;
const keepLook = async (page: Page, address: string, boxes: Look) =>
  expect(
    (await page.request.patch(`${address}/api/settings`, { data: { overview: { boxes } } })).ok()
  ).toBe(true);

test('the boxes of a row line up, whatever they draw and however large the text', async ({
  page,
  viewport,
}, testInfo) => {
  test.skip(viewport!.width < 1000, 'one browser for each language goes through every width');
  test.setTimeout(240_000);
  const address = own(testInfo.parallelIndex);
  try {
    for (const look of LOOKS) {
      await keepLook(page, address, look);
      await open(page, `${address}/`);
      for (const { textSize, density } of SIZES) {
        await page.evaluate(
          ([text, dense]) =>
            Object.assign(document.documentElement.dataset, { textSize: text, density: dense }),
          [textSize, density]
        );
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 900 });
          await expectAligned(page, `${look} ${textSize || 'md'} at ${width}`);
        }
      }
    }
  } finally {
    await keepLook(page, address, 'charts');
  }
});

// Two thirds of what this row took at 1440 when the sentence stood last and the legend under a ring:
// 303, 254 and 298 px.
const HIGHEST = { charts: 202, bars: 169, rings: 198 };

test('the boxes stay low, and everything in them has its place', async ({
  page,
  viewport,
}, testInfo) => {
  test.skip(viewport!.width < 1000, 'measured at the width of a desktop');
  const address = own(testInfo.parallelIndex);
  try {
    for (const look of LOOKS) {
      await keepLook(page, address, look);
      await open(page, `${address}/`);
      const tiles = await page.locator('main button:has([data-box-drawing])').evaluateAll((all) =>
        all.map((tile) => {
          // As plain objects: a DOMRect does not cross over.
          const rect = (selector: string): DOMRect | undefined =>
            tile.querySelector(selector)?.getBoundingClientRect().toJSON();
          const parts = [...tile.querySelectorAll('[data-box-legend] > *')].map((part) => {
            const [mark, label] = [...part.children].map((one) => one.getBoundingClientRect());
            const { top, left, right } = part.getBoundingClientRect();
            return { top: Math.round(top), left, right, inside: label!.left - mark!.right };
          });
          return {
            box: tile.getBoundingClientRect().toJSON() as DOMRect,
            title: rect('.uppercase')!,
            // The chip of the icon, the only square of its size in a box.
            icon: rect(':scope > span:first-child > span:last-child')!,
            figure: rect('.text-3xl')!,
            sentence: rect('[data-box-sentence]')!,
            drawing: rect('[data-box-drawing]')!,
            words: rect('[data-box-words]'),
            legend: rect('[data-box-legend]')!,
            parts,
          };
        })
      );
      expect(tiles).toHaveLength(6);
      for (const { box, title, icon, figure, sentence, drawing, words, legend, parts } of tiles) {
        expect(box.height, look).toBeLessThanOrEqual(HIGHEST[look]);
        expect(sentence.bottom, look).toBeLessThanOrEqual(drawing.top);

        // The icon is in sight, beside the figure: it takes no room of the title.
        expect(icon.width, look).toBeGreaterThanOrEqual(28);
        expect(icon.top, look).toBeGreaterThanOrEqual(title.bottom);
        expect(icon.bottom, look).toBeLessThanOrEqual(sentence.top);
        expect(box.right - icon.right, look).toBeLessThan(20);
        expect(icon.left, look).toBeGreaterThan(figure.left);

        if (look === 'charts') {
          // The room for the mark under the days not seen yet, and the edges of the drawing.
          expect(words!.top - drawing.bottom, look).toBeGreaterThanOrEqual(4);
          expect(Math.abs(words!.left - drawing.left), look).toBeLessThan(0.5);
          expect(Math.abs(words!.right - drawing.right), look).toBeLessThan(0.5);
        }
        if (look !== 'rings') {
          expect(legend.top, look).toBeGreaterThanOrEqual(drawing.bottom);
          expect(new Set(parts.map(({ top }) => top)).size, look).toBeLessThanOrEqual(2);
          // Two parts on a line are further apart than a mark and its word.
          for (const [i, part] of parts.entries()) {
            const next = parts[i + 1];
            if (next?.top !== part.top) continue;
            expect(next.left - part.right, look).toBeGreaterThanOrEqual(2 * part.inside - 0.5);
          }
          continue;
        }
        expect(drawing.width, look).toBeGreaterThanOrEqual(56);
        expect(legend.left, look).toBeGreaterThanOrEqual(drawing.right);
        const middle = (of: DOMRect) => of.top + of.height / 2;
        expect(Math.abs(middle(legend) - middle(drawing)), look).toBeLessThan(1);
      }
    }
  } finally {
    await keepLook(page, address, 'charts');
  }
});

const TILED = ['/overview', '/repos', '/repos/stock', '/bots'];
// A sentence that ends on the name of a repository can lose the end of that name, and nothing else.
const NAMING = /^(dépôts?, dont |dépôt\s: |repos?, incl\. |repo: )/;

test('the sentences of the boxes are whole', async ({ page }) => {
  for (const address of TILED) {
    await open(page, address);
    const cut = await page.locator('main [data-box-sentence]').evaluateAll((all, naming) => {
      return all
        .filter((line) => line.scrollWidth > line.clientWidth)
        .filter((line) => {
          const text = line.querySelector('bdi')!.firstChild!;
          const lead = new RegExp(naming).exec(text.textContent!)?.[0];
          if (!lead) return true;
          const range = document.createRange();
          range.setStart(text, 0);
          range.setEnd(text, lead.length);
          return range.getBoundingClientRect().right > line.getBoundingClientRect().right;
        })
        .map((line) => line.textContent);
    }, NAMING.source);
    expect(cut, address).toEqual([]);
  }
});

test('the five ages of the sleeping tickets hold at the largest text', async ({
  page,
  viewport,
}) => {
  test.skip(viewport!.width < 1000, 'one browser for each language goes through every width');
  await open(page, '/repos');
  await page.evaluate(() => (document.documentElement.dataset['textSize'] = 'xl'));
  for (const width of [368, 374, 390, 690, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await cutWords(page), `at ${width}`).toEqual([]);
  }
});

test('a figure at zero or a first visit changes no height', async ({ page }, testInfo) => {
  const heights = async () => (await measure(page)).map(({ height }) => height![0]);
  const address = own(testInfo.parallelIndex);
  const nothing = async (route: Route) => {
    const overview = await (await route.fetch()).json();
    const none = (value: unknown): unknown => {
      if (typeof value === 'number') return 0;
      if (Array.isArray(value)) return value.map(none);
      if (value === null || typeof value !== 'object') return value;
      return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, none(one)]));
    };
    const charts = none(overview.charts) as Overview['charts'];
    charts.ci_failed.repos = [];
    charts.bots.repos = [];
    await route.fulfill({
      json: {
        ...overview,
        visitRef: null,
        boxes: {
          ...(none(overview.boxes) as object),
          todo: { count: 0, oldest: null },
          ci_failed: { count: 0, first: null },
        },
        charts,
      },
    });
  };
  try {
    for (const look of LOOKS) {
      await keepLook(page, address, look);
      await open(page, `${address}/`);
      const usual = await heights();
      await page.route(/api\/overview/, nothing);
      await open(page, `${address}/`);
      await expect(box(page, 'tickets')).toHaveText('0');
      await expectAligned(page, `${look}, all at zero`);
      expect(await heights(), `${look}, all at zero`).toEqual(usual);
      await page.unroute(/api\/overview/, nothing);
    }
  } finally {
    await keepLook(page, address, 'charts');
  }
});

test('"Display" changes what the boxes draw, at once and for good', async ({
  page,
  say,
}, testInfo) => {
  const address = own(testInfo.parallelIndex);
  const ring = page.locator('main [data-box-drawing] circle').first();
  const choose = async (name: string) => {
    await page.getByRole('button', { name: say('Affichage', 'Display') }).click();
    await page.getByRole('radio', { name }).click();
    await page.keyboard.press('Escape');
  };
  try {
    await open(page, `${address}/`);
    const tickets = await box(page, 'tickets').textContent();
    await expect(ring).toHaveCount(0);
    await choose(say('Anneaux', 'Rings'));
    await expect(ring).toBeVisible();
    await expect(box(page, 'tickets')).toHaveText(tickets!);
    await open(page, `${address}/`);
    await expect(ring).toBeVisible();
    await choose(say('Graphiques', 'Charts'));
    await expect(ring).toHaveCount(0);
  } finally {
    await keepLook(page, address, 'charts');
  }
});
