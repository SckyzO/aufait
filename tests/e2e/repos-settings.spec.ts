import { type Page, expect } from '@playwright/test';
import { DEFAULT_SETTINGS, type Settings } from '../../src/shared/settings.ts';
import type { RepoSetting, SourceView } from '../../src/shared/sources.ts';
import { open, test as base } from './fixtures.ts';
import { FORGE, TOKEN } from './forge.ts';

/** The instance of this worker, with a source added, and left as it was. */
const test = base.extend<{ instance: { url: string; add: (owners?: string[]) => Promise<void> } }>({
  instance: async ({ page }, use, { parallelIndex, project, title }) => {
    // Its own name of the fake forge, and so its own allowance of searches: see devctl.
    const forge = `http://github-${title.split(' ')[1]}-${project.name}:8080`;
    const url = `http://sources${parallelIndex}:8080`;
    const get = async <T>(path: string) =>
      (await page.request.get(`${url}${path}`)).json() as Promise<T>;
    await use({
      url,
      async add(owners = ['acme']) {
        const res = await page.request.post(`${url}/api/sources`, {
          data: {
            kind: 'github',
            name: 'Work',
            baseUrl: forge,
            publicUrl: forge,
            token: TOKEN,
            owners: owners.map((login) => ({ login, mode: 'involved' })),
            everyMinutes: 10,
          },
        });
        expect(res.status()).toBe(201);
        // A first collection, to have something to follow.
        await expect
          .poll(async () => (await get<SourceView[]>('/api/sources'))[0]!.lastSuccessAt, {
            timeout: 20_000,
          })
          .not.toBeNull();
      },
    });
    for (const { id } of await get<SourceView[]>('/api/sources')) {
      const res = await page.request.delete(`${url}/api/sources/${id}`, { data: {} });
      expect(res.ok()).toBe(true);
    }
    const settings: Pick<Settings, 'repos' | 'alerts'> = DEFAULT_SETTINGS;
    const res = await page.request.patch(`${url}/api/settings`, {
      data: { repos: settings.repos, alerts: settings.alerts },
    });
    expect(res.ok()).toBe(true);
  },
});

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
const row = (page: Page, name: string) =>
  main(page)
    .getByRole('listitem')
    .filter({ has: page.getByText(name, { exact: true }) });
const mark = (page: Page, name: string) =>
  page.getByRole('button', { name: new RegExp(`^${name}, `) });

test('a mode says what it gives, shows at once on the map, and can be undone', async ({
  page,
  instance,
  say,
}) => {
  test.slow();
  // Nothing of `widget-3`, of my own account, involves me.
  await instance.add(['acme', 'ann']);
  await open(page, `${instance.url}/`);
  await expect(mark(page, 'widget-1')).toBeVisible();
  await expect(mark(page, 'widget-3')).toHaveCount(0);

  await open(page, `${instance.url}/settings/repos`);
  const mine = card(page, 'ann');
  const mode = mine.getByLabel(say('ann : quoi suivre', 'ann: what to follow'), { exact: true });
  await expect(mode).toHaveValue('involved');
  await expect(row(page, 'widget-3')).toContainText(say('Non suivi', 'Not followed'));
  await mode.selectOption('all');
  await expect(row(page, 'widget-3')).toContainText(say('Suivi en entier', 'Followed in full'));
  await expect(mine).toContainText(say('1 dépôt suivi en entier', '1 repository followed in full'));
  await expect(row(page, 'widget-3')).not.toContainText(say('lecture', 'Being read'), {
    timeout: 20_000,
  });
  await open(page, `${instance.url}/`);
  await expect(mark(page, 'widget-3')).toBeVisible();

  await open(page, `${instance.url}/settings/repos`);
  await mode.selectOption('manual');
  await expect(row(page, 'widget-3')).toContainText(say('Non suivi', 'Not followed'));
  await main(page)
    .getByRole('button', { name: say('Annuler', 'Undo') })
    .click();
  await expect(mode).toHaveValue('all');
  await expect(mode).toBeFocused();
  await expect(row(page, 'widget-3')).toContainText(say('Suivi en entier', 'Followed in full'));
});

