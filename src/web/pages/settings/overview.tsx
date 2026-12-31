import { CheckboxGroup } from '@sckyzo/cosmos-react';
import { DEFAULT_SETTINGS, OVERVIEW_BLOCKS, type OverviewBlock } from '../../../shared/settings.ts';
import type { Settings } from '../../../shared/settings.ts';
import { type Key, useI18n } from '../../i18n/index.ts';
import { LookPicker } from '../../parts/box-display.tsx';
import { Section } from './section.tsx';

type Shown = Settings['overview'];
type Named = [OverviewBlock, Key][];

// In the order of the screen.
const BOXES: Named = [
  ['todo', 'subset.todo'],
  ['new', 'subset.new'],
  ['nudge', 'subset.nudge'],
  ['ci_failed', 'subset.ci_failed'],
  ['bots', 'subset.bots'],
  ['tickets', 'subset.tickets'],
];
const PANELS: Named = [
  ['todo_list', 'show.todo_list'],
  ['flow', 'show.flow'],
  ['map', 'map.label'],
  ['next', 'next.title'],
  ['stock_repo', 'stock.title'],
  ['stock_age', 'idle.title.none'],
];

type OverviewSettingsProps = { settings: Shown; onChange: (change: Partial<Shown>) => void };

export function OverviewSettings({ settings, onChange }: OverviewSettingsProps) {
  const { t } = useI18n();
  const { boxes, hidden } = settings;

  const group = (legend: string, blocks: Named) => (
    <CheckboxGroup
      legend={legend}
      options={blocks.map(([value, label]) => ({ value, label: t(label) }))}
      value={blocks.flatMap(([block]) => (hidden.includes(block) ? [] : [block]))}
      onChange={(checked) => {
        const inGroup = new Set(blocks.map(([block]) => block));
        onChange({
          hidden: OVERVIEW_BLOCKS.filter((block) =>
            inGroup.has(block) ? !checked.includes(block) : hidden.includes(block)
          ),
        });
      }}
    />
  );

  return (
    <>
      <Section
        title={t('display.title')}
        onReset={() => onChange({ boxes: DEFAULT_SETTINGS.overview.boxes })}
      >
        <LookPicker look={boxes} onLook={(boxes) => onChange({ boxes })} />
      </Section>
      <Section
        title={t('show.blocks')}
        onReset={() => onChange({ hidden: DEFAULT_SETTINGS.overview.hidden })}
      >
        <div className="grid gap-6 sm:grid-cols-2">
          {group(t('show.boxes'), BOXES)}
          {group(t('show.panels'), PANELS)}
        </div>
      </Section>
    </>
  );
}
