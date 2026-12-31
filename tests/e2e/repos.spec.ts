import { type Locator, type Page, expect } from '@playwright/test';
import type { ReposResponse, Subset } from '../../src/shared/api.ts';
import type { RepoSetting, SourceView } from '../../src/shared/sources.ts';
import type { SpaceSetting } from '../../src/shared/spaces.ts';
import { drawer, open, test } from './fixtures.ts';
import { TOKEN } from './forge.ts';

type Say = (fr: string, en: string) => string;

const DEMO = 'http://demo:8080';
const main = (page: Page) => page.locator('main');
/** An instance of this worker alone, for what writes. */
const own = (index: number) => `http://inbox${index}:8080`;

/** Below `sm` the table is a list of cards: the one that shows. */
const rows = (page: Page) => main(page).locator('[data-row-key]').filter({ visible: true });
const row = (page: Page, name: string) =>
  rows(page).filter({ has: page.getByText(name, { exact: true }) });
const names = async (page: Page) =>
  (await rows(page).locator('bdi.font-medium').allTextContents()).map((name) => name.trim());
/** The repositories of the map, in the order of their marks. */
const marks = (page: Page) =>
  main(page)
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: /à regarder sur|to look at out of/ }) })
    .locator('button[aria-label*=", "]')
    .evaluateAll((all) => all.map((mark) => mark.getAttribute('aria-label')!.split(', ')[0]));

async function figures(page: Page, address: string): Promise<ReposResponse> {
  const response = await page.request.get(`${address}/api/pages/repos`);
  return (await response.json()) as ReposResponse;
}

const PAGE_SIZE = 25;
/** The line under the table that says how many rows there are in all. */
const inAll = (page: Page, say: Say, total: number) =>
  expect(main(page).getByRole('navigation', { name: /pagination/i })).toContainText(
    say(`sur ${total}`, `of ${total}`)
  );

async function closeDrawer(page: Page) {
  await page.keyboard.press('Escape');
  await expect(drawer(page)).toHaveCount(0);
}

/** What `source` opens holds as many rows as it says. */
async function opensItsCount(page: Page, source: Locator) {
  const n = Number(await source.getAttribute('data-count'));
  await source.locator('xpath=ancestor::button[1]').click();
  await expect(drawer(page).getByRole('listitem')).toHaveCount(n);
  await closeDrawer(page);
}

test('every number opens exactly what it counts', async ({ page, say }) => {
  test.setTimeout(240_000);
  await open(page, `${DEMO}/repos`);
  const counted = main(page).locator('[data-subset]').filter({ visible: true });
  await expect(counted.first()).toBeVisible();
  const keys = await counted.evaluateAll((all) =>
    all.map((element) => element.getAttribute('data-subset')!)
  );
  expect(keys).toEqual(expect.arrayContaining(['ci_failed', 'asleep', 'bots']));
  expect(keys.filter((key) => key.startsWith('repo:')).length).toBeGreaterThan(5);
  for (const [index, key] of keys.entries()) {
    const source = counted.nth(index);
    const n = Number(await source.getAttribute('data-count'));
    const answer = page.waitForResponse(
      (response) => decodeURIComponent(new URL(response.url()).pathname) === `/api/subset/${key}`
    );
    // A title that names a repository is its own row: its number is not written.
    await source.locator('xpath=ancestor::button[1]').click();
    const subset: Subset = await (await answer).json();
    expect(subset.items.length + subset.repos.length, key).toBe(n);
    await expect(drawer(page).getByRole('listitem'), key).toHaveCount(n + subset.bots.length);
    await closeDrawer(page);
  }

  // Those that no key of the API names: the boxes, the short list, the CI of each source.
  const listed = main(page).locator('[data-list]');
  const lists = await listed.evaluateAll((all) =>
    all.map((element) => element.getAttribute('data-list'))
  );
  expect(new Set(lists)).toEqual(new Set(['look', 'urgent', 'ci']));
  for (let i = 0; i < lists.length; i++) await opensItsCount(page, listed.nth(i));
  await expect(page).toHaveURL(/\/repos$/);

  const total = (await figures(page, DEMO)).repos.length;
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
  await inAll(page, say, total);
  const bySource = await main(page)
    .locator('table')
    .filter({ has: page.getByText(say('CI de chaque source', 'CI of each source')) })
    .locator('tbody td:not(:first-child)')
    .allInnerTexts();
  const sum = bySource.reduce((all, text) => all + Number.parseInt(text, 10), 0);
  expect(sum).toBe(total);
});

