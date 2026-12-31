import { type Page, expect } from '@playwright/test';
import { DEFAULT_SETTINGS } from '../../src/shared/settings.ts';
import type { SourceView } from '../../src/shared/sources.ts';
import type { SpaceSetting } from '../../src/shared/spaces.ts';
import { open, test as base } from './fixtures.ts';
import { TOKEN } from './forge.ts';

/** The real instance of this worker, left without a source or a space. */
const test = base.extend<{ instance: { url: string; add: () => Promise<void> } }>({
  instance: async ({ page }, use, { parallelIndex, project }) => {
    // Its own name of the fake forge, and so its own allowance of searches: see devctl.
    const forge = `http://github-spaces-${project.name}:8080`;
    const url = `http://sources${parallelIndex}:8080`;
    const get = async <T>(path: string) =>
      (await page.request.get(`${url}${path}`)).json() as Promise<T>;
    await use({
      url,
      async add() {
        const res = await page.request.post(`${url}/api/sources`, {
          data: {
            kind: 'github',
            name: 'Work',
            baseUrl: forge,
            publicUrl: forge,
            token: TOKEN,
            owners: ['acme', 'ann'].map((login) => ({ login, mode: 'all' })),
            everyMinutes: 10,
          },
        });
        expect(res.status()).toBe(201);
        await expect
          .poll(async () => (await get<SourceView[]>('/api/sources'))[0]!.lastSuccessAt, {
            timeout: 20_000,
          })
          .not.toBeNull();
      },
    });
    const drop = async (path: string) =>
      expect((await page.request.delete(`${url}${path}`, { data: {} })).ok()).toBe(true);
    for (const { id } of await get<SpaceSetting[]>('/api/spaces')) await drop(`/api/spaces/${id}`);
    for (const { id } of await get<SourceView[]>('/api/sources')) await drop(`/api/sources/${id}`);
    const res = await page.request.patch(`${url}/api/settings`, {
      data: { appearance: DEFAULT_SETTINGS.appearance },
    });
    expect(res.ok()).toBe(true);
  },
});

type Say = (fr: string, en: string) => string;

/** The browser itself writes each refusal in the console: takes those out, and wants at least one. */
async function wasRefused(said: string[], status: number) {
  const isRefusal = (line: string) => line.includes(`status of ${status}`);
  await expect.poll(() => said.some(isRefusal)).toBe(true);
  said.splice(0, said.length, ...said.filter((line) => !isRefusal(line)));
}

const main = (page: Page) => page.locator('main');
const card = (page: Page, title: string) =>
  main(page)
    .locator('section')
    .filter({ has: page.getByRole('heading', { level: 2, name: title, exact: true }) });
const spaceRows = (page: Page) => main(page).locator('ol > li');
const spaceRow = (page: Page, name: string) =>
  spaceRows(page).filter({ has: page.getByText(name, { exact: true }) });
const newName = (page: Page, say: Say) =>
  page.getByRole('textbox', { name: say('Nom du nouvel espace', 'Name of the new space') });
/** The filter at the top of a page. */
const filter = (page: Page, say: Say) =>
  main(page).getByRole('radiogroup', { name: say('Espace', 'Space'), exact: true });
const choice = (page: Page, name: string) => main(page).getByRole('radio', { name, exact: true });

async function create(page: Page, say: Say, name: string) {
  await newName(page, say).fill(name);
  await newName(page, say).press('Enter');
  await expect(spaceRow(page, name)).toBeVisible();
  await expect(newName(page, say)).toHaveValue('');
}

/** By the links of the page, so that nothing is loaded again. */
async function follow(page: Page, width: number, name: string | RegExp) {
  if (width < 1000) await page.locator('header button').first().click();
  await page
    .getByRole('navigation', { name: /^(Navigation principale|Main navigation)$/ })
    .getByRole('link', { name })
    .click();
  await expect(main(page).locator('[aria-busy="true"]')).toHaveCount(0);
}

const tab = (page: Page, name: string) =>
  main(page).getByRole('navigation').getByRole('link', { name, exact: true });

/** The rows of the table of the repositories, or its cards on a phone. */
const repoRows = (page: Page) => main(page).locator('[data-row-key]').filter({ visible: true });

