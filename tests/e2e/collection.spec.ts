/**
 * What the pages of figures say of the collection. A collection is over too fast on the fake GitHub
 * to be watched: the demonstration answers with its own figures, and sources as the test wants them.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { type Page, expect } from '@playwright/test';
import type axe from 'axe-core';
import type { InboxResponse, Overview } from '../../src/shared/api.ts';
import { drawer, open, test as base } from './fixtures.ts';
import { FORGE, FORGE_FIGURES, FORGE_WAITING, PENDING, TOKEN } from './forge.ts';

type Source = Overview['sources'][number];
type Told = {
  sources: Source[];
  /** Nothing needs me: what the pages say then is a promise. */
  calm?: boolean;
  /** How many tickets there are, to see the page fill. */
  tickets?: number;
};

const NOW = Date.now();
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const DAY = 86_400_000;

const source = (name: string, fields: Partial<Source> = {}): Source => ({
  id: name.toLowerCase(),
  name,
  kind: 'github',
  paused: false,
  lastSuccessAt: NOW - 60_000,
  unreadableRepos: 0,
  problem: null,
  progress: null,
  token: { expiresAt: NOW + 200 * DAY, expiry: 'ok', approval: false, replacement: null },
  late: false,
  ...fields,
});
const expiring = (days: number, approval = false): Source['token'] => ({
  expiresAt: NOW + days * DAY,
  expiry: 'soon',
  approval,
  replacement: null,
});
const firstCollection = (name: string, done: number, total: number) =>
  source(name, { lastSuccessAt: null, late: true, progress: { done, total } });
const refused = (name: string, fields: Partial<Source> = {}) =>
  source(name, { problem: 'unauthorized', late: true, ...fields });

/** `tell` makes the figures of the demonstration say what it is given, from the next reading on. */
const test = base.extend<{ tell: (told: Told) => void }>({
  tell: async ({ page }, use) => {
    let told: Told = { sources: [] };
    const change = (overview: Overview) => {
      overview.sources = told.sources;
      if (told.tickets !== undefined) overview.boxes.tickets.count = told.tickets;
      if (told.calm) {
        overview.boxes.todo = { count: 0, oldest: null };
        overview.todo = [];
      }
    };
    await page.route(/\/api\/overview\?/, async (route) => {
      const res = await route.fetch();
      const overview = (await res.json()) as Overview;
      change(overview);
      await route.fulfill({ response: res, json: overview });
    });
    await page.route(/\/api\/inbox\?/, async (route) => {
      const res = await route.fetch();
      const inbox = (await res.json()) as InboxResponse;
      inbox.context.sources = told.sources;
      if (told.calm) inbox.todo = [];
      await route.fulfill({ response: res, json: inbox });
    });
    await use((next) => (told = next));
  },
});

const main = (page: Page) => page.locator('main');
/** A banner, whatever its tone: it interrupts or waits for its turn. */
const banner = (page: Page, text: string | RegExp) =>
  main(page).locator('[role="alert"], [role="status"]').filter({ hasText: text });
const calm = /Rien ne t’attend|Nothing needs you/;
const PAGES = ['/', '/inbox'];
const top = async (page: Page, text: string) =>
  (await main(page).getByText(text).first().boundingBox())!.y;

test('without a source, both pages ask for the first one', async ({ page, say }) => {
  for (const path of PAGES) {
    await open(page, `http://real:8080${path}`);
    await expect(main(page)).toContainText(
      say('Ajoute ta première source', 'Add your first source')
    );
    await expect(main(page)).not.toContainText(calm);
  }
  await main(page)
    .getByRole('button', { name: say('Ajouter une source', 'Add a source') })
    .click();
  await expect(page).toHaveURL(/\/settings\/sources$/);
  await expect(main(page).locator('input[type="password"]')).toBeVisible();
});

