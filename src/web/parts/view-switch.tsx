import { SegmentedControl } from '@sckyzo/cosmos-react';
import { ChartColumn, Table2 } from 'lucide-react';
import { useI18n } from '../i18n/index.ts';

export type ViewMode = 'chart' | 'table';

type ViewSwitchProps = { title: string; value: ViewMode; onChange: (value: ViewMode) => void };

/** The table says in words, and to the keyboard, all that the drawing shows. */
export function ViewSwitch({ title, value, onChange }: ViewSwitchProps) {
  const { t } = useI18n();
  return (
    <SegmentedControl
      iconOnly
      size="sm"
      aria-label={t('view', { title })}
      value={value}
      onChange={onChange}
      options={[
        { value: 'chart', label: t('view.chart'), icon: ChartColumn },
        { value: 'table', label: t('view.table'), icon: Table2 },
      ]}
    />
  );
}
