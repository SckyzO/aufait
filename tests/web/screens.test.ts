import { QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { Router } from 'wouter';
import { createDemo } from '../../src/demo/dataset.ts';
import { buildView } from '../../src/rules/view.ts';
import { DEFAULT_SETTINGS } from '../../src/shared/settings.ts';
import { createClient } from '../../src/web/api.ts';
import { App } from '../../src/web/app.tsx';
import { createI18n } from '../../src/web/i18n/index.ts';
import { repoText } from '../../src/web/parts/figures.ts';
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
  context = data.overview()
) {
  const client = createClient();
  client.setQueryData(['session'], { state: 'open', demo: true, mode: 'demo' });
  client.setQueryData(['settings'], {
    ...DEFAULT_SETTINGS,
    general: { language: 'en', weeks: 12 },
  });
  const received = { updatedAt: NOW + 5 * 60_000 };
  client.setQueryData(['figures', '/api/overview?weeks=12'], data.overview(), received);
  client.setQueryData(['figures', '/api/inbox?weeks=12'], { ...data.inbox(), context }, received);
  if (failed) {
    const name = path === '/' ? 'overview' : 'inbox';
    const queryKey = ['figures', `/api/${name}?weeks=12`];
    const query = client.getQueryCache().find({ queryKey });
    query!.setState({ error: new Error(), status: 'error' });
  }
  const app = h(Router, { ssrPath: path, children: h(App) });
  return renderToStaticMarkup(h(QueryClientProvider, { client }, app));
}

test('an unreadable repository is distinct from a readable one with unknown CI', () => {
  const { repos } = view('normal').overview();
  const description = (name: string) => {
    const row = repos.find((repo) => repo.name === name)!;
    return repoText(row, createI18n('en'));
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

test.each(['/', '/inbox'])('a failed refresh cannot promise all done on %s', (path) => {
  const html = screen(path, view('empty'), true);
  expect(html.includes('Could not refresh')).toBe(true);
  expect(html.includes(`figures from ${createI18n('en').date(NOW)}`)).toBe(true);
  expect(/Nothing needs you|[Aa]ll done|Synced 4 minutes ago/.test(html)).toBe(false);
});

test('the outage precedes even the last sync in the header', () => {
  const html = screen('/', view('late'));
  const warning = html.indexOf('Forgejo at home');
  expect(warning).toBeGreaterThan(0);
  expect(html.indexOf('Synced 11 days ago')).toBeGreaterThan(warning);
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
  expect(sidebar.replace(/<[^>]+>/g, '')).toContain('Inbox1 Needs you');
  expect(html.includes(`oldest: ${createI18n('en').ago(newest.since, NOW)}`)).toBe(true);
});
