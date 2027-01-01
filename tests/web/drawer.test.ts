import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as h, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import { IDLE, type RepoRow, type Subset, type SubsetKey } from '../../src/shared/api.ts';
import { createI18n, I18nContext, LANGUAGES, type Lang } from '../../src/web/i18n/index.ts';
import { SubsetDrawer, titleOf } from '../../src/web/parts/subset-drawer.tsx';
import { MarksProvider } from '../../src/web/parts/undo-toast.tsx';
import { bot, closed, D, NOW, OPT, viewOf, world } from '../rules/build.ts';

// Render the contents in place: the real drawer uses a portal into the browser document.
vi.mock('@sckyzo/cosmos-react', async (original) => ({
  ...(await original<typeof import('@sckyzo/cosmos-react')>()),
  Drawer: Object.assign(({ children }: { children: ReactNode }) => children, {
    Header: ({ title, description }: { title: string; description?: string }) =>
      h('header', null, title, description),
    Body: ({ children }: { children: ReactNode }) => children,
  }),
}));

const KEYS: SubsetKey[] = [
  ...(['todo', 'waiting', 'nudge', 'new', 'snoozed', 'hidden'] as const),
  ...(['ci_failed', 'bots', 'tickets', 'asleep'] as const),
  ...(['bots_ready', 'bots_failed', 'bots_waiting'] as const),
  ...IDLE.map((bucket) => `idle:${bucket}` as const),
  ...IDLE.map((bucket) => `cell:${bucket}:forge.example/1` as const),
  'repo:forge.example/1',
  'opened:0',
  'closed:3',
  'open:3',
];
const repo = { id: 'forge.example/1', name: 'widget' } as RepoRow;

const fr = createI18n('fr');
const view = viewOf(world([{ name: 'Widget.js' }, [{ title: 'A ticket' }, bot()]]));
const key = 'repo:forge.example/0';
const [known] = view.repos().repos;

function render(subset: SubsetKey, result?: Subset | Error, repos: RepoRow[] = []) {
  const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } });
  const path = `/api/subset/${encodeURIComponent(subset)}?weeks=4`;
  const queryKey = ['subset', path, `${path}&now=${NOW}`];
  if (result instanceof Error) {
    client.getQueryCache().build(client, { queryKey }).setState({ status: 'error', error: result });
  } else if (result) client.setQueryData(queryKey, result);
  const panel = h(SubsetDrawer, {
    subset,
    repos,
    context: { demo: true, now: NOW, visitRef: null, spaces: [], rules: OPT },
    filter: { weeks: 4, space: null },
    stale: false,
    onClose: () => {},
  });
  return renderToStaticMarkup(
    h(
      QueryClientProvider,
      { client },
      h(I18nContext.Provider, { value: fr }, h(MarksProvider, null, panel))
    )
  );
}

test('a cell gets its title and count from the answer, even without a page row', () => {
  const cell = 'cell:lt_1w:forge.example/0';
  const pending = render(cell);
  expect(pending).toContain(titleOf(cell, undefined, NOW, fr));
  const failed = render(cell, new Error());
  expect(failed).toContain(fr.t('subset.error'));
  for (const html of [pending, failed]) {
    expect(html).not.toContain(fr.t('subset.empty'));
    expect(html).not.toContain(fr.t('subset.count', { count: 0 }));
  }
  const html = render(cell, view.select(cell));
  expect(html).toContain(titleOf(cell, known, NOW, fr));
  expect(html).toContain(fr.t('subset.count', { count: 1 }));
  expect(html).toContain('A ticket');
});

test('a repository removed since the page was drawn leaves no stale details or link', () => {
  expect(render(key, undefined, [known!])).toContain('Widget.js');
  const gone = render(key, viewOf(world()).select(key), [known!]);
  expect(gone).toContain(fr.t('subset.empty'));
  expect(gone).not.toContain('Widget.js');
  expect(gone).not.toContain(known!.url);
});

test('a past week shows a ticket closed since as closed', () => {
  const since = closed(NOW - D, { title: 'Closed since' });
  const html = render('open:1', viewOf(world([{}, [since]])).select('open:1'));
  expect(html).toContain('Closed since');
  expect(html).toContain(`>${fr.t('item.closed')}<`);
});

test('an unreadable repository is never announced as empty after losing access', () => {
  const unreadable = viewOf(world([{ readable: false }, []])).select(key);
  const html = render(key, unreadable, [known!]);
  expect(html).toContain(fr.t('repo.unreadable'));
  expect(html).not.toContain(fr.t('subset.count', { count: 0 }));
  expect(html).not.toContain(fr.t('subset.empty'));
});

test.each(['bots', 'bots_ready', 'bots_waiting', 'bots_failed', 'ci_failed'] as const)(
  '%s counts the right kind of rows, even at zero',
  (key) => {
    const data = view.select(key);
    const html = render(key, data);
    expect(html).toContain(fr.t(`subset.${key}`));
    const count = key === 'ci_failed' ? data.repos.length : data.items.length;
    expect(html).toContain(fr.t(key === 'ci_failed' ? 'repos' : 'repo.bots', { count }));
  }
);

describe.each(Object.keys(LANGUAGES) as Lang[])('the title of the drawer, in %s', (lang) => {
  const i18n = createI18n(lang);

  test.each(KEYS)('%s is never empty, known repository or not', (key) => {
    for (const known of [repo, undefined]) {
      const title = titleOf(key, known, NOW, i18n);
      expect(title.trim()).not.toBe('');
      expect(title).not.toContain('{');
    }
  });

  test('names the repository, and the age of a cell', () => {
    expect(titleOf('repo:forge.example/1', repo, NOW, i18n)).toBe('widget');
    const cell = titleOf('cell:m1_3:forge.example/1', repo, NOW, i18n);
    expect(cell).toContain('widget');
    expect(cell).toContain(i18n.t('idle.m1_3'));
  });
});
