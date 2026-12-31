import { readFile } from 'node:fs/promises';
import { type Locator, type Page, expect } from '@playwright/test';
import { MAX_IMPORT_BYTES } from '../../src/shared/export.ts';
import type { CycleRow, SourceView } from '../../src/shared/sources.ts';
import { DEFAULT_SETTINGS, type Settings } from '../../src/shared/settings.ts';
import type { SpaceSetting } from '../../src/shared/spaces.ts';
import { open, test as base } from './fixtures.ts';
import { FORGE, TOKEN } from './forge.ts';

type Say = (fr: string, en: string) => string;
type Instance = {
  url: string;
  visit: () => Promise<void>;
  settings: () => Promise<Settings>;
  spaces: () => Promise<string[]>;
};

const EMPTY = { app: 'aufait', version: 1, settings: {}, spaces: [], repos: [] };

/** The instance of this worker with a database of its own, left as it was found. */
const test = base.extend<{ instance: Instance }>({
  instance: async ({ page }, use, { parallelIndex }) => {
    const url = `http://sources${parallelIndex}:8080`;
    const read = async <T>(path: string) => (await page.request.get(`${url}${path}`)).json() as T;
    await use({
      url,
      visit: () => open(page, `${url}/settings/data`),
      settings: () => read<Settings>('/api/settings'),
      spaces: async () => (await read<SpaceSetting[]>('/api/spaces')).map(({ name }) => name),
    });
    for (const { id } of await read<SourceView[]>('/api/sources')) {
      const removed = await page.request.delete(`${url}/api/sources/${id}`, {
        data: {},
        timeout: 90_000,
      });
      expect(removed.ok()).toBe(true);
    }
    // No import writes over the heartbeat address.
    const reset = { alerts: { heartbeatUrl: '' } };
    expect((await page.request.patch(`${url}/api/settings`, { data: reset })).ok()).toBe(true);
    expect((await page.request.post(`${url}/api/data/import`, { data: EMPTY })).ok()).toBe(true);
  },
});

const main = (page: Page) => page.locator('main');
const button = (page: Page, name: string) => main(page).getByRole('button', { name, exact: true });
const dialog = (page: Page) => page.getByRole('alertdialog');
const fileField = (page: Page) => main(page).locator('input[type="file"]');
const json = (content: unknown, name = 'aufait.json') => ({
  name,
  mimeType: 'application/json',
  buffer: Buffer.from(typeof content === 'string' ? content : JSON.stringify(content)),
});
const replace = (page: Page, say: Say) =>
  dialog(page)
    .getByRole('button', { name: say('Remplacer', 'Replace'), exact: true })
    .click();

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

/** A source read in full. Its forge has a name of its own: an instance counts searches by host. */
async function addRead(page: Page, url: string, forge: string): Promise<SourceView> {
  const added = await page.request.post(`${url}/api/sources`, {
    data: {
      ...{ kind: 'github', name: 'Work', baseUrl: forge, publicUrl: forge, token: TOKEN },
      ...{ owners: [{ login: 'acme', mode: 'all' }], everyMinutes: 10 },
    },
  });
  expect(added.status()).toBe(201);
  const { id } = (await added.json()) as SourceView;
  const read = async () => {
    const all = (await (await page.request.get(`${url}/api/sources`)).json()) as SourceView[];
    return all.find((source) => source.id === id)!;
  };
  await expect.poll(async () => (await read()).lastSuccessAt, { timeout: 20_000 }).not.toBeNull();
  return read();
}

/** The browser itself writes each refusal in the console: takes those out, and wants at least one. */
async function wasRefused(said: string[], status: number) {
  const isRefusal = (line: string) => line.includes(`status of ${status}`);
  await expect.poll(() => said.some(isRefusal)).toBe(true);
  said.splice(0, said.length, ...said.filter((line) => !isRefusal(line)));
}

test('a demonstration shows the page, and takes nothing', async ({ page, say }) => {
  await open(page, 'http://demo:8080/settings/data');
  await expect(main(page)).toContainText(say('Dans la démonstration', 'In the demonstration'));
  await expect(fileField(page)).toHaveCount(0);
  await expect(button(page, say('Exporter', 'Export'))).toHaveCount(0);
  await expect(button(page, say('Effacer', 'Erase'))).toHaveCount(0);
  await expect(main(page)).toContainText(
    say('Aucune collecte pour l’instant.', 'No collection yet.')
  );
});

const line = (fields: Partial<CycleRow> = {}): CycleRow => ({
  ...{ startedAt: Date.UTC(2026, 0, 15, 12), endedAt: Date.UTC(2026, 0, 15, 12, 2, 5) },
  ...{ problem: null, repos: 41, items: 7, graphql: 12, rest: 30, searches: 4 },
  ...fields,
});

