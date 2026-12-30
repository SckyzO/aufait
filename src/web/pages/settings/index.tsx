import {
  AppearanceSettings,
  Button,
  COSMOS_SYSTEM_THEME,
  COSMOS_THEMES,
  FormRow,
  PageHeader,
  SectionCard,
  SegmentedControl,
  Tabs,
} from '@sckyzo/cosmos-react';
import type { ReactNode } from 'react';
import { Route, Switch, useLocation, useSearch } from 'wouter';
import { DEFAULT_SETTINGS, type Settings } from '../../../shared/settings.ts';
import type { SettingsChange } from '../../api.ts';
import { pageHref } from '../../filter.ts';
import { useI18n } from '../../i18n/index.ts';
import { LanguageSelect } from '../../parts/language-select.tsx';
import { AlertsPage } from './alerts.tsx';
import { ReposPage } from './repos.tsx';
import { SourcesPage } from './sources.tsx';

// A tab for each page that exists, and its line in the `Switch`.
const SECTIONS = [
  { path: '/settings', label: 'settings.general', description: 'settings.description' },
  { path: '/settings/sources', label: 'settings.tab.sources', description: 'sources.description' },
  { path: '/settings/repos', label: 'settings.tab.repos', description: 'repos.description' },
  { path: '/settings/alerts', label: 'settings.tab.alerts', description: 'alerts.description' },
] as const;

const WEEKS = [4, 12, 26] as const satisfies Settings['general']['weeks'][];

type SettingsPageProps = { settings: Settings; onChange: (change: SettingsChange) => void };

export function SettingsPage({ settings, onChange }: SettingsPageProps) {
  const { t } = useI18n();
  const [path] = useLocation();
  const search = useSearch();
  const current = SECTIONS.find((section) => section.path === path) ?? SECTIONS[0];

  return (
    <>
      <PageHeader as="h1" title={t('settings.title')} description={t(current.description)} />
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
      <Switch>
        <Route path="/settings/sources">
          <SourcesPage lateMinutes={settings.alerts.lateMinutes} />
        </Route>
        <Route path="/settings/repos">
          <ReposPage settings={settings.repos} onChange={(repos) => onChange({ repos })} />
        </Route>
        <Route path="/settings/alerts">
          <AlertsPage settings={settings.alerts} onChange={(alerts) => onChange({ alerts })} />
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

type SectionProps = { title: string; onReset: () => void; children: ReactNode };

function Section({ title, onReset, children }: SectionProps) {
  const { t } = useI18n();
  return (
    <SectionCard
      as="h2"
      title={title}
      action={
        <Button
          variant="link"
          size="sm"
          aria-label={t('settings.reset.label', { section: title })}
          onClick={onReset}
        >
          {t('settings.reset')}
        </Button>
      }
    >
      <div className="grid gap-6">{children}</div>
    </SectionCard>
  );
}