test('the filters live in the address, and come back with it', async ({ page, say }) => {
  await open(page, `${DEMO}/repos`);
  const all = await rows(page).count();
  const state = main(page).getByRole('combobox', { name: say('État', 'State'), exact: true });
  const source = main(page).getByRole('combobox', { name: 'Source', exact: true });
  const search = main(page).getByRole('textbox', {
    name: say('Chercher un dépôt', 'Find a repository'),
  });

  await state.selectOption('ci_failed');
  await expect(page).toHaveURL(/state=ci_failed/);
  const failing = await rows(page).count();
  expect(failing).toBeLessThan(all);
  for (const one of await rows(page).all()) {
    await expect(one).toContainText(say('CI en échec', 'CI failing'));
  }
  await search.fill('nothing like it');
  await expect(main(page)).toContainText(say('Aucun dépôt ne correspond', 'No repository matches'));
  await main(page)
    .getByRole('button', { name: say('Tout afficher', 'Show all') })
    .filter({ visible: true })
    .click();
  await expect(page).toHaveURL(/\/repos$/);
  await expect(rows(page)).toHaveCount(all);

  await source.selectOption({ index: 2 });
  await expect(page).toHaveURL(/source=/);
  const second = await rows(page).count();
  expect(second).toBeLessThan(all);
  // Back, a reload and a bookmark give the same page.
  await state.selectOption('calm');
  await page.goBack();
  await expect(state).toHaveValue('');
  await expect(rows(page)).toHaveCount(second);
  await open(page, page.url());
  await expect(rows(page)).toHaveCount(second);

  await open(page, `${DEMO}/repos?q=QuillF`);
  await expect(search).toHaveValue('QuillF');
  await expect(rows(page)).toHaveCount(1);
  await open(page, `${DEMO}/repos?state=nope&source=nope&sort=nope&repo=nope&page=nope`);
  await expect(rows(page)).toHaveCount(all);
  await expect(drawer(page)).toHaveCount(0);
  await expect(page).not.toHaveURL(/repo=/);
  // The space of another page goes along with them.
  await open(page, `${DEMO}/repos?space=work&q=a`);
  await main(page)
    .getByRole('radio', { name: say('Tout', 'All'), exact: true })
    .click();
  await expect(page).toHaveURL(/\/repos\?weeks=12&q=a$/);
});

const PINNED = ['basement-stacks', 'checkout-service', 'quillfern'];

test('the table is sorted from the keyboard, the pinned ones first', async ({ page, say }) => {
  await open(page, `${DEMO}/repos`);
  const phone = page.viewportSize()!.width < 640;
  const before = await names(page);
  expect(before.slice(0, 3).sort()).toEqual(PINNED);
  await expect(row(page, 'quillfern')).toContainText(say('Épinglé', 'Pinned'));
  if (phone) {
    const sort = main(page).getByRole('combobox', { name: say('Trier par', 'Sort by') });
    await sort.selectOption('tickets:desc');
  } else {
    const header = main(page)
      .getByRole('columnheader')
      .getByRole('button', { name: 'Tickets', exact: true });
    await header.press('Enter');
    await header.press('Enter');
  }
  await expect(page).toHaveURL(/sort=-tickets/);
  const tickets = await rows(page)
    .locator('[data-subset^="repo:"]')
    .evaluateAll((all) => all.map((one) => Number(one.getAttribute('data-count'))));
  expect((await names(page)).slice(0, 3).sort()).toEqual(PINNED);
  const others = tickets.slice(3);
  expect(others).toEqual([...others].sort((a, b) => b - a));
  const sorted = await names(page);
  await open(page, page.url());
  expect(await names(page)).toEqual(sorted);
});