test('a hidden repository leaves every list, and comes back', async ({ page, instance, say }) => {
  test.slow();
  await instance.add();
  await open(page, `${instance.url}/settings/repos`);
  const choice = main(page).getByLabel(
    say('acme/widget-1 : quoi suivre', 'acme/widget-1: what to follow')
  );
  await choice.selectOption('hidden');
  await expect(main(page)).toContainText(say('quittent toutes les listes', 'leave every list'));
  await expect(row(page, 'widget-1')).toContainText(say('Mon exception', 'My exception'));
  // A short choice can stay beside the name: the pin must not wrap without it.
  const pin = row(page, 'widget-1').getByRole('button');
  const [list, button] = await Promise.all([choice.boundingBox(), pin.boundingBox()]);
  expect(Math.abs(list!.y + list!.height / 2 - (button!.y + button!.height / 2))).toBeLessThan(1);
  await open(page, `${instance.url}/`);
  await expect(main(page)).not.toContainText('Widget of the test to look at');
  await expect(mark(page, 'widget-1')).toHaveCount(0);
  await open(page, `${instance.url}/inbox`);
  await expect(main(page)).not.toContainText('Widget of the test to look at');

  await open(page, `${instance.url}/settings/repos`);
  await expect(choice).toHaveValue('hidden');
  // Only my exceptions, with the keyboard.
  const only = main(page).getByRole('switch', {
    name: say('Seulement mes exceptions', 'Only my exceptions'),
  });
  await only.press('Space');
  const rows = main(page).getByRole('listitem');
  await expect(rows).toHaveCount(1);

  // No longer an exception, the row stays while I am on it, and so can be undone.
  await choice.focus();
  await choice.selectOption('auto');
  await expect(row(page, 'widget-1')).not.toContainText(say('Mon exception', 'My exception'));
  await expect(rows).toHaveCount(1);
  await expect(choice).toBeFocused();
  await main(page)
    .getByRole('button', { name: say('Annuler', 'Undo') })
    .click();
  await expect(choice).toHaveValue('hidden');
  await expect(choice).toBeFocused();
  await choice.selectOption('auto');
  // Forgotten once the filter is asked again.
  await only.press('Space');
  await only.press('Space');
  await expect(rows).toHaveCount(0);
  await only.press('Space');
  await expect(row(page, 'widget-1')).not.toContainText(say('Mon exception', 'My exception'));
  await open(page, `${instance.url}/`);
  await expect(main(page)).toContainText('Widget of the test to look at');
});

test('a choice the server refuses goes back, and says so', async ({
  page,
  instance,
  say,
  said,
}) => {
  test.slow();
  await instance.add();
  await page.route(`${instance.url}/api/repos/**`, (route) =>
    route.fulfill({ status: 500, json: { error: 'internal' } })
  );
  await open(page, `${instance.url}/settings/repos`);
  const choice = main(page).getByLabel(
    say('acme/widget-1 : quoi suivre', 'acme/widget-1: what to follow')
  );
  await choice.selectOption('hidden');
  await expect(main(page)).toContainText(say('Erreur du serveur', 'Server error'));
  await expect(choice).toHaveValue('auto');
  await expect(main(page)).not.toContainText(say('est masqué', 'is hidden'));
  await wasRefused(said, 500);
});