test('the log gives each collection of the source I choose', async ({ page, say, viewport }) => {
  const asked: (string | null)[] = [];
  // `real` has no source and `demo` collects nothing: both answers come from here.
  const sources = await (await page.request.get('http://demo:8080/api/sources')).json();
  await page.route(/api\/sources$/, (route) => route.fulfill({ json: sources }));
  await page.route(/api\/cycles/, (route) => {
    const source = new URL(route.request().url()).searchParams.get('source');
    asked.push(source);
    const short = line({ problem: 'rate_limited', endedAt: Date.UTC(2026, 0, 15, 12, 0, 0, 300) });
    return route.fulfill({ json: source === '1' ? [line(), short] : [] });
  });
  await open(page, 'http://real:8080/settings/data');
  await expect(main(page)).toContainText('2 min 5 s');
  await expect(main(page)).toContainText('< 1 s');
  await expect(main(page)).toContainText(say('Réussie', 'Succeeded'));
  await expect(main(page)).toContainText(
    say('La forge limite les requêtes pour le moment.', 'The forge is limiting requests for now.')
  );
  await expect(main(page)).toContainText(
    say('12 GraphQL, 30 REST, 4 recherches', '12 GraphQL, 30 REST, 4 searches')
  );
  // All its columns at once on a desktop: none is left to be found by scrolling sideways.
  if (viewport!.width > 1000) {
    const hidden = await main(page)
      .locator('table')
      .evaluate((table) => {
        let box = table.parentElement!;
        while (getComputedStyle(box).overflowX === 'visible') box = box.parentElement!;
        return box.scrollWidth - box.clientWidth;
      });
    expect(hidden).toBe(0);
  }
  const chooser = main(page).getByRole('combobox', { name: 'Source' });
  // Its arrow is drawn at the end of the box around it, which must end where it does.
  const loose = await chooser.evaluate(
    (field: HTMLSelectElement) => field.parentElement!.clientWidth - field.offsetWidth
  );
  expect(loose).toBeLessThanOrEqual(2);
  await chooser.selectOption('2');
  await expect(main(page)).toContainText(
    say('Aucune collecte pour l’instant.', 'No collection yet.')
  );
  expect(asked).toContain('2');
});

test('a collection that ends is added to the log within seconds', async ({ page, say }) => {
  const sources = await (await page.request.get('http://demo:8080/api/sources')).json();
  await page.route(/api\/sources$/, (route) => route.fulfill({ json: sources }));
  // It ends just after the page has read the sources, which then say nothing new for a minute.
  let ended = false;
  await page.route(/api\/cycles/, (route) => route.fulfill({ json: ended ? [line()] : [] }));
  await open(page, 'http://real:8080/settings/data');
  await expect(main(page)).toContainText(
    say('Aucune collecte pour l’instant.', 'No collection yet.')
  );
  ended = true;
  await expect(main(page)).toContainText('2 min 5 s', { timeout: 10_000 });
});

test('the export is a file to keep, without what is secret', async ({ page, say, instance }) => {
  const data = {
    general: { weeks: 26 },
    alerts: { heartbeatUrl: `${FORGE}/beat/not-in-the-file` },
  };
  expect((await page.request.patch(`${instance.url}/api/settings`, { data })).ok()).toBe(true);
  await instance.visit();
  await expect(main(page)).toContainText(say('noms de dépôts', 'names of repositories'));
  const downloading = page.waitForEvent('download');
  await button(page, say('Exporter', 'Export')).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/^aufait-\d{4}-\d{2}-\d{2}\.json$/);
  const text = await readFile(await download.path(), 'utf8');
  expect(JSON.parse(text)).toMatchObject({
    app: 'aufait',
    version: 1,
    settings: { general: { weeks: 26 } },
  });
  expect(text).not.toContain('not-in-the-file');
});

test('a large file is saved as the server wrote it, small enough to be taken back', async ({
  page,
  say,
  instance,
}) => {
  const repos = Array.from({ length: 12_000 }, (_, i) => ({
    ...{ id: `forge.example/${i}`, follow: 'auto', pinned: true, space: 'auto' },
  }));
  // Under the limit of an import as the server writes it, over it once indented.
  const written = JSON.stringify({ ...EMPTY, repos });
  await page.route(/api\/data\/export/, (route) =>
    route.fulfill({ contentType: 'application/json', body: written })
  );
  await instance.visit();
  const downloading = page.waitForEvent('download');
  await button(page, say('Exporter', 'Export')).click();
  const saved = await readFile(await (await downloading).path(), 'utf8');
  expect(Buffer.byteLength(saved)).toBeLessThanOrEqual(MAX_IMPORT_BYTES);
  expect(saved).toBe(written);

  await fileField(page).setInputFiles(json(saved, 'saved.json'));
  await replace(page, say);
  await expect(main(page)).toContainText(say('Fichier importé.', 'File imported.'));
  await expect(main(page)).toContainText(say('dépôts pas encore connus', 'repositories not known'));
});

