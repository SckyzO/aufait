import {
  AppearanceSettings,
  COSMOS_SYSTEM_THEME,
  COSMOS_THEMES,
  FormRow,
  PageHeader,
  SegmentedControl,
  Select,
  Tabs,
} from '@sckyzo/cosmos-react';
import { useEffect, useRef } from 'react';
import { Route, Switch, useLocation, useSearch } from 'wouter';
import { DEFAULT_SETTINGS, type Settings } from '../../../shared/settings.ts';
import type { SettingsChange } from '../../api.ts';
import { pageHref } from '../../filter.ts';
import { type Key, useI18n } from '../../i18n/index.ts';
import { LanguageSelect } from '../../parts/language-select.tsx';
import { AlertsPage } from './alerts.tsx';
import { DataPage } from './data.tsx';
import { OverviewSettings } from './overview.tsx';
import { ReposPage } from './repos.tsx';
import { RulesPage } from './rules.tsx';
import { Section } from './section.tsx';
import { SecurityPage } from './security.tsx';
import { SourcesPage } from './sources.tsx';
import { SpacesPage } from './spaces.tsx';

// A tab for each page that exists, and its line in the `Switch`.
const SECTIONS = [
  { path: '/settings', label: 'settings.general', description: 'settings.description' },
  { path: '/settings/sources', label: 'settings.tab.sources', description: 'sources.description' },
  { path: '/settings/repos', label: 'settings.tab.repos', description: 'repos.description' },
  { path: '/settings/spaces', label: 'settings.tab.spaces', description: 'spaces.description' },
  { path: '/settings/rules', label: 'settings.tab.rules', description: 'rules.description' },
  { path: '/settings/overview', label: 'overview.title', description: 'show.description' },
  { path: '/settings/alerts', label: 'settings.tab.alerts', description: 'alerts.description' },
  {
    path: '/settings/security',
    label: 'settings.tab.security',
    description: 'security.description',
  },
  { path: '/settings/data', label: 'settings.tab.data', description: 'data.description' },
] as const;

const WEEKS = [4, 12, 26] as const satisfies Settings['general']['weeks'][];

const HOMES: { value: Settings['general']['home']; label: Key }[] = [
  { value: 'overview', label: 'overview.title' },
  { value: 'inbox', label: 'inbox.title' },
  { value: 'repos', label: 'repos.title' },
  { value: 'stock', label: 'backlog.title' },
  { value: 'bots', label: 'bots.title' },
];

type SettingsPageProps = { settings: Settings; onChange: (change: SettingsChange) => void };

export function SettingsPage({ settings, onChange }: SettingsPageProps) {
  const { t } = useI18n();
  const [path] = useLocation();
  const search = useSearch();
  const current = SECTIONS.find((section) => section.path === path) ?? SECTIONS[0];
  // cosmos's tab bar only brings the active tab into view when it changes: opened on one of the
  // last sections, a phone does not show it, and a late font or a larger text pushes it out again.
  // Watching the sizes covers the arrival too. To be removed when cosmos does it.
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = tabs.current!;
    // Only the row is scrolled: `scrollIntoView` would also bring the page back up to it.
    const show = () => {
      const tab = row.querySelector('[aria-current="page"]')!;
      let box = tab.parentElement!;
      while (box !== row && getComputedStyle(box).overflowX !== 'auto') box = box.parentElement!;
      const inside = box.getBoundingClientRect();
      const { left, right } = tab.getBoundingClientRect();
      if (left < inside.left) box.scrollLeft += Math.floor(left - inside.left);
      else if (right > inside.right) box.scrollLeft += Math.ceil(right - inside.right);
    };
    // The tabs too: the box of what holds them keeps the width of the screen.
    const watch = new ResizeObserver(show);
    for (const one of [row, ...row.querySelectorAll('[data-tab-link]')]) watch.observe(one);
    return () => watch.disconnect();
  }, []);

  return (
    <>
      <PageHeader as="h1" title={t('settings.title')} description={t(current.description)} />
      <div ref={tabs}>
        <Tabs value={current.path} labels={{ navigation: t('settings.tabs') }}>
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
      </div>
      <Switch>
        <Route path="/settings/sources">
          <SourcesPage lateMinutes={settings.alerts.lateMinutes} />
        </Route>
        <Route path="/settings/repos">
          <ReposPage settings={settings.repos} onChange={(repos) => onChange({ repos })} />
        </Route>
        <Route path="/settings/spaces">
          <SpacesPage />
        </Route>
        <Route path="/settings/rules">
          <RulesPage settings={settings.rules} onChange={(rules) => onChange({ rules })} />
        </Route>
        <Route path="/settings/overview">
          <OverviewSettings
            settings={settings.overview}
            onChange={(overview) => onChange({ overview })}
          />
        </Route>
        <Route path="/settings/alerts">
          <AlertsPage settings={settings.alerts} onChange={(alerts) => onChange({ alerts })} />
        </Route>
        <Route path="/settings/security">
          <SecurityPage />
        </Route>
        <Route path="/settings/data">
          <DataPage />
        </Route>
        <Route>
          <GeneralPage settings={settings} onChange={onChange} />
        </Route>
      </Switch>
    </>
  );
}