/** What no collection of the fake forge gives: 300 repositories, in states of every kind. */
async function manyRepos(page: Page, url: string) {
  const owners = ['acme', 'globex', 'initech'];
  const repos: RepoSetting[] = Array.from({ length: 300 }, (_, i) => ({
    id: `github.com/${i}`,
    sourceId: '1',
    owner: owners[i % 3]!,
    name: `widget-${String(i).padStart(3, '0')}`,
    archived: i % 25 === 3,
    fork: i % 40 === 4,
    readable: i !== 6,
    read: i !== 9,
    follow: i % 25 === 3 ? null : i % 3 === 1 ? 'mine' : 'full',
    choice: { follow: i === 12 ? 'full' : 'auto', pinned: i === 12, space: 'auto' },
  }));
  await page.route(`${url}/api/repos`, (route) => route.fulfill({ json: repos }));
  await page.route(`${url}/api/sources`, async (route) => {
    const res = await route.fetch();
    const [source] = (await res.json()) as SourceView[];
    const modes = ['all', 'involved', 'manual'] as const;
    await route.fulfill({
      response: res,
      json: [
        {
          ...source!,
          id: '1',
          paused: false,
          problem: null,
          owners: owners.map((login, i) => ({ login, kind: 'org', mode: modes[i] })),
        },
      ],
    });
  });
}

test('300 repositories are filtered and changed from the keyboard', async ({ page, say }) => {
  const url = 'http://demo:8080';
  await manyRepos(page, url);
  await open(page, `${url}/settings/repos`);
  await expect(main(page).getByRole('listitem')).toHaveCount(300);
  await expect(row(page, 'widget-006')).toContainText(say('Illisible', 'Unreadable'));
  await expect(row(page, 'widget-009')).toContainText(say('En cours de lecture', 'Being read'));

  const search = main(page).getByRole('textbox', {
    name: say('Chercher un dépôt', 'Find a repository'),
  });
  await search.focus();
  const started = Date.now();
  await page.keyboard.type('widget-217');
  await expect(main(page).getByRole('listitem')).toHaveCount(1);
  const taken = Date.now() - started;
  test.info().annotations.push({ type: 'filter', description: `${taken} ms` });

  // A few stops after the search: what empties it, the exceptions, the mode of the owner.
  const found = main(page).getByLabel(
    say('globex/widget-217 : quoi suivre', 'globex/widget-217: what to follow')
  );
  for (let stop = 0; stop < 4; stop++) {
    if (await found.evaluate((field) => field === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect(found).toBeFocused();

  await search.fill('nothing like it');
  await expect(main(page)).toContainText(say('Aucun dépôt ne correspond', 'No repository matches'));
});

test('the heartbeat address is checked, masked, saved, then tried', async ({
  page,
  instance,
  say,
}) => {
  await open(page, `${instance.url}/settings/alerts`);
  const field = main(page).getByLabel(say('Adresse de battement', 'Heartbeat address'), {
    exact: true,
  });
  const save = main(page).getByRole('button', { name: say('Enregistrer', 'Save'), exact: true });
  const attempt = main(page).getByRole('button', { name: say('Essayer', 'Try'), exact: true });
  await expect(field).toHaveAttribute('type', 'password');
  await expect(attempt).toBeDisabled();

  await field.fill('not an address');
  await save.click();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toBeFocused();
  await expect(main(page)).toContainText(say('adresse http', 'http or https address'));

  const address = `${FORGE}/ping/made-up-key`;
  await field.fill(address);
  await expect(attempt).toBeDisabled();
  await field.press('Enter');
  await expect(main(page)).toContainText(say('Adresse enregistrée', 'Address saved'));
  await attempt.click();
  // The fake forge refuses a call without a token.
  await expect(main(page)).toContainText('code 401');
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain('made-up');

  await main(page)
    .getByRole('button', { name: say('Afficher l’adresse', 'Show the address') })
    .click();
  await expect(field).toHaveAttribute('type', 'text');
  await open(page, `${instance.url}/settings/alerts`);
  await expect(field).toHaveValue(address);
  await expect(field).toHaveAttribute('type', 'password');

  await field.fill('');
  await field.press('Enter');
  await expect(main(page)).toContainText(say('Adresse retirée', 'Address removed'));
  await expect(attempt).toBeDisabled();

  const delay = main(page).getByLabel(say('Retard toléré', 'Delay allowed'));
  await delay.selectOption({ label: say('7 jours', '7 days') });
  await open(page, `${instance.url}/settings/alerts`);
  await expect(delay).toHaveValue('10080');
});
