import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as h, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { createI18n, I18nContext } from '../../src/web/i18n/index.ts';
import { RepoList } from '../../src/web/parts/repo-list.tsx';
import { RepoMap } from '../../src/web/parts/repo-map.tsx';
import { SubsetDrawer } from '../../src/web/parts/subset-drawer.tsx';
import { MarksProvider } from '../../src/web/parts/undo-toast.tsx';
import { NOW, OPT, viewOf, world } from '../rules/build.ts';

// What each of them is given to write under a repository, in place of the components that do.
vi.mock('@sckyzo/cosmos-react', async (original) => ({
  ...(await original<typeof import('@sckyzo/cosmos-react')>()),
  StackedList: Object.assign(({ children }: { children: ReactNode }) => children, {
    Item: ({ details }: { details?: ReactNode[] }) => `details:${details?.length ?? 0}`,
  }),
  NodeGrid: ({ groups }: { groups: { nodes: { detail?: ReactNode }[] }[] }) =>
    groups.flatMap(({ nodes }) => nodes.map(({ detail }) => (detail ? 'tip' : 'no tip'))),
  Drawer: Object.assign(({ children }: { children: ReactNode }) => children, {
    Header: () => null,
    Body: ({ children }: { children: ReactNode }) => children,
  }),
}));

// A repository with nothing open: the badge or the mark says all there is to say.
const [quiet] = viewOf(world([{ name: 'quiet' }, []])).repos().repos;

const render = (child: ReactNode) =>
  renderToStaticMarkup(
    h(
      QueryClientProvider,
      { client: new QueryClient() },
      h(I18nContext.Provider, { value: createI18n('en') }, h(MarksProvider, null, child))
    )
  );

test('a list gives no line of details to a repository with nothing open', () => {
  expect(quiet!.state).toBe('calm');
  expect(render(h(RepoList, { repos: [quiet!], watchDays: 90 }))).toContain('details:0');
});

test('its panel leaves no empty element beside the badge', () => {
  const panel = h(SubsetDrawer, {
    subset: `repo:${quiet!.id}`,
    repos: [quiet!],
    context: { demo: true, now: NOW, visitRef: null, spaces: [], rules: OPT },
    filter: { weeks: 4, space: null },
    stale: false,
    onClose: () => {},
  });
  const html = render(panel);
  expect(html).toContain('Nothing open');
  expect(html).not.toContain('<span></span>');
});

test('the map gives it no tooltip of its own', () => {
  const map = h(RepoMap, {
    overview: { repos: [quiet!], spaces: [], rules: OPT },
    onOpen: () => {},
    complete: true,
  });
  expect(render(map)).toContain('no tip');
});
