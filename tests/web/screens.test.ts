import { QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { Router } from 'wouter';
import { createDemo } from '../../src/demo/dataset.ts';
import { buildView } from '../../src/rules/view.ts';
import { DEFAULT_SETTINGS, type Settings } from '../../src/shared/settings.ts';
import { createClient } from '../../src/web/api.ts';
import { App } from '../../src/web/app.tsx';
import { createI18n, I18nContext } from '../../src/web/i18n/index.ts';
import { PAGES } from '../../src/web/pages/registry.ts';
import { filterRepos, orderRepos } from '../../src/web/pages/repos/table.tsx';
import { ciBySource } from '../../src/web/parts/ci-by-source.tsx';
import { repoText } from '../../src/web/parts/figures.ts';
import { RepoList } from '../../src/web/parts/repo-list.tsx';
import { NOW, OPT } from '../rules/build.ts';

function view(variant: Parameters<typeof createDemo>[1]) {
  const { snapshot, marks, visit } = createDemo(NOW, variant);
  return buildView({
    snapshot,
    marks,
    visitRef: visit.reference,
    options: OPT,
    spaceId: null,
    weeks: 12,
    lateMinutes: 120,
    demo: true,
  });
}

function screen(
  path: string,
  data: ReturnType<typeof view>,
  failed = false,
  context = data.overview(),
  ssrContext: { redirectTo?: string } = {},
  home: Settings['general']['home'] = 'overview'
) {
  const client = createClient();
  client.setQueryData(['session'], { state: 'open', demo: true, mode: 'demo' });
  client.setQueryData(['settings'], {
    ...DEFAULT_SETTINGS,
    general: { ...DEFAULT_SETTINGS.general, language: 'en', weeks: 12, home },
  });
  const received = { updatedAt: NOW + 5 * 60_000 };
  client.setQueryData(['figures', '/api/overview?weeks=12'], data.overview(), received);
  client.setQueryData(['figures', '/api/inbox?weeks=12'], { ...data.inbox(), context }, received);
  client.setQueryData(
    ['figures', '/api/pages/repos?weeks=12'],
    { ...data.repos(), context },
    received
  );
  if (failed) {
    const name = path === '/overview' ? 'overview' : 'inbox';
    const queryKey = ['figures', `/api/${name}?weeks=12`];
    const query = client.getQueryCache().find({ queryKey });
    query!.setState({ error: new Error(), status: 'error' });
  }
  const app = h(Router, { ssrPath: path, ssrContext, children: h(App) });
  return renderToStaticMarkup(h(QueryClientProvider, { client }, app));
}

test('an unreadable repository is distinct from a readable one with unknown CI', () => {
  const { repos } = view('normal').overview();
  const description = (name: string) => {
    const row = repos.find((repo) => repo.name === name)!;
    return repoText(row, createI18n('en'), OPT.watchDays);
  };
  expect(description('sso-bridge')).toBe('Nothing open, CI unknown');
  expect(description('legacy-importer')).toContain('Repository unreadable');
  expect(description('legacy-importer')).not.toContain('Nothing open');
});

test('news uses the visit that produced the rows even with the previous overview cached', () => {
  const earlier = view('normal');
  const later = { ...earlier.overview(), visitRef: NOW, now: NOW + 31 * 60_000 };
  const next = { ...earlier, inbox: () => ({ ...earlier.inbox(), new: [] }) };
  const html = screen('/inbox?list=new', next, false, later);
  const dates = createI18n('en');
  expect(html.includes(`Since ${dates.date(NOW)}`)).toBe(true);
  expect(html.includes(`Since ${dates.date(earlier.overview().visitRef!)}`)).toBe(false);
});

test.each(['/overview', '/inbox'])('a failed refresh cannot promise all done on %s', (path) => {
  const html = screen(path, view('empty'), true);
  expect(html.includes('Could not refresh')).toBe(true);
  expect(html.includes(`figures from ${createI18n('en').date(NOW)}`)).toBe(true);
  expect(/Nothing needs you|[Aa]ll done|Synced 4 minutes ago/.test(html)).toBe(false);
});

test('the outage precedes even the last sync in the header', () => {
  const html = screen('/overview', view('late'));
  const warning = html.indexOf('Forgejo at home');
  expect(warning).toBeGreaterThan(0);
  expect(html.indexOf('Synced 11 days ago')).toBeGreaterThan(warning);
});

test.each(['/overview', '/inbox'])(
  'a first collection can fail after reading some data on %s',
  (path) => {
    const data = view('empty');
    const figures = data.overview();
    const first = figures.sources[0]!;
    first.lastSuccessAt = null;
    first.late = true;
    first.progress = { done: 1, total: 2 };
    for (const problem of ['unauthorized', 'no_access', 'unreachable', 'rate_limited'] as const) {
      first.problem = problem;
      const html = screen(path, { ...data, overview: () => figures });
      expect(html.includes('nothing has been read'), problem).toBe(false);
      expect(html.includes('1 repository read out of 2'), problem).toBe(true);
    }
  }
);

test('a search may have saved my items before the first full repository reading', () => {
  const data = view('normal');
  const figures = data.overview();
  const first = figures.sources[0]!;
  first.problem = 'unreachable';
  first.late = true;
  first.lastSuccessAt = null;
  first.progress = { done: 0, total: 2 };
  expect(
    screen('/overview', { ...data, overview: () => figures }).includes('leave this source out')
  ).toBe(false);
});

test('waiting for the first listing cannot establish an empty backlog', () => {
  const source = view('normal').overview().sources[0]!;
  source.lastSuccessAt = null;
  source.progress = { done: 0, total: 0 };
  source.unreadableRepos = 0;
  const initial = buildView({
    snapshot: { repos: [], items: [], spaces: [], sources: [source] },
    marks: [],
    visitRef: null,
    options: OPT,
    spaceId: null,
    weeks: 12,
    lateMinutes: 120,
    demo: false,
  });
  const html = screen('/overview', initial);
  expect(html.includes('First collection under way')).toBe(true);
  const { t } = createI18n('en');
  const claims = [
    'box.nudge.none',
    'box.ci_failed.none',
    'stock.none',
    'next.none',
    'map.none',
    'flow.flat',
  ] as const;
  expect(claims.filter((key) => html.includes(t(key)))).toEqual([]);
});

test('a last success can include unreadable repositories and precede partial updates', () => {
  const data = view('empty');
  const figures = data.overview();
  const work = figures.sources[0]!;
  work.unreadableRepos = 1;
  work.late = true;
  for (const problem of ['no_access', 'unauthorized', 'unreachable'] as const) {
    work.problem = problem;
    work.lastSuccessAt = NOW - 3 * 3_600_000;
    const html = screen('/overview', { ...data, overview: () => figures });
    const date = createI18n('en').date(work.lastSuccessAt);
    expect(html.includes(`Last success: ${date}`), problem).toBe(true);
    const inaccurate = /Last complete figures|have not moved|figures of this source stop/;
    expect(inaccurate.test(html)).toBe(false);
  }
});

test('a source that is late still leaves what the period showed', () => {
  const data = view('normal');
  const figures = data.overview();
  const title = /The backlog (grew by|shrank by|is steady)/;
  expect(title.test(screen('/overview', data))).toBe(true);
  figures.sources[0]!.late = true;
  expect(title.test(screen('/overview', { ...data, overview: () => figures }))).toBe(true);
});

test('a dead token says that reading has stopped, read before or not', () => {
  const data = view('empty');
  const figures = data.overview();
  const work = figures.sources[0]!;
  Object.assign(work, { problem: 'unauthorized', late: true });
  for (const lastSuccessAt of [NOW - 3 * 3_600_000, null]) {
    work.lastSuccessAt = lastSuccessAt;
    const html = screen('/overview', { ...data, overview: () => figures });
    expect(html.includes('Reading has stopped.'), String(lastSuccessAt)).toBe(true);
  }
});

test('the date says nothing of a paused source, so it is counted beside it', () => {
  const data = view('normal');
  const figures = data.overview();
  expect(screen('/overview', data)).not.toContain('source paused');
  figures.sources[0]!.paused = true;
  expect(screen('/overview', { ...data, overview: () => figures })).toContain('1 source paused.');
});

test('the empty inbox says how many repositories could not be read', () => {
  const html = screen('/inbox', view('empty'));
  expect(html).toContain('All done');
  expect(html.includes('1 repository could not be read.')).toBe(true);
});

test('the badge and oldest date follow the inbox even when its overview arrives late', () => {
  const earlier = view('normal');
  const inbox = earlier.inbox();
  const newest = inbox.todo.toSorted((a, b) => b.since - a.since)[0]!;
  const html = screen('/inbox', {
    ...earlier,
    inbox: () => ({ ...inbox, todo: [newest] }),
  });
  const sidebar = html.split('</aside>')[0]!;
  expect(html.includes('data-list="todo">1<')).toBe(true);
  expect(sidebar.replace(/<[^>]+>/g, '')).toContain('Inbox1 Needs action');
  expect(html.includes(`oldest: ${createI18n('en').ago(newest.since, NOW)}`)).toBe(true);
});

// cosmos draws each entry of the legend as a mark, then its label and its count.
const legendMark = (html: string, label: string) =>
  new RegExp(`<span aria-hidden="true" class="([^"]*)"></span><bdi>${label} <span`).exec(html)?.[1];

test('the map draws in green the repositories that are fine, and in grey the unread ones', () => {
  const html = screen('/overview', view('normal'));
  expect(legendMark(html, 'Open, not urgent')).toContain('rounded-full bg-green-600');
  expect(legendMark(html, 'Nothing open')).toContain('rounded-full border-2 border-green-600');
  expect(legendMark(html, 'Unknown')).toContain('rounded-full bg-gray-500');
});

test('the map has one mark a repository, with nothing on top of it', () => {
  const html = screen('/overview', view('normal'));
  expect(legendMark(html, 'CI unknown')).toBeUndefined();
  expect(html).not.toContain('absolute inset-0 m-auto');
});

test('the map writes each number once', () => {
  const data = view('normal');
  const html = screen('/overview', data);
  const { repos, spaces } = data.overview();
  for (const space of spaces) {
    const n = repos.filter(({ spaceId }) => spaceId === space.id).length;
    expect(html).toContain(`<bdi>${n} repositories</bdi></span></p>`);
  }
});

test('a mark says that the CI is unknown, once, whatever its state', () => {
  const data = view('normal');
  const figures = data.overview();
  const watched = figures.repos.find(({ state }) => state === 'watch')!;
  watched.ciUnknown = true;
  const html = screen('/overview', { ...data, overview: () => figures });
  const name = (repo: string) =>
    new RegExp(`aria-label="(${repo}\\u2060?, [^"]*)"`).exec(html)?.[1]?.replace('\u2060', '');
  expect(name(watched.name)).toBe(`${watched.name}, Keep an eye on, CI unknown`);
  expect(name('sso-bridge')).toBe('sso-bridge, Unknown');
});

test.each([
  ['open', false, 'Open, not urgent', 'bg-green-100'],
  ['calm', false, 'Nothing open', 'bg-green-100'],
  ['calm', true, 'Unknown', 'bg-gray-100'],
] as const)(
  'the badge of a %s repository, CI unknown: %s, reads %s',
  (state, ciUnknown, label, paint) => {
    const repo = { ...view('normal').overview().repos[0]!, state, ciUnknown };
    const list = h(RepoList, { repos: [repo], watchDays: OPT.watchDays });
    const html = renderToStaticMarkup(h(I18nContext.Provider, { value: createI18n('en') }, list));
    const badge = new RegExp(`<span class="([^"]*)"><bdi>${label}</bdi></span>`).exec(html)?.[1];
    expect(badge).toContain(paint);
  }
);

test.each([
  ['/', '/overview'],
  ['/?space=x', '/overview?space=x'],
  ['/?space=x&weeks=4&list=new', '/overview?space=x&weeks=4'],
  ['/nowhere?weeks=4', '/overview?weeks=4'],
])('%s leads to %s', (from, to) => {
  const data = view('normal');
  const context: { redirectTo?: string } = {};
  screen(from, data, false, data.overview(), context);
  expect(context.redirectTo).toBe(to);
});

test('the reason of a quiet repository names the threshold chosen', () => {
  const data = view('normal');
  const figures = data.overview();
  figures.rules = { ...figures.rules, watchDays: 30 };
  // Only the quiet ones, so that the short list cannot leave them out.
  figures.repos = figures.repos.filter(({ reasons }) =>
    reasons.some(({ code }) => code === 'idle')
  );
  const html = screen('/overview', { ...data, overview: () => figures });
  expect(html).toContain('idle for 30 days');
  expect(html).not.toContain('idle for 90 days');
});

// A home without a page would send the address back to itself, for ever.
test.each([
  ['overview', '/overview'],
  ['inbox', '/inbox'],
  ['repos', '/repos'],
  ['stock', '/repos/stock'],
  ['bots', '/bots'],
] as const)('the home page %s is %s, and stays there', (home, path) => {
  const data = view('normal');
  const leads = (from: string) => {
    const context: { redirectTo?: string } = {};
    screen(from, data, false, data.overview(), context, home);
    return context.redirectTo;
  };
  expect(leads('/')).toBe(path);
  expect(leads(path)).toBeUndefined();
});

test('the sidebar and the title of the bar follow the list of pages', () => {
  const en = createI18n('en');
  for (const page of PAGES) {
    const html = screen(page.path, view('normal'));
    const sidebar = html.split('</aside>')[0]!;
    const links = [...sidebar.matchAll(/href="(\/[^"]*)"/g)].map(([, href]) => href);
    // The name of the instance leads home, then comes one link a page.
    expect(links).toEqual(['/', ...PAGES.map(({ path }) => path)]);
    const bar = /<header.*?<\/header>/s.exec(html)?.[0];
    expect(bar).toContain(`>${en.t(page.title)}<`);
  }
});

const rows = () => view('normal').repos().repos;
const ALL = { text: '', state: null, source: null };
const names = (repos: ReturnType<typeof rows>) => repos.map(({ name }) => name);
const noSpace = () => null;

test('a pinned repository stays at the head, whatever the order asked', () => {
  const repos = rows().map((repo) => ({ ...repo, pinned: repo.name === 'quillfern' }));
  for (const sort of [
    null,
    { key: 'name', direction: 'desc' },
    { key: 'tickets', direction: 'asc' },
  ] as const) {
    expect(orderRepos(repos, sort, noSpace)[0]!.name).toBe('quillfern');
  }
  // Without an order asked, the others stay where the map has them.
  expect(names(orderRepos(repos, null, noSpace)).slice(1)).toEqual(
    names(repos).filter((name) => name !== 'quillfern')
  );
});

test('a repository without a figure goes last, both ways', () => {
  const repos = rows().slice(0, 3);
  Object.assign(repos[0]!, { activeAt: null, pinned: false });
  Object.assign(repos[1]!, { activeAt: NOW - 1000, pinned: false });
  Object.assign(repos[2]!, { activeAt: NOW, pinned: false });
  const by = (direction: 'asc' | 'desc') =>
    orderRepos(repos, { key: 'activity', direction }, noSpace).map(({ activeAt }) => activeAt);
  expect(by('asc')).toEqual([NOW - 1000, NOW, null]);
  expect(by('desc')).toEqual([NOW, NOW - 1000, null]);
});

test('the filters of the table work together', () => {
  const repos = rows();
  expect(names(filterRepos(repos, { ...ALL, text: ' QuillF ' }))).toEqual(['quillfern']);
  const owner = repos[0]!.owner;
  expect(filterRepos(repos, { ...ALL, text: `${owner}/` }).length).toBeGreaterThan(0);
  const unknown = filterRepos(repos, { ...ALL, state: 'unknown' });
  expect(names(unknown)).toContain('sso-bridge');
  expect(filterRepos(repos, { ...ALL, state: 'calm' })).not.toContainEqual(unknown[0]);
  const source = repos.at(-1)!.sourceId;
  expect(filterRepos(repos, { ...ALL, source }).every((r) => r.sourceId === source)).toBe(true);
});

test('the figures of the CI by source add up to the repositories', () => {
  const data = view('normal');
  const repos = data.repos().repos;
  const lines = ciBySource(repos, data.overview().sources);
  const all = lines.flatMap(({ groups }) => Object.values(groups).flat());
  expect(all.length).toBe(repos.length);
  expect(new Set(all).size).toBe(repos.length);
  const failed = lines.reduce((sum, { groups }) => sum + groups.failed.length, 0);
  expect(failed).toBe(data.overview().boxes.ci_failed.count);
});

test('a CI that is not followed is not an unknown one', () => {
  const data = view('normal');
  const repo = { ...rows()[0]!, follow: 'mine', ci: 'unknown' } as const;
  const [line] = ciBySource([repo], data.overview().sources);
  expect(line!.groups.unknown).toEqual([]);
  expect(line!.groups.other).toEqual([repo]);
  const html = screen('/repos', { ...data, repos: () => ({ ...data.repos(), repos: [repo] }) });
  const table = /<table.*?<\/table>/gs.exec(html.slice(html.indexOf('All repositories')))![0];
  expect(table).not.toContain('Unknown');
});

test('"Elsewhere" is there only when something is elsewhere', () => {
  const data = view('normal');
  const page = data.repos();
  const without = screen('/repos', { ...data, repos: () => ({ ...page, elsewhere: [] }) });
  expect(without).not.toContain('Elsewhere');
  const away = { ...page.repos[0]!, id: 'away', name: 'driftwood', follow: 'elsewhere' as const };
  const html = screen('/repos', { ...data, repos: () => ({ ...page, elsewhere: [away] }) });
  expect(html).toContain('Elsewhere');
  expect(html).toContain('driftwood');
});

/** The rows of the table of the repositories, as the page draws it at that address. */
function tableRows(address: string) {
  const html = screen(address, view('normal'));
  const table = /<table.*?<\/table>/s.exec(html.slice(html.indexOf('All repositories')))![0];
  return table.match(/<tr [^>]*data-row-key="[^"]*"/g) ?? [];
}

test('the table shows twenty-five repositories at a time, and the last page past the end', () => {
  const total = view('normal').repos().repos.length;
  const last = Math.ceil(total / 25);
  const first = tableRows('/repos');
  expect(first).toHaveLength(25);
  expect(tableRows(`/repos?page=${last}`)).toHaveLength(total - 25 * (last - 1));
  expect(tableRows(`/repos?page=999`)).toEqual(tableRows(`/repos?page=${last}`));
  expect(tableRows('/repos?page=2')[0]).not.toBe(first[0]);
});

test('a repository with nothing open has no reason and no link on its zero', () => {
  const data = view('normal');
  const calm = {
    ...rows()[0]!,
    state: 'calm' as const,
    reasons: [],
    ciUnknown: false,
    readable: true,
  };
  const repo = { ...calm, open: 0, bots: 0 } as const;
  const html = screen('/repos', { ...data, repos: () => ({ ...data.repos(), repos: [repo] }) });
  const table = /<table.*?<\/table>/s.exec(html.slice(html.indexOf('All repositories')))![0];
  expect(table).toContain('Nothing open');
  expect(table).not.toContain('0 open ticket');
  expect(table).not.toContain('data-count="0"');
});
