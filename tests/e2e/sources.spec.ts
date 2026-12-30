import { type Page, expect } from '@playwright/test';
import type { SourceView } from '../../src/shared/sources.ts';
import { open, test as base } from './fixtures.ts';
import { FORGE, FORGE_ADDED, FORGE_PENDING, PENDING, REFUSED, TOKEN } from './forge.ts';

type Instance = {
  url: string;
  /** Opens the page of the sources of this worker's own instance. */
  visit: () => Promise<void>;
  add: (fields?: Partial<Record<string, unknown>>) => Promise<SourceView>;
  sources: () => Promise<SourceView[]>;
};

/** The instance of this worker, left without any source. */
const test = base.extend<{ instance: Instance }>({
  instance: async ({ page }, use, { parallelIndex }) => {
    const url = `http://sources${parallelIndex}:8080`;
    const sources = async () =>
      (await page.request.get(`${url}/api/sources`)).json() as Promise<SourceView[]>;
    await use({
      url,
      sources,
      visit: () => open(page, `${url}/settings/sources`),
      add: async (fields = {}) => {
        const res = await page.request.post(`${url}/api/sources`, {
          data: {
            kind: 'github',
            name: 'Work',
            baseUrl: FORGE,
            publicUrl: FORGE,
            token: TOKEN,
            owners: [{ login: 'acme', mode: 'all' }],
            everyMinutes: 10,
            ...fields,
          },
        });
        expect(res.status()).toBe(201);
        return res.json() as Promise<SourceView>;
      },
    });
    for (const { id } of await sources()) {
      const res = await page.request.delete(`${url}/api/sources/${id}`, { data: {} });
      expect(res.ok()).toBe(true);
    }
  },
});

/** The browser itself writes each refusal in the console: takes those out, and wants at least one. */
async function wasRefused(said: string[], status: number) {
  const isRefusal = (line: string) => line.includes(`status of ${status}`);
  await expect.poll(() => said.some(isRefusal)).toBe(true);
  said.splice(0, said.length, ...said.filter((line) => !isRefusal(line)));
}

const main = (page: Page) => page.locator('main');
const tokenField = (page: Page) => main(page).locator('input[type="password"]');
const button = (page: Page, name: string | RegExp) => main(page).getByRole('button', { name });
const card = (page: Page, name: string) =>
  main(page)
    .locator('section')
    .filter({ has: page.getByRole('heading', { level: 2, name }) });

/** Nothing of the token is left anywhere a browser keeps things. */
async function isForgotten(page: Page, said: string[], secret: string) {
  const kept = await page.evaluate(() =>
    JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href, document.cookie])
  );
  expect(kept).not.toContain(secret);
  expect(said.join('\n')).not.toContain(secret);
}

test('a source is added, from the token to its card', async ({ page, instance, say, said }) => {
  await instance.visit();
  await main(page).getByLabel(say('Adresse de la forge', 'Address of the forge')).fill(FORGE_ADDED);
  // The radio itself is only for screen readers: its label is what one clicks.
  await main(page).getByText(say('Une organisation', 'An organization'), { exact: true }).click();
  await main(page)
    .getByLabel(say('Nom de l’organisation', 'Name of the organization'))
    .fill('acme');

  const link = main(page).getByRole('link', {
    name: say('Créer le jeton sur GitHub', 'Create the token on GitHub'),
  });
  await expect(link).toHaveAttribute(
    'href',
    /^http:\/\/github-added:8080\/settings\/personal-access/
  );
  await expect(link).toHaveAttribute('href', /target_name=acme/);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', /noreferrer/);
  await expect(main(page)).toContainText('Commit statuses');

  await expect(tokenField(page)).toHaveAttribute('autocomplete', 'off');
  // As pasted from a page, with what comes around it.
  await tokenField(page).fill(`  ${TOKEN}  `);
  await button(page, say('Tester', 'Test')).click();

  const result = main(page).getByRole('region', {
    name: say('Ce que voit ce jeton', 'What this token sees'),
  });
  await expect(result).toBeFocused();
  await expect(result).toContainText('ann');
  await expect(result).toContainText(say('Expire le', 'Expires on'));
  await expect(result.getByRole('checkbox', { name: /^acme/ })).toBeChecked();
  await expect(result.getByRole('checkbox', { name: /^ann/ })).not.toBeChecked();
  await isForgotten(page, said, TOKEN);

  await button(page, say('Enregistrer la source', 'Save the source')).click();
  await expect(card(page, 'acme').getByRole('heading', { level: 2 })).toBeFocused();
  await expect(tokenField(page)).toHaveCount(0);
  expect(await main(page).innerHTML()).not.toContain(TOKEN);
  await isForgotten(page, said, TOKEN);
  expect((await instance.sources())[0]!.owners).toEqual([
    { login: 'acme', kind: 'org', mode: 'involved' },
  ]);

  // Read without being asked, and the card follows by itself.
  await expect(card(page, 'acme')).toContainText(say('À jour', 'Up to date'), { timeout: 20_000 });
  await expect(card(page, 'acme')).toContainText(say('points sur', 'points out of'));
  await open(page, `${instance.url}/`);
  await expect(main(page)).toContainText('Widget of the test to look at');
  await expect(main(page)).toContainText('Widget of the test to review');
});