test('a first collection shows how far it is, and the page fills by itself', async ({
  page,
  say,
  tell,
}) => {
  await page.clock.install();
  tell({ sources: [firstCollection('Work', 34, 112)], calm: true, tickets: 7 });
  await open(page);
  const progress = say('34 dépôts lus sur 112', '34 repositories read out of 112');
  await expect(main(page)).toContainText(progress);
  // What has been read is shown, and promises nothing.
  await expect(main(page).locator('[data-subset="tickets"]')).toContainText('7');
  await expect(main(page)).not.toContainText(calm);
  const announced = main(page).locator('p.sr-only[role="status"]');
  await expect(announced).toHaveText(
    say('Première collecte en cours : Work', 'First collection under way: Work')
  );

  await main(page).locator('[data-subset="tickets"]').click();
  await expect(drawer(page)).toBeVisible();
  const focused = () => page.evaluate(() => document.activeElement?.outerHTML);
  const before = await focused();

  // The figures come again within seconds, in the background: that is not a visit.
  tell({ sources: [firstCollection('Work', 90, 112)], calm: true, tickets: 19 });
  const again = page.waitForRequest(/\/api\/overview\?/);
  await page.clock.fastForward(5_100);
  expect((await again).headers()['x-background']).toBe('1');
  await expect(main(page)).toContainText(
    say('90 dépôts lus sur 112', '90 repositories read out of 112')
  );
  await expect(drawer(page)).toBeVisible();
  expect(await focused()).toBe(before);

  // And the end of it, without loading the page again.
  tell({ sources: [source('Work')], calm: true, tickets: 23 });
  await page.clock.fastForward(5_100);
  await expect(main(page).locator('[data-subset="tickets"]')).toContainText('23');
  await expect(main(page)).not.toContainText(progress);
  await expect(main(page)).not.toContainText(say('dépôts lus sur', 'repositories read out of'));
  await expect(announced).toHaveText(say('Première collecte terminée.', 'First collection done.'));
  await expect(main(page)).toContainText(calm);
});

test('a first collection with nothing counted yet says it is under way', async ({
  page,
  say,
  tell,
}) => {
  tell({ sources: [source('Work'), source('Home', { lastSuccessAt: null, late: true })] });
  for (const path of PAGES) {
    await open(page, path);
    await expect(main(page)).toContainText(
      say('Première collecte en cours.', 'First collection under way.')
    );
    await expect(main(page)).not.toContainText(say('jamais synchronisé', 'never synced'));
  }
});

test('a first collection that stops on the way says where it is', async ({ page, say, tell }) => {
  const stopped = (name: string, problem: 'rate_limited' | 'unreachable') => ({
    ...firstCollection(name, 34, 112),
    problem,
  });
  tell({ sources: [stopped('Work', 'rate_limited'), stopped('Home', 'unreachable')] });
  await open(page);
  const progress = say('34 dépôts lus sur 112', '34 repositories read out of 112');
  // The quota comes back by itself: nothing to worry about.
  const waiting = say(
    'La forge limite les requêtes : la suite reprendra toute seule.',
    'The forge limits the requests: the rest will follow by itself.'
  );
  await expect(main(page)).toContainText(waiting);
  await expect(main(page)).toContainText(progress);
  await expect(main(page).getByRole('alert')).toHaveCount(1);
  const late = main(page).getByRole('alert');
  await expect(late).toContainText('Home');
  await expect(late).toContainText(progress);
  await expect(late).not.toContainText(say('ne tiennent pas compte', 'leave this source out'));
  await expect(main(page).locator('p.sr-only[role="status"]')).toHaveText(
    say('Première collecte en cours : Work', 'First collection under way: Work')
  );
});

test('a token that no longer reads everything keeps the old figures, with their date', async ({
  page,
  say,
  tell,
}) => {
  tell({ sources: [source('Work', { problem: 'no_access', late: true })], calm: true });
  const sentence = say(
    'Certains dépôts peuvent manquer. Vérifie l’accord de l’organisation, et les dépôts cochés dans le jeton.',
    'Some repositories may be missing. Check the approval of the organization, and the repositories ticked in the token.'
  );
  for (const path of PAGES) {
    await open(page, path);
    const told = banner(page, sentence);
    await expect(told).toHaveCount(1);
    await expect(told).toContainText(say('Dernière réussite', 'Last success'));
    await expect(main(page)).not.toContainText(calm);
    await expect(main(page)).not.toContainText(say('dernière synchronisation', 'last synced'));
  }
  await banner(page, sentence)
    .getByRole('link', { name: say('Voir la source', 'See the source') })
    .click();
  await expect(page).toHaveURL(/\/settings\/sources$/);
});

