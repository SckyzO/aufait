import { ChartLabelsProvider } from '@sckyzo/cosmos-charts';
import {
  AlertBanner,
  AppearanceMenu,
  applyAppearance,
  Badge,
  COSMOS_SYSTEM_THEME,
  COSMOS_THEMES,
  ErrorState,
  LabelsProvider,
  LinkProvider,
  LoadingState,
  PageContainer,
  Shell,
  Sidebar,
  Topbar,
  watchSystemTheme,
  type LinkComponentProps,
} from '@sckyzo/cosmos-react';
import { Inbox, Layers, LayoutDashboard, LogOut, Settings as SettingsIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo } from 'react';
import { Link, Redirect, Route, Switch, useLocation, useRoute, useSearch } from 'wouter';
import type { Session } from '../shared/api.ts';
import type { Settings } from '../shared/settings.ts';
import {
  useInbox,
  useLogout,
  useOverview,
  useSaveSettings,
  useSession,
  useSettings,
} from './api.ts';
import { errorText } from './error-text.ts';
import { pageHref, readFilter } from './filter.ts';
import { createI18n, I18nContext, LANGUAGES, resolveLanguage, useI18n } from './i18n/index.ts';
import { InboxPage } from './pages/inbox.tsx';
import { LoginPage } from './pages/login.tsx';
import { OverviewPage } from './pages/overview.tsx';
import { SettingsPage } from './pages/settings/index.tsx';
import { SetupPage } from './pages/setup.tsx';
import { MarksProvider } from './parts/undo-toast.tsx';
import { rememberSettings } from './remembered.ts';

// What leaves the dashboard opens beside it, and does not learn the address of the instance.
const AppLink = (props: LinkComponentProps) =>
  /^https?:/.test(props.href) ? (
    <a {...props} target="_blank" rel="noopener noreferrer" />
  ) : (
    <Link {...props} />
  );

export function App() {
  const session = useSession();
  const settings = useSettings({ enabled: session.data?.state === 'open' });
  const { general, appearance } = settings.data;

  const lang = resolveLanguage(general.language, navigator.languages);
  const i18n = useMemo(() => createI18n(lang), [lang]);
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  useLayoutEffect(() => {
    applyAppearance(appearance);
    if (appearance.theme === 'system') return watchSystemTheme(() => applyAppearance(appearance));
  }, [appearance]);
  useEffect(() => rememberSettings(settings.confirmed), [settings.confirmed]);

  return (
    <I18nContext value={i18n}>
      <LabelsProvider labels={LANGUAGES[lang].cosmos} locale={LANGUAGES[lang].locale}>
        <ChartLabelsProvider labels={LANGUAGES[lang].charts}>
          <LinkProvider component={AppLink}>
            {session.data ? (
              <Screen session={session.data} settings={settings.data} loadError={settings.error} />
            ) : (
              <main className="grid min-h-screen place-items-center">
                <h1 className="sr-only">aufait</h1>
                {session.error ? (
                  <ErrorState
                    title={i18n.t('problem.start')}
                    description={errorText(session.error, i18n)}
                    onRetry={() => void session.refetch()}
                  />
                ) : (
                  <LoadingState />
                )}
              </main>
            )}
          </LinkProvider>
        </ChartLabelsProvider>
      </LabelsProvider>
    </I18nContext>
  );
}

type ScreenProps = { session: Session; settings: Settings; loadError: Error | null };

function Screen(props: ScreenProps) {
  switch (props.session.state) {
    case 'setup':
      return <SetupPage language={props.settings.general.language} />;
    case 'login':
      return <LoginPage mode={props.session.mode} />;
    case 'open':
      return <Dashboard {...props} />;
  }
}

function Dashboard({ session, settings, loadError }: ScreenProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const [path] = useLocation();
  const save = useSaveSettings();
  const logout = useLogout();
  const { appearance } = settings;
  const search = useSearch();
  const [onSettings] = useRoute('/settings/*?');
  const [onInbox] = useRoute('/inbox');
  const filter = readFilter(search, settings.general.weeks);
  const overview = useOverview(filter, !onInbox);
  const lists = useInbox(filter, onInbox);
  // Each page reads its own figures. Until they are there, the badge keeps the number of the other.
  const listed = lists.data?.todo.length;
  const counted = overview.data?.boxes.todo.count;
  const todo = (onInbox ? (listed ?? counted) : (counted ?? listed)) ?? 0;

  const problems = [
    [t('problem.settings'), loadError],
    [t('problem.save'), save.error],
    [t('problem.logout'), logout.error],
  ] as const;

  return (
    <Shell
      sidebarCollapsed={appearance.sidebar === 'collapsed'}
      onCollapsedChange={(collapsed) =>
        save.mutate({ appearance: { sidebar: collapsed ? 'collapsed' : 'open' } })
      }
      topbar={
        <Topbar
          pageTitle={t(onSettings ? 'settings.title' : onInbox ? 'inbox.title' : 'overview.title')}
          endActions={
            <AppearanceMenu
              themes={[COSMOS_SYSTEM_THEME, ...COSMOS_THEMES]}
              theme={appearance.theme}
              accent={appearance.accent}
              onThemeChange={(theme) => save.mutate({ appearance: { theme } })}
              onAccentChange={(accent) => save.mutate({ appearance: { accent } })}
            />
          }
        />
      }
      sidebar={
        <Sidebar
          footer={
            // Behind a proxy, only the proxy can sign out; the demo has no password.
            session.mode === 'password' && (
              <Sidebar.Item icon={LogOut} label={t('logout')} onClick={() => logout.mutate()} />
            )
          }
        >
          <Sidebar.Brand title="aufait" logo={<Layers className="size-5" aria-hidden />} href="/" />
          <Sidebar.Section>
            <Sidebar.Item
              icon={LayoutDashboard}
              label={t('overview.title')}
              href={pageHref('/', search)}
              active={path === '/'}
            />
            <Sidebar.Item
              icon={Inbox}
              label={t('inbox.title')}
              href={pageHref('/inbox', search)}
              active={onInbox}
              badge={
                todo > 0 ? (
                  <Badge size="sm" intent="info">
                    {i18n.number(todo)}
                    <span className="sr-only"> {t('subset.todo')}</span>
                  </Badge>
                ) : undefined
              }
            />
            <Sidebar.Item
              icon={SettingsIcon}
              label={t('settings.title')}
              href={pageHref('/settings', search)}
              active={onSettings}
            />
          </Sidebar.Section>
        </Sidebar>
      }
    >
      <PageContainer width={onSettings ? 'default' : 'full'}>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
          {problems.map(
            ([title, error]) =>
              error && (
                <AlertBanner key={title} intent="danger" title={title}>
                  {errorText(error, i18n)}
                </AlertBanner>
              )
          )}
          <MarksProvider>
            <Switch>
              <Route path="/">
                <OverviewPage
                  defaultWeeks={settings.general.weeks}
                  look={settings.overview.boxes}
                  onLook={(boxes) => save.mutate({ overview: { boxes } })}
                />
              </Route>
              <Route path="/inbox">
                <InboxPage defaultWeeks={settings.general.weeks} lists={lists} />
              </Route>
              <Route path="/settings/*?">
                <SettingsPage settings={settings} onChange={save.mutate} />
              </Route>
              <Route>
                <Redirect to="/" replace />
              </Route>
            </Switch>
          </MarksProvider>
        </div>
      </PageContainer>
    </Shell>
  );
}
