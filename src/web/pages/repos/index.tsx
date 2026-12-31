import { Tabs } from '@sckyzo/cosmos-react';
import { Route, Switch, useLocation, useSearch } from 'wouter';
import type { Settings } from '../../../shared/settings.ts';
import { pageHref, type Weeks } from '../../filter.ts';
import { useI18n } from '../../i18n/index.ts';
import { StatePage } from './state.tsx';
import { StockPage } from './stock.tsx';

// A tab for each page that exists.
const SECTIONS = [
  { path: '/repos', label: 'park.tab.state' },
  { path: '/repos/stock', label: 'backlog.title' },
] as const;

type RepositoriesPageProps = { defaultWeeks: Weeks; look: Settings['overview']['boxes'] };

export function RepositoriesPage(props: RepositoriesPageProps) {
  const { t } = useI18n();
  const [path] = useLocation();
  const search = useSearch();
  const current = SECTIONS.find((section) => section.path === path) ?? SECTIONS[0];
  const tabs = (
    <Tabs value={current.path} labels={{ navigation: t('park.tabs') }}>
      <Tabs.List>
        {SECTIONS.map((section) => (
          <Tabs.Trigger
            key={section.path}
            value={section.path}
            href={pageHref(section.path, search)}
          >
            {t(section.label)}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
    </Tabs>
  );
  return (
    <Switch>
      <Route path="/repos/stock">
        <StockPage {...props} tabs={tabs} />
      </Route>
      <Route>
        <StatePage {...props} tabs={tabs} />
      </Route>
    </Switch>
  );
}