function GeneralPage({ settings, onChange }: SettingsPageProps) {
  const { t } = useI18n();
  const { general, appearance } = settings;
  const changeGeneral = (change: SettingsChange['general']) => onChange({ general: change });
  const changeLook = (change: SettingsChange['appearance']) => onChange({ appearance: change });

  return (
    <>
      <Section
        title={t('settings.general')}
        onReset={() => changeGeneral(DEFAULT_SETTINGS.general)}
      >
        <FormRow label={t('settings.language')} description={t('settings.language.help')}>
          <LanguageSelect
            fullWidth={false}
            value={general.language}
            onChange={(language) => changeGeneral({ language })}
          />
        </FormRow>
        <FormRow label={t('settings.home')} description={t('settings.home.help')}>
          {({ labelId, descriptionId }) => (
            <Select
              fullWidth={false}
              aria-labelledby={labelId}
              aria-describedby={descriptionId}
              value={general.home}
              options={HOMES.map(({ value, label }) => ({ value, label: t(label) }))}
              onChange={(event) =>
                changeGeneral({
                  home: HOMES.find((one) => one.value === event.target.value)?.value,
                })
              }
            />
          )}
        </FormRow>
        <FormRow label={t('settings.weeks')} description={t('settings.weeks.help')}>
          <SegmentedControl
            value={String(general.weeks)}
            options={WEEKS.map((weeks) => ({
              value: String(weeks),
              label: t('settings.weeks.option', { count: weeks }),
            }))}
            onChange={(value) =>
              changeGeneral({ weeks: WEEKS.find((weeks) => String(weeks) === value) })
            }
          />
        </FormRow>
      </Section>
      <Section
        title={t('settings.appearance')}
        onReset={() => changeLook(DEFAULT_SETTINGS.appearance)}
      >
        <AppearanceSettings
          themes={[COSMOS_SYSTEM_THEME, ...COSMOS_THEMES]}
          theme={appearance.theme}
          onThemeChange={(theme) => changeLook({ theme })}
          accent={appearance.accent}
          onAccentChange={(accent) => changeLook({ accent })}
          textSize={appearance.textSize}
          onTextSizeChange={(textSize) => changeLook({ textSize })}
          density={appearance.density}
          onDensityChange={(density) => changeLook({ density })}
          motion={appearance.motion}
          onMotionChange={(motion) => changeLook({ motion })}
        />
        <FormRow label={t('settings.sidebar')} description={t('settings.sidebar.help')}>
          <SegmentedControl
            value={appearance.sidebar}
            options={[
              { value: 'open', label: t('settings.sidebar.open') },
              { value: 'collapsed', label: t('settings.sidebar.collapsed') },
            ]}
            onChange={(sidebar) => changeLook({ sidebar })}
          />
        </FormRow>
      </Section>
    </>
  );
}
