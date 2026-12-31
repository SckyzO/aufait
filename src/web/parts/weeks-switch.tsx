import { SegmentedControl } from '@sckyzo/cosmos-react';
import { type Filter, WEEKS } from '../filter.ts';
import { useI18n } from '../i18n/index.ts';

/** How far back the figures of a page go. */
export function WeeksSwitch({
  filter,
  onFilter,
}: {
  filter: Filter;
  onFilter: (filter: Filter) => void;
}) {
  const { t } = useI18n();
  return (
    <SegmentedControl
      size="sm"
      aria-label={t('overview.weeks')}
      value={String(filter.weeks)}
      onChange={(value) =>
        onFilter({
          ...filter,
          weeks: WEEKS.find((weeks) => String(weeks) === value) ?? filter.weeks,
        })
      }
      options={WEEKS.map((weeks) => ({
        value: String(weeks),
        label: t('overview.weeks.option', { count: weeks }),
      }))}
    />
  );
}