test('the table shows one page at a time, and the address says which', async ({ page, say }) => {
  const { repos } = await figures(page, DEMO);
  const last = Math.ceil(repos.length / PAGE_SIZE);
  await open(page, `${DEMO}/repos`);
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
  const first = await names(page);
  await main(page)
    .getByRole('button', { name: say('Page suivante', 'Next page') })
    .click();
  await expect(page).toHaveURL(/page=2/);
  await expect.poll(() => names(page)).not.toEqual(first);
  const second = await names(page);
  await open(page, page.url());
  expect(await names(page)).toEqual(second);
  await page.goBack();
  await expect(page).toHaveURL(/\/repos$/);
  await expect.poll(() => names(page)).toEqual(first);

  // Anything that rearranges the table starts it over.
  await open(page, `${DEMO}/repos?page=2`);
  await main(page)
    .getByRole('combobox', { name: say('État', 'State'), exact: true })
    .selectOption('calm');
  await expect(page).toHaveURL(/\/repos\?state=calm$/);
  await open(page, `${DEMO}/repos?page=2`);
  await main(page).getByRole('radio', { name: 'Work', exact: true }).click();
  await expect(page).toHaveURL(/space=work/);
  await expect(page).not.toHaveURL(/page=/);

  // Past the end is the last page, not an empty one.
  await open(page, `${DEMO}/repos?page=999`);
  await expect(rows(page)).toHaveCount(repos.length - PAGE_SIZE * (last - 1));

  // The panel of a repository that is on another page opens all the same.
  const far = repos.at(-1)!;
  expect(first).not.toContain(far.name);
  await open(page, `${DEMO}/repos?repo=${encodeURIComponent(far.id)}`);
  await expect(drawer(page).getByRole('heading', { name: far.name })).toBeVisible();
  await closeDrawer(page);
  await expect(page).toHaveURL(/\/repos$/);
});

test('on a phone, the names of the sources and the ages stay whole', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, `${DEMO}/repos`);
  const source = main(page)
    .locator('thead bdi')
    .filter({ hasText: /^GitHub$/ });
  // One box of text for each line it takes.
  expect(await source.evaluate((name) => name.getClientRects().length)).toBe(1);
  const clipped = () =>
    main(page)
      .locator('[data-box-words]')
      .evaluateAll((all) => all.filter((words) => words.scrollWidth > words.clientWidth).length);
  expect(await clipped()).toBe(0);
  await page.evaluate(() => {
    document.documentElement.dataset['textSize'] = 'xl';
  });
  expect(await clipped(), 'at the largest text').toBe(0);
});

test('sorting from a further page is one step back', async ({ page, say }) => {
  await open(page, `${DEMO}/repos?page=2`);
  const before = await names(page);
  if (page.viewportSize()!.width < 640) {
    await main(page)
      .getByRole('combobox', { name: say('Trier par', 'Sort by') })
      .selectOption('tickets:desc');
  } else {
    await main(page)
      .getByRole('columnheader')
      .getByRole('button', { name: 'Tickets', exact: true })
      .click();
  }
  await expect(page).toHaveURL(/sort=-?tickets/);
  await expect(page).not.toHaveURL(/page=/);
  await page.goBack();
  await expect(page).toHaveURL(/\/repos\?page=2$/);
  await expect.poll(() => names(page)).toEqual(before);

  // Going back to the first page by its button is a step of its own.
  await main(page)
    .getByRole('button', { name: say('Page précédente', 'Previous page') })
    .click();
  await expect(page).toHaveURL(/\/repos$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/repos\?page=2$/);
});

