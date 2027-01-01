import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type axe from 'axe-core';
import { type Locator, type Page, type Route, expect } from '@playwright/test';
import { drawer, open, test } from './fixtures.ts';
import { FORGE, TOKEN } from './forge.ts';
import type { InboxResponse } from '../../src/shared/api.ts';
import { DEFAULT_SETTINGS, OVERVIEW_BLOCKS } from '../../src/shared/settings.ts';

// The console, the requests that leave and the dialogs are checked by the fixtures, on every test.

const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

// cosmos 0.21.0 draws tooltips and menus at the end of <body>, outside every landmark. Its next
// version draws them in the landmark of their button: this exception then has to go.
const OUTSIDE_LANDMARKS = ':is([role="tooltip"], [role="menu"])';

async function check(page: Page) {
  // A color on its way from one value to another has a contrast that nobody reads.
  await page.evaluate(async () => {
    const transitions = document.getAnimations().filter((one) => one instanceof CSSTransition);
    await Promise.allSettled(transitions.map(({ finished }) => finished));
  });
  await page.evaluate(AXE);
  const problems = await page.evaluate(async (outside) => {
    const isKnown = (rule: string, target: string) =>
      rule === 'region' &&
      document.querySelector(target)!.matches(`${outside}, :has(> ${outside})`);
    const { violations } = await (window as unknown as { axe: typeof axe }).axe.run(document);
    return violations.flatMap(({ id, nodes }) =>
      nodes
        .filter(({ target }) => !isKnown(id, target.join(' ')))
        .map(({ target, failureSummary }) => `${id}: ${target.join(' ')}\n${failureSummary}`)
    );
  }, OUTSIDE_LANDMARKS);
  expect(problems).toEqual([]);

  const tooWide = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll('[role$="dialog"]')]
      .filter((element) => element.scrollWidth > element.clientWidth)
      .map((element) => element.outerHTML.slice(0, 120))
  );
  expect(tooWide).toEqual([]);
}

type Say = (fr: string, en: string) => string;
type Screen = { at: string; act?: (page: Page, say: Say) => Promise<unknown> };

const search = (text: string, shown: (say: Say) => string) => async (page: Page, say: Say) => {
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('combobox').fill(text);
  await expect(drawer(page).getByText(shown(say)).first()).toBeVisible();
};

/** Searches the address of the first ticket that waits for me. */
async function pasted(page: Page) {
  const answer = await page.request.get('/api/inbox', { headers: { 'X-Background': '1' } });
  const { todo }: InboxResponse = await answer.json();
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('combobox').fill(todo.find(({ url }) => url.includes('github'))!.url);
  await expect(page.getByRole('option')).toHaveCount(1);
}
async function pastedDrawer(page: Page) {
  await pasted(page);
  await page.keyboard.press('Enter');
  await expect(drawer(page).getByRole('listitem')).toHaveCount(1);
}
/** Snoozes the ticket of the drawer, with this for an answer, and waits for what it says. */
const changeFromDrawer =
  (answer: Parameters<Route['fulfill']>[0], button: RegExp) => async (page: Page, say: Say) => {
    await page.route(/api\/marks/, (route) => route.fulfill(answer));
    await pastedDrawer(page);
    await drawer(page)
      .getByRole('button', { name: new RegExp(`^${say('Reporter', 'Snooze')}`) })
      .click();
    await page.getByRole('menuitem', { name: say('Demain', 'Tomorrow') }).click();
    // Really on top: a click lands on it.
    await page.getByRole('button', { name: button }).last().click({ trial: true });
  };

const openNumber = (key: string) => async (page: Page) => {
  await page.locator(`main [data-subset="${key}"]`).first().click();
  await expect(drawer(page).getByRole('listitem').first()).toBeVisible();
};
const openSnooze = async (page: Page, say: Say) => {
  await page
    .locator('main li:has([data-row-main])')
    .first()
    .getByRole('button', { name: say('Reporter', 'Snooze') })
    .click();
  await expect(page.getByRole('menu')).toBeVisible();
};