test.describe('east of Greenwich', () => {
  test.use({ timezoneId: 'Pacific/Auckland' });

  test('the file is named after the day it is here', async ({ page, say, instance }) => {
    // Half past midnight of the 16th here, still the 15th in Greenwich.
    await page.clock.setFixedTime(Date.UTC(2026, 0, 15, 11, 30));
    await instance.visit();
    const downloading = page.waitForEvent('download');
    await button(page, say('Exporter', 'Export')).click();
    expect((await downloading).suggestedFilename()).toBe('aufait-2026-01-16.json');
  });
});

test('a file replaces what I chose, once I have said so', async ({ page, say, instance }) => {
  const change = async (weeks: number) => {
    const res = await page.request.patch(`${instance.url}/api/settings`, {
      data: { general: { weeks } },
    });
    expect(res.ok()).toBe(true);
  };
  const weeks = async () => (await instance.settings()).general.weeks;
  await change(26);
  await page.request.post(`${instance.url}/api/spaces`, { data: { name: 'Office' } });
  const saved = await (await page.request.get(`${instance.url}/api/data/export`)).text();
  await change(4);
  const [{ id }] = (await (
    await page.request.get(`${instance.url}/api/spaces`)
  ).json()) as SpaceSetting[];
  await page.request.delete(`${instance.url}/api/spaces/${id}`, { data: {} });

  await instance.visit();
  await fileField(page).setInputFiles(json(saved, 'saved.json'));
  await expect(dialog(page)).toContainText('saved.json');
  await expect(dialog(page)).toContainText(say('le mot de passe', 'the password'));
  await dialog(page)
    .getByRole('button', { name: say('Annuler', 'Cancel') })
    .click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await weeks()).toBe(4);

  // The same file again, and what is there first kept aside.
  await fileField(page).setInputFiles(json(saved, 'saved.json'));
  const downloading = page.waitForEvent('download');
  await dialog(page)
    .getByRole('button', { name: say('Exporter', 'Export'), exact: true })
    .click();
  expect((await downloading).suggestedFilename()).toMatch(/^aufait-.*\.json$/);
  await replace(page, say);
  await expect(main(page)).toContainText(say('Fichier importé.', 'File imported.'));
  await expect.poll(weeks).toBe(26);
  expect(await instance.spaces()).toEqual(['Office']);
});

test('says what of a file was not taken, in the language that it brings', async ({
  page,
  say,
  instance,
}) => {
  await instance.visit();
  const other = say('en', 'fr');
  await fileField(page).setInputFiles(
    json({
      ...EMPTY,
      settings: { general: { language: other, colour: 'blue' } },
      repos: [{ id: 'gone.example/9', follow: 'auto', pinned: true, space: 'auto' }],
    })
  );
  await replace(page, say);
  // The page is now in the other language, and still says what the file did.
  await expect(main(page)).toContainText(say('1 setting ignored.', '1 réglage ignoré.'));
  await expect(main(page)).toContainText(
    say('1 repository not known here yet', '1 dépôt pas encore connu ici')
  );
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(say('Settings', 'Réglages'));
});

/** A name with no place to break a line at. */
const LONG_NAME = `${'a_rather_long_name_'.repeat(8)}.json`;
/** What the dialog draws: its role is carried by the veil, as large as the window. */
const panel = (page: Page) => dialog(page).locator(':scope > div').last();
const overflow = (box: Locator) => box.evaluate((one) => one.scrollWidth - one.clientWidth);

test('a long file name widens neither the card nor the question', async ({ page, say }) => {
  await open(page, 'http://real:8080/settings/data');
  const card = main(page)
    .locator('section')
    .filter({
      has: page.getByRole('heading', { name: say('Exporter et importer', 'Export and import') }),
    });
  await fileField(page).setInputFiles(json('{', LONG_NAME));
  const refusal = say('n’est pas un export', 'is not an export');
  await expect(main(page).getByRole('alert').filter({ hasText: refusal })).toHaveCount(1);
  // The card cuts what passes its edge: the frame of the field is looked at, not the card.
  const around = (await card.boundingBox())!;
  const field = (await fileField(page).locator('..').boundingBox())!;
  expect(field.x + field.width).toBeLessThanOrEqual(around.x + around.width - 20);
  // Nothing is written: the question is closed with the test.
  await fileField(page).setInputFiles(json({}, LONG_NAME));
  await expect(dialog(page)).toBeVisible();
  expect(await overflow(panel(page))).toBe(0);
});