test('a refused token and a forge that is away each say what to do', async ({
  page,
  instance,
  say,
}) => {
  await instance.visit();
  const address = main(page).getByLabel(say('Adresse de la forge', 'Address of the forge'));
  await address.fill(FORGE);
  await tokenField(page).fill(REFUSED);
  await button(page, say('Tester', 'Test')).click();
  await expect(main(page)).toContainText(say('Crée un nouveau jeton', 'Create a new token'));

  await address.fill('http://nowhere:8080');
  await button(page, say('Tester', 'Test')).click();
  await expect(main(page)).toContainText(say('Vérifie l’adresse', 'Check the address'));

  // An answer about another token or forge no longer stands.
  await tokenField(page).fill(TOKEN);
  await expect(main(page)).not.toContainText(say('Vérifie l’adresse', 'Check the address'));
});

test('an address without encryption is a warning, and no refusal', async ({
  page,
  instance,
  say,
}) => {
  await instance.visit();
  const address = main(page).getByLabel(say('Adresse de la forge', 'Address of the forge'));
  const warning = main(page)
    .getByRole('status')
    .filter({ hasText: say('le jeton circule en clair', 'the token travels unencrypted') });
  await expect(address).toHaveValue('https://github.com');
  await expect(warning).toHaveCount(0);
  await address.fill(FORGE);
  await expect(warning).toBeVisible();
  await address.fill('http://localhost:3000');
  await expect(warning).toHaveCount(0);

  await address.fill(FORGE);
  await tokenField(page).fill(TOKEN);
  await button(page, say('Tester', 'Test')).click();
  await expect(button(page, say('Enregistrer la source', 'Save the source'))).toBeEnabled();
});