// Answered here: `demo` keeps its look for the other tests.
const drawAs =
  (boxes: 'bars' | 'rings', fr: string, en: string) => async (page: Page, say: Say) => {
    await page.route(/api\/settings/, (route) =>
      route.fulfill({
        json: { ...DEFAULT_SETTINGS, overview: { ...DEFAULT_SETTINGS.overview, boxes } },
      })
    );
    await page.getByRole('button', { name: say('Affichage', 'Display') }).click();
    await page.getByRole('radio', { name: say(fr, en) }).click();
    await expect(page.getByRole('radio', { name: say(fr, en) })).toBeChecked();
  };

const SCREENS: Record<string, Screen> = {
  'the overview': { at: 'http://demo:8080/' },
  'the overview in bars, the display menu open': {
    at: 'http://demo:8080/',
    act: drawAs('bars', 'Barres', 'Bars'),
  },
  'the overview in rings, the display menu open': {
    at: 'http://demo:8080/',
    act: drawAs('rings', 'Anneaux', 'Rings'),
  },
  'the overview as tables': {
    at: 'http://demo:8080/',
    act: async (page, say) => {
      for (const table of await page.getByRole('radio', { name: say('Tableau', 'Table') }).all()) {
        await table.click();
      }
      await expect(page.locator('main table')).toHaveCount(2);
    },
  },
  'a day with nothing to do': { at: 'http://empty:8080/' },
  'a late source': { at: 'http://late:8080/' },
  'no source': { at: 'http://real:8080/' },
  // Every title is there, the hostile ones included.
  'the drawer of the tickets': { at: 'http://demo:8080/', act: openNumber('tickets') },
  'the drawer of the news': { at: 'http://demo:8080/', act: openNumber('new') },
  'the drawer of the failing repositories': {
    at: 'http://demo:8080/',
    act: openNumber('ci_failed'),
  },
  'the drawer of a repository': {
    at: 'http://demo:8080/',
    act: async (page) => {
      await page.getByRole('button', { name: /^quillfern, / }).click();
      await expect(drawer(page).getByRole('heading', { name: 'quillfern' })).toBeVisible();
    },
  },
  'an empty drawer': {
    at: 'http://empty:8080/',
    act: async (page, say) => {
      await page.locator('main [data-subset="todo"]').first().click();
      await expect(drawer(page).getByText(say('Rien ici', 'Nothing here'))).toBeVisible();
    },
  },
  'the stock': { at: 'http://demo:8080/repos/stock' },
  'the stock with a threshold of its own': {
    at: 'http://demo:8080/repos/stock',
    // Answered here: `demo` keeps its settings for the other tests.
    act: async (page) => {
      await page.route(/api\/pages\/stock/, async (route) => {
        const response = await route.fetch();
        const stock = await response.json();
        stock.context.rules.asleepDays = 90;
        await route.fulfill({ response, json: stock });
      });
      await page.reload();
      await expect(page.locator('main table').last()).toBeVisible();
    },
  },
  'the stock as tables': {
    at: 'http://demo:8080/repos/stock',
    act: async (page, say) => {
      for (const table of await page.getByRole('radio', { name: say('Tableau', 'Table') }).all()) {
        await table.click();
      }
      await expect(page.locator('main table')).toHaveCount(3);
    },
  },
  'the drawer of a cell': {
    at: 'http://demo:8080/repos/stock',
    act: async (page) => {
      await page.locator('main table button').first().click();
      await expect(drawer(page).getByRole('listitem').first()).toBeVisible();
    },
  },
  'a selection of sleeping tickets': {
    at: 'http://demo:8080/repos/stock',
    act: async (page, say) => {
      await page.locator('main li:has([data-row-main]) label').first().click();
      await expect(page.getByText(say('1 sélectionné', '1 selected'))).toBeVisible();
    },
  },
  'the menu of a sleeping ticket': { at: 'http://demo:8080/repos/stock', act: openSnooze },
  'an empty stock': { at: 'http://empty:8080/repos/stock' },
  'what needs me': { at: 'http://demo:8080/inbox?list=todo' },
  'what I wait for': { at: 'http://demo:8080/inbox?list=waiting' },
  'the news': { at: 'http://demo:8080/inbox?list=new' },
  'what I snoozed': { at: 'http://demo:8080/inbox?list=snoozed' },
  // Nothing is hidden in the demonstration: the rows come from the answer, not from a write.
  'what I hid': {
    at: 'http://demo:8080/inbox?list=hidden',
    act: async (page) => {
      await page.route(/api\/inbox/, async (route) => {
        const response = await route.fetch();
        const lists = await response.json();
        await route.fulfill({ response, json: { ...lists, hidden: lists.todo.slice(0, 3) } });
      });
      await page.reload();
      await expect(page.locator('main li:has([data-row-main])')).toHaveCount(3);
    },
  },
  'an empty list': { at: 'http://empty:8080/inbox' },
  'a selection': {
    at: 'http://demo:8080/inbox?list=new',
    act: async (page, say) => {
      await page.locator('main li:has([data-row-main]) label').first().click();
      await expect(page.getByText(say('1 sélectionné', '1 selected'))).toBeVisible();
    },
  },
  'the snooze menu': { at: 'http://demo:8080/inbox', act: openSnooze },
  'the date of a snooze': {
    at: 'http://demo:8080/inbox',
    act: async (page, say) => {
      await openSnooze(page, say);
      await page.getByRole('menuitem', { name: say('Choisir une date', 'Pick a date') }).click();
      await drawer(page)
        .getByRole('button', { name: say('Reporter', 'Snooze') })
        .click();
      await expect(drawer(page)).toContainText(say('à partir de demain', 'from tomorrow on'));
    },
  },
  'the robots': { at: 'http://demo:8080/bots' },
  'the drawer of the updates that wait': {
    at: 'http://demo:8080/bots',
    act: openNumber('bots_waiting'),
  },
  'the robots, nothing read yet': { at: 'http://real:8080/bots' },
  'the search, as it opens': {
    at: 'http://demo:8080/',
    act: search('', (say) => say('Vue d’ensemble', 'Overview')),
  },
  'the search with results, a space chosen': {
    at: 'http://demo:8080/?space=work',
    act: search('sync', () => 'quillfern'),
  },
  'the search with nothing found': {
    at: 'http://demo:8080/',
    act: search('zzzz', (say) => say('Aucun résultat', 'No result')),
  },
  'the search with a pasted address': { at: 'http://demo:8080/', act: pasted },
  'the search with an unknown address': {
    at: 'http://demo:8080/',
    act: search('github.example.com/nobody/nothing/pull/4', (say) =>
      say('Ouvrir sur GitHub', 'Open on GitHub')
    ),
  },
  'the drawer of a pasted ticket': { at: 'http://demo:8080/', act: pastedDrawer },
  // Answered here: nothing is written to `demo`.
  'a change to undo, over a pasted ticket': {
    at: 'http://demo:8080/',
    act: changeFromDrawer({ json: { previous: [{}] } }, /^(Annuler|Undo)/),
  },
  'a failed change, over a pasted ticket': {
    at: 'http://demo:8080/',
    act: changeFromDrawer({ body: 'not JSON' }, /^(Fermer|Dismiss|Close)/),
  },
  'the sources': { at: 'http://demo:8080/settings/sources' },
  'the first source being added': { at: 'http://real:8080/settings/sources' },
  'what a token sees': {
    at: 'http://real:8080/settings/sources',
    // Tried only, never saved: `real` stays without a source.
    act: async (page, say) => {
      await page.getByLabel(say('Adresse de la forge', 'Address of the forge')).fill(FORGE);
      await page.locator('input[type="password"]').fill(TOKEN);
      await page.getByRole('button', { name: say('Tester', 'Test') }).click();
      await expect(page.getByRole('checkbox').first()).toBeVisible();
    },
  },
  'a source to delete': {
    at: 'http://demo:8080/settings/sources',
    act: async (page) => {
      await page
        .getByRole('button', { name: /^(Supprimer|Delete)/ })
        .first()
        .click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
    },
  },
  'the repositories, none': { at: 'http://real:8080/settings/repos' },
  'the repositories': { at: 'http://demo:8080/settings/repos' },
  'a change that can be undone': {
    at: 'http://demo:8080/settings/repos',
    // The demonstration refuses writes, and the browser would say so in the console.
    act: async (page, say) => {
      await page.route(/api\/repos\//, (route) => route.fulfill({ json: {} }));
      await page.locator('main li select').first().selectOption('hidden');
      await expect(page.getByRole('button', { name: say('Annuler', 'Undo') })).toBeVisible();
    },
  },
  'the page of the repositories': { at: 'http://demo:8080/repos' },
  'the repositories a box looks at': {
    at: 'http://demo:8080/repos',
    act: async (page) => {
      await page.locator('main button:has([data-list="look"])').click();
      await expect(drawer(page).getByRole('listitem').first()).toBeVisible();
    },
  },
  'no repository matches': { at: 'http://demo:8080/repos?q=nothing+like+it' },
  'the repositories of a day with nothing to do': { at: 'http://empty:8080/repos' },
  'the panel of a repository, with what I decide': {
    at: 'http://demo:8080/repos',
    // As outside a demonstration, which offers to hide and nothing else.
    act: async (page) => {
      await page.route(/api\/pages\/repos/, async (route) => {
        const response = await route.fetch();
        const figures = await response.json();
        await route.fulfill({
          response,
          json: { ...figures, context: { ...figures.context, demo: false } },
        });
      });
      await page.route(/api\/repos$/, async (route) => {
        const response = await route.fetch();
        const repos = await response.json();
        await route.fulfill({ response, json: repos });
      });
      await page.reload();
      await page.getByRole('button', { name: /^quillfern, / }).click();
      await expect(drawer(page).getByRole('combobox')).toBeVisible();
    },
  },
  'the alerts': { at: 'http://demo:8080/settings/alerts' },
  'the spaces': { at: 'http://demo:8080/settings/spaces' },
  'no space yet': { at: 'http://real:8080/settings/spaces' },
  'a space being renamed': {
    at: 'http://demo:8080/settings/spaces',
    act: async (page, say) => {
      await page
        .getByRole('button', { name: new RegExp(say('^Renommer', '^Rename')) })
        .first()
        .click();
      await expect(page.locator('main ol input')).toBeFocused();
    },
  },
  'a space to delete': {
    at: 'http://demo:8080/settings/spaces',
    act: async (page, say) => {
      await page
        .getByRole('button', { name: new RegExp(say('^Supprimer', '^Delete')) })
        .first()
        .click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
    },
  },
  'the rules, with a name and a refused delay': {
    at: 'http://demo:8080/settings/rules',
    // Nothing is saved: the refused delay is not sent, and the answer about the name is made here.
    act: async (page) => {
      await page.route(/api\/settings/, (route) =>
        route.fulfill({
          json: {
            ...DEFAULT_SETTINGS,
            rules: { ...DEFAULT_SETTINGS.rules, botNames: ['a-robot-with-a-long-name'] },
          },
        })
      );
      await page.reload();
      await expect(page.getByText('a-robot-with-a-long-name').first()).toBeVisible();
      await page.getByRole('spinbutton').first().fill('0');
      await page.getByRole('spinbutton').first().blur();
      await expect(page.locator('[aria-invalid="true"]')).toBeVisible();
    },
  },
  'the password, with a mistake': {
    at: 'http://real:8080/settings/security',
    act: async (page) => {
      const [current, next, again] = await page.locator('input[type="password"]').all();
      await current!.fill('the current password');
      await next!.fill('another long password');
      await again!.fill('another long passwort');
      await page.locator('main button[type="submit"]').click();
      await expect(page.locator('[aria-invalid="true"]')).toBeFocused();
    },
  },
  'the other sessions to close': {
    at: 'http://real:8080/settings/security',
    act: async (page, say) => {
      await page.route(/api\/session\/others/, (route) => route.fulfill({ json: { count: 2 } }));
      await page.reload();
      await page
        .getByRole('button', {
          name: say('Fermer les autres sessions', 'Close the other sessions'),
        })
        .click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
    },
  },
  'no password in a demonstration': { at: 'http://demo:8080/settings/security' },
  'what the overview shows': { at: 'http://demo:8080/settings/overview' },
  'an overview with everything hidden': {
    at: 'http://demo:8080/settings/overview',
    act: async (page, say) => {
      await page.route(/api\/settings/, (route) =>
        route.fulfill({
          json: { ...DEFAULT_SETTINGS, overview: { boxes: 'charts', hidden: OVERVIEW_BLOCKS } },
        })
      );
      await page.goto('http://demo:8080/overview');
      await expect(page.getByText(say('Tout est masqué', 'Everything is hidden'))).toBeVisible();
    },
  },
  'the data': { at: 'http://demo:8080/settings/data' },
  // `real` has no source and `demo` collects nothing: both answers come from here.
  'the log of the collections': {
    at: 'http://real:8080/settings/data',
    act: async (page) => {
      const sources = await (await page.request.get('http://demo:8080/api/sources')).json();
      await page.route(/api\/sources$/, (route) => route.fulfill({ json: sources }));
      const line = { startedAt: 0, endedAt: 2000, repos: 41, items: 7, graphql: 12, rest: 30 };
      await page.route(/api\/cycles/, (route) =>
        route.fulfill({ json: [{ ...line, searches: 4, problem: 'rate_limited' }] })
      );
      await page.reload();
      await expect(page.getByText('41', { exact: true }).filter({ visible: true })).toBeVisible();
    },
  },
  // `real` is not a demonstration, and has no source: nothing is written before the answer.
  'a file to import, to be confirmed': {
    at: 'http://real:8080/settings/data',
    act: async (page) => {
      await page.locator('main input[type="file"]').setInputFiles({
        name: 'a-file-with-a-rather-long-name-of-its-own.json',
        mimeType: 'application/json',
        buffer: Buffer.from('{}'),
      });
      await expect(page.getByRole('alertdialog')).toBeVisible();
    },
  },
  'what was collected, to be erased': {
    at: 'http://real:8080/settings/data',
    act: async (page, say) => {
      await page.getByRole('button', { name: say('Effacer', 'Erase'), exact: true }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
    },
  },
  'the settings': {
    at: 'http://real:8080/settings',
    // A new browser shows the defaults until the saved settings arrive.
    act: async (page) => {
      await expect(page.getByRole('radio', { name: /^26 / })).toBeChecked();
    },
  },
  'the appearance menu': {
    at: 'http://demo:8080/settings',
    act: async (page, say) => {
      await page.getByRole('button', { name: say('Apparence', 'Appearance'), exact: true }).click();
      await expect(page.locator('[role="menu"]:visible, [role="dialog"]:visible')).toBeVisible();
    },
  },
};

for (const [name, { at, act }] of Object.entries(SCREENS)) {
  test(name, async ({ page, say }) => {
    await open(page, at);
    await act?.(page, say);
    await check(page);
  });
}

test('the navigation of a phone', async ({ page, viewport }) => {
  test.skip(viewport!.width > 1000, 'always there on a desktop');
  await open(page, 'http://demo:8080/');
  await page.locator('header button').first().click();
  await expect(page.getByRole('link', { name: /^Inbox/ })).toBeVisible();
  await check(page);
});

/** How far down the page has gone: what scrolls it depends on the width of the screen. */
const scrolledDown = (inPage: Locator) =>
  inPage.evaluate((one) => {
    let down = 0;
    for (let box = one.parentElement; box; box = box.parentElement) down += box.scrollTop;
    return down;
  });

// Every section of the settings, those still to come included: the addresses are read from the tabs.
test('the tab of a section is in sight as the settings open on it', async ({ page, viewport }) => {
  test.skip(viewport!.width > 1000, 'the whole row is in sight on a desktop');
  await open(page, 'http://demo:8080/settings');
  const paths = await page
    .locator('main [data-tab-link]')
    .evaluateAll((links) => links.map((link) => link.getAttribute('href')!));
  expect(paths.length).toBeGreaterThan(1);
  for (const path of paths) {
    await open(page, `http://demo:8080${path}`);
    const active = page.locator('main [data-tab-link][aria-current="page"]');
    await expect(active, path).toHaveAttribute('href', path);
    await expect(active, path).toBeInViewport({ ratio: 1 });
    // The row scrolled in its frame, and nothing else did.
    expect(await scrolledDown(active), path).toBe(0);
  }
});

/** Holds the answers to these requests until it is told to send them. */
async function hold(page: Page, url: RegExp, answer: (route: Route) => Promise<void>) {
  let send!: () => void;
  const told = new Promise<void>((resolve) => (send = resolve));
  await page.route(url, async (route) => {
    await told;
    await answer(route);
  });
  return send;
}

// What widens the tabs can come after the page: the last one must not be pushed out of sight.
for (const [name, url, answer] of [
  ['its font', /\.woff2$/, (route: Route) => route.continue()],
  [
    'the largest text of its settings',
    /\/api\/settings$/,
    (route: Route) =>
      route.fulfill({
        json: {
          ...DEFAULT_SETTINGS,
          appearance: { ...DEFAULT_SETTINGS.appearance, textSize: 'xl' },
        },
      }),
  ],
] as const) {
  test(`the tab of a section stays in sight when ${name} comes late`, async ({
    page,
    viewport,
  }) => {
    test.skip(viewport!.width > 1000, 'the whole row is in sight on a desktop');
    const send = await hold(page, url, answer);
    await open(page, 'http://demo:8080/settings/data');
    const active = page.locator('main [data-tab-link][aria-current="page"]');
    // A part of a pixel may still be out: the row only scrolls by whole ones.
    await expect(active).toBeInViewport({ ratio: 0.98 });
    const narrow = (await active.boundingBox())!.width;
    send();
    await expect.poll(async () => (await active.boundingBox())!.width).not.toBe(narrow);
    await expect(active).toBeInViewport({ ratio: 1 });
  });
}

test('a larger text does not scroll the settings back to their tabs', async ({
  page,
  say,
  viewport,
}) => {
  test.skip(viewport!.width > 1000, 'the whole row is in sight on a desktop');
  // Nothing is written: the settings are those of this test alone.
  let appearance = { ...DEFAULT_SETTINGS.appearance };
  await page.route(/\/api\/settings$/, (route) => {
    if (route.request().method() === 'PATCH') {
      const change = route.request().postDataJSON() as { appearance: typeof appearance };
      appearance = { ...appearance, ...change.appearance };
    }
    return route.fulfill({ json: { ...DEFAULT_SETTINGS, appearance } });
  });
  await open(page, 'http://demo:8080/settings');
  const largest = page
    .locator('main')
    .getByRole('radiogroup', { name: say('Taille du texte', 'Text size') })
    .getByRole('radio')
    .last();
  await largest.scrollIntoViewIfNeeded();
  const tab = page.locator('main [data-tab-link][aria-current="page"]');
  const before = await scrolledDown(tab);
  expect(before).toBeGreaterThan(0);
  const narrow = (await tab.boundingBox())!.width;
  await largest.click();
  await expect.poll(async () => (await tab.boundingBox())!.width).not.toBe(narrow);
  // Twice two frames: whatever watches the sizes has had its say.
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  );
  expect(await scrolledDown(tab)).toBeGreaterThanOrEqual(before);
});

test.describe('signed out', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('the sign-in, empty then refused', async ({ page, say }) => {
    await open(page, 'http://real:8080/');
    await check(page);
    await page.locator('button[type="submit"]').click();
    await expect(
      page.getByText(say('Saisis ton mot de passe', 'Enter your password')).first()
    ).toBeVisible();
    await check(page);
  });

  // What the interface shows only depends on this answer: no need for an instance of each kind.
  for (const [name, session] of Object.entries({
    'the setup': { state: 'setup', demo: false, mode: 'password' },
    'a proxy that names nobody': { state: 'login', demo: false, mode: 'proxy' },
  })) {
    test(name, async ({ page }) => {
      await page.route(/api\/session/, (route) => route.fulfill({ json: session }));
      await open(page, 'http://real:8080/');
      await check(page);
      if (session.state !== 'setup') return;
      await page.locator('button[type="submit"]').click();
      await expect(page.locator('[aria-invalid="true"]')).toBeVisible();
      await check(page);
    });
  }

  test('a server that does not answer', async ({ page, say }) => {
    await page.route(/api\/session/, (route) => route.fulfill({ body: 'not JSON' }));
    await page.goto('http://real:8080/');
    await expect(
      page.getByText(say('Impossible d’ouvrir aufait', 'aufait could not start'))
    ).toBeVisible();
    await check(page);
  });
});