test('the question of an import keeps its buttons in sight with the largest text', async ({
  page,
}) => {
  const appearance = { ...DEFAULT_SETTINGS.appearance, textSize: 'xl' };
  await page.route(/api\/settings/, (route) =>
    route.fulfill({ json: { ...DEFAULT_SETTINGS, appearance } })
  );
  // Nothing is written: the question is closed with the test.
  await open(page, 'http://real:8080/settings/data');
  await fileField(page).setInputFiles(json({}, 'aufait-2026-01-15.json'));
  const buttons = dialog(page).getByRole('button');
  await expect(buttons).toHaveCount(4);
  const frame = (await panel(page).boundingBox())!;
  for (const one of await buttons.all()) {
    const { x, width } = (await one.boundingBox())!;
    expect(x, await one.innerText()).toBeGreaterThanOrEqual(frame.x);
    expect(x + width, await one.innerText()).toBeLessThanOrEqual(frame.x + frame.width);
  }
});

test('a refused file says why, and changes nothing', async ({ page, say, said, instance }) => {
  const res = await page.request.patch(`${instance.url}/api/settings`, {
    data: { general: { weeks: 4 } },
  });
  expect(res.ok()).toBe(true);
  await instance.visit();
  const damaged = say(
    'Ce fichier n’est pas un export d’aufait, ou il est abîmé.',
    'This file is not an export of aufait, or it is damaged.'
  );
  const alert = (text: string) => main(page).getByRole('alert').filter({ hasText: text });

  await fileField(page).setInputFiles(json('{"app":'));
  await expect(alert(damaged)).toHaveCount(1);
  await expect(dialog(page)).toHaveCount(0);
  await fileField(page).setInputFiles(json(' '.repeat(1024 * 1024 + 1), 'large.json'));
  await expect(alert(say('dépasse 1 Mo', 'larger than 1 MB'))).toHaveCount(1);
  await expect(dialog(page)).toHaveCount(0);

  await fileField(page).setInputFiles(json({ app: 'aufait', version: 2 }));
  await replace(page, say);
  await expect(alert(say('une autre version', 'Another version'))).toHaveCount(1);
  await fileField(page).setInputFiles(json({ ...EMPTY, spaces: 'none' }));
  await replace(page, say);
  await expect(alert(damaged)).toHaveCount(1);
  await wasRefused(said, 400);
  expect((await instance.settings()).general.weeks).toBe(4);
});

test('erases what was collected, which is then read again', async ({
  page,
  say,
  instance,
}, testInfo) => {
  // A name of its own: an instance counts its searches by host.
  const forge = `http://github-data-${testInfo.project.name}:8080`;
  const added = await page.request.post(`${instance.url}/api/sources`, {
    data: {
      ...{ kind: 'github', name: 'Work', baseUrl: forge, publicUrl: forge, token: TOKEN },
      ...{ owners: [{ login: 'acme', mode: 'all' }], everyMinutes: 10 },
    },
  });
  expect(added.status()).toBe(201);
  const { id } = (await added.json()) as SourceView;
  const lines = async () =>
    (await (
      await page.request.get(`${instance.url}/api/cycles?source=${id}`)
    ).json()) as CycleRow[];

  await instance.visit();
  const succeeded = main(page)
    .getByText(say('Réussie', 'Succeeded'), { exact: true })
    .filter({ visible: true });
  await expect(succeeded).toBeVisible({ timeout: 20_000 });
  const [first] = await lines();
  expect(first).toMatchObject({ problem: null, repos: 2, items: 2 });

  const erase = button(page, say('Effacer', 'Erase'));
  await erase.click();
  await expect(dialog(page)).toContainText(say('perdus pour de bon', 'lost for good'));
  await expect(dialog(page)).not.toContainText(say('suspendue', 'paused'));
  await dialog(page)
    .getByRole('button', { name: say('Annuler', 'Cancel') })
    .click();
  expect(await lines()).toEqual([first]);

  await erase.click();
  await dialog(page)
    .getByRole('button', { name: say('Effacer', 'Erase'), exact: true })
    .click();
  await expect(main(page)).toContainText(
    say('Effacé. La lecture recommence.', 'Erased. The reading starts again.')
  );
  await expect
    .poll(async () => (await lines()).map(({ startedAt }) => startedAt > first!.startedAt), {
      timeout: 20_000,
    })
    .toEqual([true]);
  await expect(succeeded).toBeVisible({ timeout: 20_000 });

  // A paused source is not read again by itself: the question says so.
  await page.request.patch(`${instance.url}/api/sources/${id}`, { data: { paused: true } });
  await page.reload();
  await erase.click();
  await expect(dialog(page)).toContainText(say('suspendue', 'paused'));
});