test('tokens that are about to expire share one banner, the organization first', async ({
  page,
  say,
  tell,
}) => {
  tell({
    sources: [
      source('Mine', { token: expiring(10) }),
      source('Work', { token: expiring(12, true) }),
    ],
  });
  const title = say('Jetons à remplacer', 'Tokens to replace');
  for (const path of PAGES) {
    await open(page, path);
    const told = banner(page, title);
    await expect(told).toHaveCount(1);
    const lines = told.getByRole('listitem');
    await expect(lines).toHaveText([/^Work/, /^Mine/]);
    await expect(lines.first()).toContainText(say('administrateur', 'administrator'));
    await expect(lines.last()).not.toContainText(say('administrateur', 'administrator'));
    await expect(told.getByRole('button')).toHaveCount(0);
    for (const [line, id] of [
      [lines.first(), 'work'],
      [lines.last(), 'mine'],
    ] as const) {
      await expect(
        line.getByRole('link', { name: say('Remplacer le jeton', 'Replace the token') })
      ).toHaveAttribute('href', new RegExp(`/settings/sources\\?replace=${id}$`));
    }
  }
});

test('a dead token and a late source each say their own thing', async ({ page, say, tell }) => {
  tell({
    sources: [
      source('Home', { lastSuccessAt: NOW - 11 * DAY, problem: 'unreachable', late: true }),
      refused('Work', { lastSuccessAt: NOW - 2 * DAY }),
      source('Old', { paused: true, token: { ...expiring(-1), expiry: 'expired' } }),
    ],
    calm: true,
  });
  await open(page);
  const tokens = banner(page, say('Jeton à remplacer', 'Token to replace'));
  await expect(tokens).toHaveAttribute('role', 'alert');
  await expect(tokens.getByRole('listitem')).toHaveCount(1);
  await expect(tokens).toContainText(say('Dernière réussite', 'Last success'));
  await expect(tokens).not.toContainText('Home');
  const late = banner(page, say('dernière synchronisation', 'last synced'));
  await expect(late).toHaveCount(1);
  await expect(late).toContainText('Home');
  await expect(main(page).getByRole('alert')).toHaveCount(2);
  await expect(main(page)).not.toContainText('Old');
  expect(await top(page, say('Jeton à remplacer', 'Token to replace'))).toBeLessThan(
    await top(page, say('dernière synchronisation', 'last synced'))
  );
});

test('a token that waits for its approval is not to be pasted again', async ({
  page,
  say,
  tell,
}) => {
  const token = { ...expiring(5, true), replacement: { missing: 4 } };
  tell({ sources: [source('Work', { token })] });
  await open(page);
  const told = banner(page, say('Jeton à remplacer', 'Token to replace'));
  await expect(told).toContainText(
    say(
      'Le nouveau jeton attend : il ne lit pas encore 4 dépôts.',
      'The new token is waiting: it cannot read 4 repositories yet.'
    )
  );
  await expect(told.getByRole('link')).toHaveCount(1);
  await told.getByRole('link', { name: say('Voir : Work', 'View: Work') }).click();
  await expect(page).toHaveURL(/\/settings\/sources$/);
});

test('a token past its date promises nothing even after a recent success', async ({
  page,
  say,
  tell,
}) => {
  const token = { ...expiring(-1), expiry: 'expired' as const };
  const empty = say('Aucune demande connue', 'No known request');
  tell({ sources: [source('Work', { token, late: true })], calm: true });
  await open(page);
  await expect(main(page)).toContainText(empty);
  await expect(main(page)).not.toContainText(calm);
  await open(page, '/inbox?list=todo');
  await expect(main(page)).toContainText(empty);
  await expect(main(page)).not.toContainText(say('Tout est traité', 'All done'));

  tell({ sources: [source('Work'), source('Old', { token, paused: true })], calm: true });
  await open(page);
  await expect(main(page)).toContainText(calm);
});