test('the panel of a repository lives in the address, and gives the focus back', async ({
  page,
}) => {
  await open(page, `${DEMO}/repos?q=quill`);
  const one = row(page, 'quillfern');
  await one.focus();
  await page.keyboard.press('Enter');
  await expect(drawer(page).getByRole('heading', { name: 'quillfern' })).toBeVisible();
  await expect(page).toHaveURL(/q=quill&repo=/);
  const address = page.url();
  await closeDrawer(page);
  await expect(page).toHaveURL(/\/repos\?q=quill$/);
  await expect(one).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(drawer(page)).toBeVisible();
  await page.goBack();
  await expect(drawer(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/repos\?q=quill$/);

  // A bookmark opens it, and closing it stays on the page.
  await open(page, address);
  await expect(drawer(page).getByRole('heading', { name: 'quillfern' })).toBeVisible();
  await closeDrawer(page);
  await expect(page).toHaveURL(/\/repos\?q=quill$/);
});

test('a demonstration hides a repository, and gives it back where it was', async ({
  page,
  say,
}, testInfo) => {
  const address = own(testInfo.parallelIndex);
  const { repos } = await figures(page, address);
  const target = repos.find(({ name }) => name === 'quillfern')!;
  try {
    await open(page, `${address}/repos`);
    const inTable = await names(page);
    const onMap = await marks(page);
    expect(onMap).toHaveLength(repos.length);
    await row(page, target.name).focus();
    await page.keyboard.press('Enter');
    await expect(drawer(page).getByRole('button', { name: say('Épingler', 'Pin') })).toHaveCount(0);
    await drawer(page)
      .getByRole('button', { name: say('Masquer', 'Hide') })
      .click();
    await expect(drawer(page)).toHaveCount(0);
    await expect(row(page, target.name)).toHaveCount(0);
    await inAll(page, say, repos.length - 1);
    await expect(page).not.toHaveURL(/repo=/);
    await page.getByRole('button', { name: say('Annuler', 'Undo') }).click();
    await expect(row(page, target.name)).toHaveCount(1);
    expect(await names(page)).toEqual(inTable);
    expect(await marks(page)).toEqual(onMap);
  } finally {
    const undone = await page.request.patch(
      `${address}/api/repos/${encodeURIComponent(target.id)}`,
      { data: { follow: 'auto' } }
    );
    expect(undone.ok()).toBe(true);
  }
});

test('a quiet repository says the threshold that was chosen', async ({ page, say }, testInfo) => {
  const address = own(testInfo.parallelIndex);
  const keep = async (watchDays: number) => {
    const res = await page.request.patch(`${address}/api/settings`, {
      data: { rules: { watchDays } },
    });
    expect(res.ok()).toBe(true);
  };
  try {
    await keep(30);
    await open(page, `${address}/repos`);
    await expect(row(page, 'basement-stacks')).toContainText(
      say('sans activité depuis 30 jours', 'idle for 30 days')
    );
  } finally {
    await keep(90);
  }
});

/** What the demonstration does not have: 133 repositories, long names everywhere. */
async function crowded(page: Page) {
  const spaces = Array.from({ length: 8 }, (_, i) => ({
    id: String(i),
    name: `A space with a long name ${i}`.slice(0, 30),
  }));
  await page.route(/api\/pages\/repos/, async (route) => {
    const response = await route.fetch();
    const answer = (await response.json()) as ReposResponse;
    const repos = Array.from({ length: 133 }, (_, i) => ({
      ...answer.repos[i % answer.repos.length]!,
      id: `many/${i}`,
      name: `${answer.repos[i % answer.repos.length]!.name}-with-a-very-long-name-that-goes-on-${i}`,
      spaceId: String(i % 8),
    }));
    const sources = answer.context.sources.map((source) => ({
      ...source,
      name: `${source.name}, the one of the team that answers at night`,
    }));
    await route.fulfill({
      response,
      json: {
        repos,
        urgent: repos.map(({ id }) => id),
        elsewhere: answer.elsewhere,
        context: { ...answer.context, spaces, sources },
      },
    });
  });
}

test('133 repositories and long names never make the page scroll sideways', async ({
  page,
  say,
}) => {
  test.setTimeout(180_000);
  await crowded(page);
  await open(page, `${DEMO}/repos`);
  await page.evaluate(() => {
    document.documentElement.dataset['textSize'] = 'xl';
  });
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(rows(page)).toHaveCount(PAGE_SIZE);
    await inAll(page, say, 133);
    const beyond = await page.evaluate(() => {
      const page = document.querySelector('main')!;
      return [document.documentElement, page].filter((one) => one.scrollWidth > one.clientWidth)
        .length;
    });
    expect(beyond, `at ${width}`).toBe(0);
  }
});