test('after an import, the pages show what the file brought', async ({
  page,
  say,
  instance,
  viewport,
}, testInfo) => {
  const { url } = instance;
  await addRead(page, url, `http://github-dataimport-${testInfo.project.name}:8080`);
  await page.request.post(`${url}/api/spaces`, { data: { name: 'Office' } });
  const [{ id }] = (await (await page.request.get(`${url}/api/spaces`)).json()) as SpaceSetting[];
  const host = new URL(`http://github-dataimport-${testInfo.project.name}:8080`).host;
  const owner = { host, login: 'acme', spaceId: id };
  expect((await page.request.put(`${url}/api/spaces/owner`, { data: owner })).ok()).toBe(true);
  const saved = await (await page.request.get(`${url}/api/data/export`)).json();
  const repos = (await (await page.request.get(`${url}/api/repos`)).json()) as {
    id: string;
    name: string;
  }[];
  const hidden = repos.find(({ name }) => name === 'widget-1')!;
  const file = {
    ...saved,
    repos: [{ id: hidden.id, follow: 'hidden', pinned: false, space: 'auto' }],
  };
  const title = page.locator('main').getByText('Widget of the test to look at').first();

  await open(page, `${url}/overview`);
  await expect(title).toBeVisible();
  // The address keeps the space of the figures, up to the page of the data.
  await page.getByRole('radio', { name: 'Office' }).click();
  await expect(page).toHaveURL(new RegExp(`space=${id}`));
  await follow(page, viewport!.width, say('Réglages', 'Settings'));
  await page.getByRole('link', { name: say('Données', 'Data'), exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/settings/data\\?space=${id}`));

  await fileField(page).setInputFiles(json(file));
  await replace(page, say);
  await expect(main(page)).toContainText(say('Fichier importé.', 'File imported.'));
  // The space of the address is gone, under another number.
  await expect(page).not.toHaveURL(/space=/);
  await follow(page, viewport!.width, say('Vue d’ensemble', 'Overview'));
  await expect(page.getByRole('radio', { name: say('Tout', 'All'), exact: true })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Office' })).toBeVisible();
  await expect(title).toHaveCount(0);
});

test('after an erase, the first collection is shown, without the old figures', async ({
  page,
  say,
  instance,
  viewport,
}, testInfo) => {
  test.setTimeout(180_000);
  const { url } = instance;
  const { id } = await addRead(page, url, `http://github-datafirst-${testInfo.project.name}:8080`);
  // Spends the searches of this minute: the reading that follows the erase then sleeps until one
  // is free again, long enough to be looked at.
  const cycles = async () =>
    (await (await page.request.get(`${url}/api/cycles?source=${id}`)).json()) as CycleRow[];
  const spent = async () => (await cycles()).reduce((total, { searches }) => total + searches, 0);
  let [last] = await cycles();
  while ((await spent()) + last!.searches <= 25) {
    const count = (await cycles()).length;
    await page.request.post(`${url}/api/sources/${id}/collect`, { data: {} });
    await expect.poll(async () => (await cycles()).length).toBeGreaterThan(count);
    [last] = await cycles();
    expect(last!.searches).toBeGreaterThan(0);
  }

  const title = page.locator('main').getByText('Widget of the test to look at').first();
  await open(page, `${url}/overview`);
  await expect(title).toBeVisible();
  await follow(page, viewport!.width, say('Réglages', 'Settings'));
  await page.getByRole('link', { name: say('Données', 'Data'), exact: true }).click();
  await button(page, say('Effacer', 'Erase')).click();
  await dialog(page)
    .getByRole('button', { name: say('Effacer', 'Erase'), exact: true })
    .click();
  await expect(main(page)).toContainText(say('Effacé.', 'Erased.'));

  await follow(page, viewport!.width, say('Vue d’ensemble', 'Overview'));
  await expect(main(page)).toContainText(say('Première collecte', 'First collection'));
  await expect(title).toHaveCount(0);
  // And to its end: what was erased comes back by itself.
  await expect(title).toBeVisible({ timeout: 90_000 });
});