test('repositories that cannot be read are said under a promise too', async ({
  page,
  say,
  tell,
}) => {
  tell({ sources: [source('Work', { unreadableRepos: 2 })], calm: true });
  const missing = say('2 dépôts illisibles.', '2 repositories could not be read.');
  await open(page);
  await expect(main(page)).toContainText(calm);
  // Beside the date of the sync, and under "nothing needs you".
  await expect(main(page).getByText(missing)).toHaveCount(2);
  await open(page, '/inbox?list=todo');
  await expect(main(page).getByText(missing).first()).toBeVisible();
  await open(page, '/inbox?list=waiting');
  await expect(main(page).getByText(missing).first()).toBeVisible();
});

test('every message passes the accessibility checks', async ({ page, say, tell }) => {
  tell({
    sources: [
      refused('Work'),
      source('Mine', { token: expiring(10) }),
      source('Home', { problem: 'unreachable', late: true }),
      source('Library', { problem: 'no_access', late: true }),
      source('Lab', { problem: 'no_access', lastSuccessAt: null, late: true }),
      firstCollection('Shed', 34, 112),
    ],
  });
  await open(page);
  await expect(banner(page, say('Jetons à remplacer', 'Tokens to replace'))).toBeVisible();
  await page.evaluate(AXE);
  const problems = await page.evaluate(async () => {
    const { violations } = await (window as unknown as { axe: typeof axe }).axe.run('main');
    return violations.flatMap(({ id, nodes }) =>
      nodes.map(({ target }) => `${id}: ${target.join(' ')}`)
    );
  });
  expect(problems).toEqual([]);
});

/** With the fake GitHub: what the server really says reaches the pages. */
const real = test.extend<{ instance: (token: string, forge: string) => Promise<string> }>({
  instance: async ({ page }, use, { parallelIndex }) => {
    const url = `http://sources${parallelIndex}:8080`;
    await use(async (token, forge) => {
      const res = await page.request.post(`${url}/api/sources`, {
        data: {
          kind: 'github',
          name: 'Work',
          baseUrl: forge,
          publicUrl: forge,
          token,
          owners: [{ login: 'acme', mode: 'all' }],
          everyMinutes: 10,
        },
      });
      expect(res.status()).toBe(201);
      return url;
    });
    const sources = (await (await page.request.get(`${url}/api/sources`)).json()) as Source[];
    for (const { id } of sources) {
      await page.request.delete(`${url}/api/sources/${id}`, { data: {} });
    }
  },
});

real('the figures of a new source arrive by themselves', async ({ page, instance }) => {
  const url = await instance(TOKEN, FORGE_FIGURES);
  await open(page, `${url}/`);
  await expect(main(page)).toContainText('widget-2 #1', { timeout: 20_000 });
});

real(
  'a token that waits for an approval says so from the start',
  async ({ page, instance, say }) => {
    const url = await instance(PENDING, FORGE_WAITING);
    await open(page, `${url}/`);
    const sentence = say(
      'Ce jeton ne lit pas encore tous les dépôts',
      'This token does not read every repository yet'
    );
    await expect(main(page)).toContainText(sentence, { timeout: 20_000 });
    // It never read anything: no old figures to date.
    await expect(main(page)).not.toContainText(say('Dernière réussite', 'Last success'));
    await expect(main(page)).not.toContainText(calm);
  }
);

real('the banner leads to the field of the token', async ({ page, instance, say, tell }) => {
  const url = await instance(TOKEN, FORGE);
  const [{ id }] = (await (await page.request.get(`${url}/api/sources`)).json()) as [Source];
  tell({ sources: [source('Work', { id, token: expiring(3) })] });
  await open(page, `${url}/`);
  const replace = say('Remplacer le jeton : Work', 'Replace the token: Work');
  await banner(page, say('Jeton à remplacer', 'Token to replace'))
    .getByRole('link', { name: replace })
    .click();
  await expect(page).toHaveURL(`${url}/settings/sources?replace=${id}`);
  await expect(main(page).locator('input[type="password"]')).toBeFocused();
  await expect(main(page).getByRole('button', { name: replace })).toHaveAttribute(
    'aria-expanded',
    'true'
  );
});