test('spaces are created, filled, ordered, renamed and deleted, and every page follows', async ({
  page,
  instance,
  say,
  said,
  viewport,
}) => {
  test.slow();
  const { url } = instance;
  const width = viewport!.width;
  const [home, work, none] = ['Home', 'Work', say('Aucun', 'None')];
  const settings = say('Réglages', 'Settings');
  const repositories = say('Dépôts', 'Repositories');
  const spaces = say('Espaces', 'Spaces');
  const all = say('Tout', 'All');
  await instance.add();

  await open(page, `${url}/repos`);
  await expect(filter(page, say)).toHaveCount(0);
  await expect(repoRows(page)).toHaveCount(3);

  await test.step('the first space brings the filter, without a reload', async () => {
    await follow(page, width, settings);
    await tab(page, spaces).click();
    await expect(main(page)).toContainText(say('Un espace regroupe', 'A space is a group'));
    await expect(newName(page, say)).toHaveValue('');
    await create(page, say, home);
    await expect(newName(page, say)).toBeFocused();

    // Under its field on a narrow screen, level with it on a wide one.
    const boxes = async (at: number) => {
      await page.setViewportSize({ width: at, height: 900 });
      const button = main(page).getByRole('button', { name: say('Créer', 'Create'), exact: true });
      return Promise.all([newName(page, say).boundingBox(), button.boundingBox()]);
    };
    const [narrow, under] = await boxes(412);
    expect(under!.y).toBeGreaterThanOrEqual(narrow!.y + narrow!.height);
    const [wide, beside] = await boxes(1440);
    expect(Math.abs(beside!.y - wide!.y)).toBeLessThanOrEqual(1);
    await page.setViewportSize(viewport!);
    await follow(page, width, repositories);
    await expect(filter(page, say)).toBeVisible();
  });

  await test.step('a name already taken is refused before it is sent', async () => {
    await follow(page, width, settings);
    await tab(page, spaces).click();
    await create(page, say, work);
    const sent: string[] = [];
    const note = (request: { method: () => string }) => sent.push(request.method());
    page.on('request', note);
    await newName(page, say).fill(' HOME ');
    await newName(page, say).press('Enter');
    await expect(newName(page, say)).toHaveAccessibleDescription(
      say('Ce nom est déjà pris.', 'This name is already taken.')
    );
    await expect(newName(page, say)).toHaveValue(' HOME ');
    expect(sent).not.toContain('POST');
    page.off('request', note);
    await newName(page, say).fill('');
  });

  await test.step('an owner in one space, one of its repositories in another', async () => {
    await main(page)
      .getByRole('combobox', { name: say('Espace de acme', 'Space of acme') })
      .selectOption(home);
    await expect(spaceRow(page, home).getByRole('link')).toHaveAttribute('data-count', '2');

    await tab(page, repositories).click();
    const select = main(page).getByRole('combobox', {
      name: say('acme/widget-2 : espace', 'acme/widget-2: space'),
    });
    await expect(select).toHaveValue('auto');
    await expect(select.locator('option:checked')).toHaveText(
      say(`Espace du propriétaire (${home})`, `Owner’s space (${home})`)
    );
    await select.selectOption(work);
    await main(page)
      .getByRole('button', { name: say('Annuler', 'Undo') })
      .click();
    await expect(select).toHaveValue('auto');
    await expect(select).toBeFocused();
    await select.selectOption(work);

    await tab(page, spaces).click();
    for (const name of [home, work]) {
      await expect(spaceRow(page, name).getByRole('link')).toHaveAttribute('data-count', '1');
    }
  });

  await test.step('the two spaces and what is in none make up all', async () => {
    for (const name of [home, work]) {
      await spaceRow(page, name).getByRole('link').click();
      await expect(choice(page, name)).toBeChecked();
      await expect(repoRows(page)).toHaveCount(1);
      await follow(page, width, settings);
      await tab(page, spaces).click();
    }
    await follow(page, width, repositories);
    await choice(page, all).click();
    // widget-3, of `ann`, is in neither.
    await expect(repoRows(page)).toHaveCount(3);
  });

  await test.step('renaming keeps the address of an open filter', async () => {
    await choice(page, work).click();
    const id = new URL(page.url()).searchParams.get('space')!;
    await follow(page, width, settings);
    await tab(page, spaces).click();
    await spaceRow(page, work)
      .getByRole('button', { name: new RegExp(say('^Renommer', '^Rename')) })
      .click();
    const field = main(page).getByRole('textbox', {
      name: say(`Nouveau nom de ${work}`, `New name of ${work}`),
    });
    await expect(field).toBeFocused();
    await field.fill(home.toLowerCase());
    await field.press('Enter');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await field.fill('Office');
    await field.press('Enter');
    await expect(
      spaceRow(page, 'Office').getByRole('button', {
        name: new RegExp(say('^Renommer', '^Rename')),
      })
    ).toBeFocused();
    expect(new URL(page.url()).searchParams.get('space')).toBe(id);
    await follow(page, width, repositories);
    await expect(choice(page, 'Office')).toBeChecked();
    await choice(page, all).click();
  });

  await test.step('the focus follows the space that moves', async () => {
    await follow(page, width, settings);
    await tab(page, spaces).click();
    const up = main(page).getByRole('button', {
      name: say('Monter Office', 'Move Office up'),
    });

    // A refused order must not send the focus to its arrow at the next change of the list.
    await page.route(`${url}/api/spaces/order`, (route) =>
      route.fulfill({ status: 400, json: { error: 'invalid_input' } })
    );
    await up.press('Enter');
    await expect(main(page)).toContainText(
      say('Le serveur a refusé cette valeur', 'The server rejected this value')
    );
    await create(page, say, 'Extra');
    await expect(newName(page, say)).toBeFocused();
    await wasRefused(said, 400);
    await page.unroute(`${url}/api/spaces/order`);
    const list = (await (await page.request.get(`${url}/api/spaces`)).json()) as SpaceSetting[];
    const extra = list.find(({ name }) => name === 'Extra')!;
    await page.request.delete(`${url}/api/spaces/${extra.id}`, { data: {} });
    await open(page, `${url}/settings/spaces`);

    await up.press('Enter');
    await expect(spaceRows(page)).toContainText(['Office', home]);
    await expect(up).toBeFocused();
    await expect(up).toHaveAttribute('aria-disabled', 'true');
    await follow(page, width, repositories);
    await expect(filter(page, say).getByRole('radio')).toHaveCount(3);
    await expect(filter(page, say)).toHaveText(new RegExp(`${all}.*Office.*${home}`));
  });

  await test.step('one tab deletes what the other renames: the second says so', async () => {
    const other = await page.context().newPage();
    await open(other, `${url}/settings/spaces`);
    await spaceRow(other, 'Office')
      .getByRole('button', { name: new RegExp(say('^Renommer', '^Rename')) })
      .click();

    await follow(page, width, settings);
    await tab(page, spaces).click();
    const remove = spaceRow(page, 'Office').getByRole('button', {
      name: new RegExp(say('^Supprimer', '^Delete')),
    });
    await remove.click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText(
      say('Ses dépôts ne sont pas touchés', 'Its repositories are not touched')
    );
    await dialog.getByRole('button', { name: say('Supprimer', 'Delete'), exact: true }).click();
    await expect(spaceRows(page)).toHaveCount(1);
    await expect(
      main(page).getByRole('heading', { level: 2, name: say('Mes espaces', 'My spaces') })
    ).toBeFocused();
    // widget-2 is back with its owner.
    await expect(spaceRow(page, home).getByRole('link')).toHaveAttribute('data-count', '2');

    const field = other.getByRole('textbox', {
      name: say('Nouveau nom de Office', 'New name of Office'),
    });
    await field.fill('Studio');
    await field.press('Enter');
    await expect(other.getByRole('alert').filter({ hasText: /.+/ })).toContainText(
      say('Cet espace n’existe plus', 'This space no longer exists')
    );
    await expect(spaceRows(other)).toHaveCount(1);
    await other.close();
  });

  await test.step('a bookmark on a space that is gone shows all, on every page', async () => {
    for (const path of ['/overview', '/inbox', '/repos', '/repos/stock', '/bots']) {
      await page.goto(`${url}${path}?space=999`);
      await expect(choice(page, all), path).toBeChecked();
      await expect(page, path).not.toHaveURL(/space=/);
      expect(new URL(page.url()).pathname).toBe(path);
    }
    await wasRefused(said, 400);
  });

  await test.step('eight long names fit on a phone, in larger text', async () => {
    const res = await page.request.patch(`${url}/api/settings`, {
      data: { appearance: { textSize: 'xl' } },
    });
    expect(res.ok()).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, `${url}/settings/spaces`);
    // 30 characters each, the most a name takes.
    const long = (i: number) => `Projets personnels à suivre ${i}`.padEnd(30, 'x');
    for (let i = 1; i < 7; i++) await create(page, say, long(i));
    // The eighth takes the form with it.
    await newName(page, say).fill(long(7));
    await newName(page, say).press('Enter');
    await expect(spaceRow(page, long(7))).toBeVisible();
    await expect(newName(page, say)).toHaveCount(0);
    await expect(main(page)).toContainText(say('Huit espaces au plus', 'Eight spaces at most'));
    await expect(
      main(page).getByRole('heading', { level: 2, name: say('Mes espaces', 'My spaces') })
    ).toBeFocused();
    // Polled: the layout follows a change of width.
    const fits = (where: string) =>
      expect
        .poll(
          () =>
            page.evaluate(
              () => document.documentElement.scrollWidth - document.documentElement.clientWidth
            ),
          { message: where }
        )
        .toBe(0);
    await fits('the spaces');
    for (const row of await spaceRows(page).all()) {
      for (const button of await row.getByRole('button').all()) {
        const box = (await button.boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(390);
      }
    }
    await open(page, `${url}/settings/repos`);
    await fits('the repositories');
    // The filter shares its row with the period and the other controls.
    for (const path of ['/overview', '/repos', '/repos/stock', '/bots']) {
      await open(page, `${url}${path}`);
      for (const width of [390, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(filter(page, say).getByRole('radio'), path).toHaveCount(9);
        await fits(`${path} at ${width}`);
      }
    }
    await page.setViewportSize(viewport!);
  });

  await test.step('an owner whose source is gone can still be taken out', async () => {
    const sources = (await (await page.request.get(`${url}/api/sources`)).json()) as SourceView[];
    for (const { id } of sources) {
      expect((await page.request.delete(`${url}/api/sources/${id}`, { data: {} })).ok()).toBe(true);
    }
    await open(page, `${url}/settings/spaces`);
    const owners = card(page, say('Propriétaires', 'Owners'));
    await expect(owners.getByRole('listitem')).toHaveCount(1);
    await owners
      .getByRole('combobox', { name: say('Espace de acme', 'Space of acme') })
      .selectOption(none);
    await expect(owners.getByRole('listitem')).toHaveCount(0);
    await expect(
      main(page).getByRole('heading', { level: 2, name: say('Propriétaires', 'Owners') })
    ).toBeFocused();
  });

  await test.step('the last space takes the filter with it', async () => {
    const list = (await (await page.request.get(`${url}/api/spaces`)).json()) as SpaceSetting[];
    for (const { id } of list.slice(1)) {
      await page.request.delete(`${url}/api/spaces/${id}`, { data: {} });
    }
    await open(page, `${url}/settings/spaces?space=${list[0]!.id}`);
    await spaceRows(page)
      .getByRole('button', { name: new RegExp(say('^Supprimer', '^Delete')) })
      .click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: say('Supprimer', 'Delete'), exact: true })
      .click();
    await expect(main(page)).toContainText(say('Un espace regroupe', 'A space is a group'));
    await expect(page).toHaveURL(`${url}/settings/spaces`);
    await follow(page, width, repositories);
    await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible();
    await expect(filter(page, say)).toHaveCount(0);
  });
});

test('a demonstration shows its spaces and writes none', async ({ page, say }) => {
  const sent: string[] = [];
  page.on('request', (request) => sent.push(request.method()));
  await open(page, 'http://demo:8080/settings/spaces');
  await expect(spaceRows(page)).toHaveCount(2);
  await newName(page, say).fill('Side');
  await newName(page, say).press('Enter');
  await expect(newName(page, say)).toHaveAccessibleDescription(
    new RegExp(say('Pas dans la démonstration', 'Not in the demonstration'))
  );
  await expect(newName(page, say)).toHaveValue('Side');
  expect(sent.filter((method) => method !== 'GET')).toEqual([]);
});