test('the panel pins a repository and moves it to a space', async ({ page, say }, testInfo) => {
  test.slow();
  const address = `http://sources${testInfo.parallelIndex}:8080`;
  const forge = `http://github-panel-${testInfo.project.name}:8080`;
  const send = async (method: 'post' | 'put' | 'patch' | 'delete', path: string, data = {}) => {
    const res = await page.request[method](`${address}${path}`, { data });
    expect(res.ok(), `${method} ${path}`).toBe(true);
    return res;
  };
  await send('post', '/api/sources', {
    kind: 'github',
    name: 'Work',
    baseUrl: forge,
    publicUrl: forge,
    token: TOKEN,
    owners: [{ login: 'acme', mode: 'involved' }],
    everyMinutes: 10,
  });
  let repo: string | undefined;
  try {
    const sources = async () =>
      (await (await page.request.get(`${address}/api/sources`)).json()) as SourceView[];
    await expect
      .poll(async () => (await sources())[0]!.lastSuccessAt, { timeout: 20_000 })
      .not.toBeNull();
    await send('post', '/api/spaces', { name: 'Home' });
    const { repos } = await figures(page, address);
    repo = repos.at(-1)!.id;
    const name = repos.at(-1)!.name;

    await open(page, `${address}/repos?repo=${encodeURIComponent(repo)}`);
    const pin = drawer(page).getByRole('button', { name: say('Épingler', 'Pin'), exact: true });
    await expect(pin).toHaveAttribute('aria-pressed', 'false');
    await pin.click();
    await expect(pin).toHaveAttribute('aria-pressed', 'true');
    const space = drawer(page).getByRole('combobox', { name: say('Espace', 'Space') });
    await expect(space).toHaveValue('auto');
    await space.selectOption({ label: 'Home' });
    await expect(space).not.toHaveValue('auto');
    await closeDrawer(page);
    await expect(rows(page).first()).toContainText(name);
    await expect(rows(page).first()).toContainText(say('Épinglé', 'Pinned'));
    await expect(row(page, name)).toContainText('Home');

    await open(page, `${address}/repos?repo=${encodeURIComponent(repo)}`);
    await expect(pin).toHaveAttribute('aria-pressed', 'true');
    await space.selectOption('none');
    await closeDrawer(page);
    await expect(row(page, name)).not.toContainText('Home');
    const settings = (await (
      await page.request.get(`${address}/api/repos`)
    ).json()) as RepoSetting[];
    expect(settings.find(({ id }) => id === repo)!.choice).toMatchObject({
      pinned: true,
      space: 'none',
    });
  } finally {
    // What I chose outlives the source: it would be on the next one of this instance.
    if (repo) {
      await send('patch', `/api/repos/${encodeURIComponent(repo)}`, {
        pinned: false,
        space: 'auto',
      });
    }
    const spaces = (await (
      await page.request.get(`${address}/api/spaces`)
    ).json()) as SpaceSetting[];
    for (const { id } of spaces) await send('delete', `/api/spaces/${id}`);
    for (const { id } of (await (
      await page.request.get(`${address}/api/sources`)
    ).json()) as SourceView[]) {
      await send('delete', `/api/sources/${id}`);
    }
  }
});