test('what is missing is said under its field', async ({ page, instance, say }) => {
  await instance.visit();
  await button(page, say('Tester', 'Test')).click();
  await expect(tokenField(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(tokenField(page)).toBeFocused();
  await expect(main(page)).toContainText(say('Colle le jeton', 'Paste the token'));
});

test('a token that waits for an approval can be saved', async ({ page, instance, say }) => {
  await instance.visit();
  await main(page)
    .getByLabel(say('Adresse de la forge', 'Address of the forge'))
    .fill(FORGE_PENDING);
  await tokenField(page).fill(PENDING);
  await button(page, say('Tester', 'Test')).click();
  await expect(main(page)).toContainText(
    say('Vérifie l’accès aux dépôts', 'Check access to the repositories')
  );
  await main(page).getByLabel(say('Organisation à lire', 'Organization to read')).fill('acme');
  await button(page, say('Enregistrer la source', 'Save the source')).click();
  // The first collection sees nothing: said as what was expected, not as a failure.
  await expect(card(page, 'acme')).toContainText(
    say('aufait réessaiera automatiquement', 'aufait will try again automatically'),
    { timeout: 20_000 }
  );
});

test('an owner that another source reads is said so', async ({ page, instance, say, said }) => {
  await instance.add();
  await instance.visit();
  await button(page, say('Ajouter une source', 'Add a source')).click();
  await main(page).getByLabel(say('Adresse de la forge', 'Address of the forge')).fill(FORGE);
  await tokenField(page).fill(TOKEN);
  await button(page, say('Tester', 'Test')).click();
  await expect(main(page).getByRole('checkbox', { name: /^acme/ })).toBeDisabled();
  await expect(main(page)).toContainText(say('déjà lu par une autre source', 'already read by'));

  await tokenField(page).fill(PENDING);
  await button(page, say('Tester', 'Test')).click();
  await main(page).getByLabel(say('Organisation à lire', 'Organization to read')).fill('acme');
  await button(page, say('Enregistrer la source', 'Save the source')).click();
  await expect(main(page)).toContainText(
    say('Une autre source lit déjà', 'Another source already reads')
  );
  await wasRefused(said, 409);
  await main(page).getByLabel(say('Organisation à lire', 'Organization to read')).fill('other');
  await button(page, say('Enregistrer la source', 'Save the source')).click();
  await expect(card(page, 'other').getByRole('heading', { level: 2 })).toBeFocused();
  await expect(main(page)).not.toContainText(
    say('Une autre source lit déjà', 'Another source already reads')
  );
});

test('a source is changed, paused and deleted', async ({ page, instance, say }) => {
  await instance.add();
  await instance.visit();
  const work = card(page, 'Work');
  await work.getByRole('button', { name: say('Modifier : Work', 'Edit: Work') }).click();
  await expect(work).toContainText(
    say('L’adresse de la forge ne change pas', 'The address of the forge cannot change')
  );
  await work.getByLabel(say('Nom de la source', 'Name of the source')).fill('Office');
  await work.getByLabel(say('Lire toutes les', 'Read every')).selectOption('30');
  await work.getByLabel(say('Prévenir avant', 'Warn before')).fill('45');
  await work.getByLabel(say('acme : quoi suivre', 'acme: what to follow')).selectOption('manual');
  await work.getByRole('button', { name: say('Enregistrer', 'Save'), exact: true }).click();
  const office = card(page, 'Office');
  await expect(office).toBeVisible();
  expect((await instance.sources())[0]).toMatchObject({
    name: 'Office',
    everyMinutes: 30,
    warnDays: 45,
    owners: [{ login: 'acme', mode: 'manual' }],
  });

  await office.getByRole('button', { name: /^(Mettre en pause|Pause)/ }).click();
  await expect(office).toContainText(say('les chiffres ne bougent plus', 'no longer move'));
  await office.getByRole('button', { name: /^(Reprendre|Resume)/ }).click();
  await office.getByRole('button', { name: /^(Actualiser|Refresh)/ }).click();
  await expect(office).toContainText(say('Demande d’actualisation', 'Asked for a refresh'));

  const remove = office.getByRole('button', { name: /^(Supprimer|Delete)/ });
  await remove.click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText(say('Rien n’est touché sur la forge', 'Nothing is touched'));
  await dialog.getByRole('button', { name: say('Annuler', 'Cancel') }).click();
  await expect(office).toBeVisible();
  await remove.click();
  await dialog.getByRole('button', { name: say('Supprimer', 'Delete'), exact: true }).click();
  await expect(office).toHaveCount(0);
  await expect(button(page, say('Ajouter une source', 'Add a source'))).toBeFocused();
  expect(await instance.sources()).toEqual([]);
});

test('two open editors save only the fields each changed', async ({ page, instance, say }) => {
  await instance.add({ publicUrl: 'https://code.example/team/' });
  const other = await page.context().newPage();
  await instance.visit();
  await open(other, `${instance.url}/settings/sources`);
  const edit = say('Modifier : Work', 'Edit: Work');
  const save = say('Enregistrer', 'Save');
  for (const tab of [page, other]) await button(tab, edit).click();
  await main(other).getByLabel(say('Lire toutes les', 'Read every')).selectOption('30');
  await main(other).getByRole('button', { name: save, exact: true }).click();
  await expect(button(other, edit)).toHaveAttribute('aria-expanded', 'false');
  await other.close();
  const links = main(page).getByLabel(say('Adresse publique', 'Public address'));
  await expect(links).toHaveValue('https://code.example/team');
  await links.fill('');
  await main(page).getByRole('button', { name: save, exact: true }).click();
  await expect(button(page, edit)).toBeFocused();
  expect((await instance.sources())[0]).toMatchObject({ everyMinutes: 30, publicUrl: FORGE });
});

test('a slow refresh is requested once and its message clears on pause', async ({
  page,
  instance,
  say,
}) => {
  const { id } = await instance.add();
  const release = Promise.withResolvers<void>();
  let requests = 0;
  await page.route(`${instance.url}/api/sources/${id}/collect`, async (route) => {
    requests++;
    await release.promise;
    await route.continue();
  });
  await instance.visit();
  const work = card(page, 'Work');
  const refresh = work.getByRole('button', { name: /^(Actualiser|Refresh)/ });
  await refresh.dblclick();
  await expect(refresh).toBeDisabled();
  release.resolve();
  const asked = say('Demande d’actualisation', 'Asked for a refresh');
  await expect(work.getByRole('status')).toContainText(asked);
  expect(requests).toBe(1);
  await work.getByRole('button', { name: /^(Mettre en pause|Pause)/ }).click();
  await expect(work.getByRole('status')).toContainText(say('En pause', 'Paused'));
  await expect(work).not.toContainText(asked);
});

test('a slow addition cannot be changed or sent twice', async ({ page, instance, say }) => {
  await instance.visit();
  await main(page).getByLabel(say('Adresse de la forge', 'Address of the forge')).fill(FORGE);
  await tokenField(page).fill(TOKEN);
  await button(page, say('Tester', 'Test')).click();
  const name = main(page).getByLabel(say('Nom de la source', 'Name of the source'));
  await name.fill('Work');
  const release = Promise.withResolvers<void>();
  let requests = 0;
  await page.route(`${instance.url}/api/sources`, async (route) => {
    if (route.request().method() === 'POST') {
      requests++;
      await release.promise;
    }
    await route.continue();
  });
  await button(page, say('Enregistrer la source', 'Save the source')).dblclick();
  await name.focus();
  await expect(name).not.toBeFocused();
  await expect(button(page, say('Tester', 'Test'))).toBeDisabled();
  release.resolve();
  await expect(card(page, 'Work').getByRole('heading', { level: 2 })).toBeFocused();
  expect(requests).toBe(1);
});

test('old answers leave changed or closed forms alone', async ({ page, instance, say }) => {
  await instance.add();
  await instance.visit();
  const add = button(page, say('Ajouter une source', 'Add a source'));
  const address = main(page).getByLabel(say('Adresse de la forge', 'Address of the forge'));
  const path = `${instance.url}/api/sources/test`;
  await add.click();
  for (const close of [false, true]) {
    await address.fill(FORGE);
    await tokenField(page).fill(TOKEN);
    const release = Promise.withResolvers<void>();
    await page.route(
      path,
      async (route) => {
        const response = await route.fetch();
        await release.promise;
        await route.fulfill({ response });
      },
      { times: 1 }
    );
    const sent = page.waitForRequest(path);
    await button(page, say('Tester', 'Test')).click();
    await sent;
    if (close) await button(page, say('Annuler', 'Cancel')).click();
    else await address.fill('https://other.example/');
    const received = page.waitForResponse(path);
    release.resolve();
    await (await received).finished();
    if (close) await expect(add).toBeFocused();
    else await expect(address).toBeFocused();
    await expect(main(page).getByRole('checkbox')).toHaveCount(0);
  }
});

test('a new address forgets the pending owner from the previous forge', async ({
  page,
  instance,
  say,
}) => {
  await instance.visit();
  const address = main(page).getByLabel(say('Adresse de la forge', 'Address of the forge'));
  const pending = main(page).getByLabel(say('Organisation à lire', 'Organization to read'));
  await address.fill(FORGE);
  await tokenField(page).fill(PENDING);
  await button(page, say('Tester', 'Test')).click();
  await pending.fill('acme');
  await address.fill(FORGE_PENDING);
  await button(page, say('Tester', 'Test')).click();
  await expect(pending).toHaveValue('');
});

test('a token is replaced', async ({ page, instance, say, said }) => {
  await instance.add();
  await instance.visit();
  const work = card(page, 'Work');
  await work
    .getByRole('button', { name: say('Remplacer le jeton : Work', 'Replace the token: Work') })
    .click();
  await tokenField(page).fill(REFUSED);
  await work.getByRole('button', { name: say('Remplacer', 'Replace'), exact: true }).click();
  await expect(work).toContainText(say('Crée un nouveau jeton', 'Create a new token'));
  await wasRefused(said, 422);

  await tokenField(page).fill(`${TOKEN} `);
  await work.getByRole('button', { name: say('Remplacer', 'Replace'), exact: true }).click();
  await expect(work).toContainText(say('Jeton remplacé', 'Token replaced'));
  await expect(tokenField(page)).toHaveValue('');
  await isForgotten(page, said, TOKEN);
});

test('a token does not outlive the page', async ({ page, instance, say }) => {
  await instance.visit();
  await tokenField(page).fill(TOKEN);
  await main(page)
    .getByRole('link', { name: say('Général', 'General') })
    .click();
  await expect(page).toHaveURL(`${instance.url}/settings`);
  await page.goBack();
  await expect(page).toHaveURL(`${instance.url}/settings/sources`);
  await expect(tokenField(page)).toHaveValue('');
});

/** What only a collection gives: the answer of the server, with these fields changed. */
async function pretend(page: Page, url: string, change: Partial<SourceView>) {
  await page.route(`${url}/api/sources`, async (route) => {
    const res = await route.fetch();
    const sources = (await res.json()) as SourceView[];
    await route.fulfill({ response: res, json: sources.map((one) => ({ ...one, ...change })) });
  });
}

test('a first collection shows its progress, without emptying a form', async ({
  page,
  instance,
  say,
}) => {
  await page.clock.install();
  await instance.add();
  const progress = { done: 34, total: 112 };
  await pretend(page, instance.url, { lastSuccessAt: null, problem: null, progress });
  await instance.visit();
  await expect(card(page, 'Work')).toContainText(
    say('34 dépôts lus sur 112', '34 repositories read out of 112')
  );
  await button(page, say('Ajouter une source', 'Add a source')).click();
  await tokenField(page).fill('half-typed');
  progress.done = 35;
  await page.clock.fastForward(5_100);
  await expect(card(page, 'Work')).toContainText(
    say('35 dépôts lus sur 112', '35 repositories read out of 112')
  );
  await expect(tokenField(page)).toHaveValue('half-typed');
});

test('a token in waiting can be used at once, or given up', async ({ page, instance, say }) => {
  const { id } = await instance.add();
  const [view] = (await instance.sources()) as [SourceView];
  const next = `${instance.url}/api/sources/${id}/token/next`;
  await pretend(page, instance.url, {
    token: { ...view.token, replacement: { missing: 12 } },
  });
  // The server has no token in waiting: it would answer 404.
  await page.route(`${next}**`, (route) => route.fulfill({ json: view }));
  await instance.visit();
  const work = card(page, 'Work');
  await expect(work).toContainText(say('12 dépôts pas encore lisibles', '12 repositories'));

  const asked = (method: string, url: string) =>
    page.waitForRequest((request) => request.method() === method && request.url() === url);
  const use = asked('POST', `${next}/use`);
  await work.getByRole('button', { name: say('Utiliser quand même', 'Use it anyway') }).click();
  await use;
  const drop = asked('DELETE', next);
  await work.getByRole('button', { name: say('Abandonner', 'Give it up') }).click();
  await drop;
});

test('a name still in its field counts as an owner', async ({ page, instance, say }) => {
  await instance.add();
  await instance.visit();
  const work = card(page, 'Work');
  const edit = work.getByRole('button', { name: say('Modifier : Work', 'Edit: Work') });
  const other = work.getByLabel(say('Autre propriétaire', 'Another owner'));
  const save = work.getByRole('button', { name: say('Enregistrer', 'Save'), exact: true });
  await edit.click();

  // Enter adds: it does not save.
  await other.fill('globex');
  await other.press('Enter');
  await expect(
    work.getByLabel(say('globex : quoi suivre', 'globex: what to follow'))
  ).toBeVisible();
  await expect(other).toHaveValue('');
  expect((await instance.sources())[0]!.owners).toHaveLength(1);

  await other.fill('not a login');
  await save.click();
  await expect(other).toBeFocused();
  await expect(other).toHaveAttribute('aria-invalid', 'true');

  await other.fill('initech');
  await save.click();
  await expect(edit).toBeFocused();
  expect((await instance.sources())[0]!.owners.map(({ login }) => login)).toEqual([
    'acme',
    'globex',
    'initech',
  ]);
});

test('a named owner that cannot be read ticks nobody else', async ({ page, instance, say }) => {
  await instance.visit();
  await main(page).getByLabel(say('Adresse de la forge', 'Address of the forge')).fill(FORGE);
  const owner = main(page).getByLabel(say('Ton identifiant', 'Your login'));
  await owner.fill('globex');
  await tokenField(page).fill(TOKEN);
  await button(page, say('Tester', 'Test')).click();
  await expect(main(page)).toContainText(
    say('Ce jeton ne voit rien chez globex', 'This token sees nothing of globex')
  );
  await expect(main(page).getByRole('checkbox', { checked: true })).toHaveCount(0);

  await owner.fill('');
  await expect(main(page).getByRole('checkbox', { checked: true })).toHaveCount(2);

  await instance.add();
  await owner.fill('acme');
  await button(page, say('Tester', 'Test')).click();
  await expect(main(page)).toContainText(
    say('Une autre source lit déjà acme', 'Another source already reads acme')
  );
  await expect(main(page).getByRole('checkbox', { checked: true })).toHaveCount(0);
});

test('the keyboard is never left nowhere', async ({ page, instance, say }) => {
  await instance.add({
    owners: ['acme', 'ann', 'globex'].map((login) => ({ login, mode: 'all' })),
  });
  await instance.visit();

  const add = button(page, say('Ajouter une source', 'Add a source'));
  await add.press('Enter');
  await expect(
    main(page).getByRole('heading', { name: say('Nouvelle source', 'New source') })
  ).toBeFocused();
  await button(page, say('Annuler', 'Cancel')).press('Enter');
  await expect(add).toBeFocused();

  const work = card(page, 'Work');
  const edit = work.getByRole('button', { name: say('Modifier : Work', 'Edit: Work') });
  await edit.press('Enter');
  await work.getByRole('button', { name: say('Annuler', 'Cancel') }).press('Enter');
  await expect(edit).toBeFocused();

  await edit.press('Enter');
  const remove = (login: string) =>
    work.getByRole('button', { name: say(`Retirer ${login}`, `Remove ${login}`) });
  const gone = say('seront effacés', 'will be erased');
  await expect(work).not.toContainText(gone);
  await remove('acme').press('Enter');
  await expect(work.getByLabel(say('ann : quoi suivre', 'ann: what to follow'))).toBeFocused();
  // Said before it is saved: it cannot be undone.
  await expect(work).toContainText(gone);
  await expect(work).toContainText(say('d’ici deux collectes', 'within two collections'));

  // Once: what is done next keeps the focus where it is.
  const last = work.getByLabel(say('globex : quoi suivre', 'globex: what to follow'));
  await last.focus();
  await last.selectOption('manual');
  await expect(last).toBeFocused();
  const other = work.getByLabel(say('Autre propriétaire', 'Another owner'));
  await other.fill('initech');
  await other.press('Enter');
  await expect(
    work.getByLabel(say('initech : quoi suivre', 'initech: what to follow'))
  ).toBeVisible();
  await expect(other).toBeFocused();
});

test('a field that is refused takes the focus', async ({ page, instance, say }) => {
  await instance.visit();
  await main(page).getByLabel(say('Adresse de la forge', 'Address of the forge')).fill(FORGE);
  await tokenField(page).fill(TOKEN);
  await button(page, say('Tester', 'Test')).click();
  const save = button(page, say('Enregistrer la source', 'Save the source'));
  const name = main(page).getByLabel(say('Nom de la source', 'Name of the source'));
  await name.fill('');
  await save.click();
  await expect(name).toBeFocused();

  for (const box of await main(page).getByRole('checkbox').all()) {
    await box.press('Space');
  }
  await name.fill('Work');
  await save.click();
  await expect(main(page).getByRole('checkbox').first()).toBeFocused();

  await instance.add({ owners: [{ login: 'ann', mode: 'all' }] });
  await instance.visit();
  const work = card(page, 'Work');
  await work.getByRole('button', { name: say('Modifier : Work', 'Edit: Work') }).click();
  const days = work.getByLabel(say('Prévenir avant', 'Warn before'));
  await days.fill('0');
  await work.getByRole('button', { name: say('Enregistrer', 'Save'), exact: true }).click();
  await expect(days).toBeFocused();
});

test('a demonstration reads its two sources and writes nothing', async ({ page, say, said }) => {
  await open(page, 'http://demo:8080/settings/sources');
  await expect(main(page).getByRole('heading', { level: 2 })).toHaveCount(2);
  const refusal = say('Pas dans la démonstration', 'Not in the demonstration');
  await button(page, say('Ajouter une source', 'Add a source')).click();
  await expect(main(page)).toContainText(refusal);
  await expect(tokenField(page)).toHaveCount(0);
  await main(page)
    .getByRole('button', { name: /^(Mettre en pause|Pause)/ })
    .first()
    .click();
  await expect(main(page).locator('section').first()).toContainText(refusal);
  await wasRefused(said, 403);
});
