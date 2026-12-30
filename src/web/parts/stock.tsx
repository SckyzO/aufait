import { BarList, SectionCard } from '@sckyzo/cosmos-react';
import type { Overview, SubsetKey } from '../../shared/api.ts';
import { useI18n } from '../i18n/index.ts';
import { Count, CountButton, type OpenSubset } from './count.tsx';

const REPOS = 6;

type StockProps = { overview: Overview; onOpen: OpenSubset };

/** A bar whose label carries what it opens: BarList takes no attribute for its rows. */
const bar = (subset: SubsetKey, n: number, label: string) => ({
  id: subset,
  value: n,
  label: (
    <Count subset={subset} n={n}>
      {label}
    </Count>
  ),
});

export function StockByRepo({ overview, onOpen, complete }: StockProps & { complete: boolean }) {
  const { t } = useI18n();
  const total = overview.boxes.tickets.count;
  const largest = overview.repos
    .filter(({ open }) => open > 0)
    .sort((a, b) => b.open - a.open)
    .slice(0, REPOS);
  const [first, second] = largest;

  return (
    <SectionCard
      as="h2"
      title={
        first && second
          ? t('stock.title.top', {
              first: first.name,
              second: second.name,
              share: Math.round((100 * (first.open + second.open)) / total),
            })
          : t('stock.title')
      }
      desc={t('stock.desc')}
      empty={largest.length === 0}
      labels={{ empty: t(complete ? 'stock.none' : 'overview.never_synced') }}
    >
      <BarList
        aria-label={t('stock.title')}
        items={largest.map(({ id, name, open }) => bar(`repo:${id}`, open, name))}
        onItemClick={({ id }) => onOpen(id as SubsetKey)}
      />
    </SectionCard>
  );
}

export function StockByAge({ overview, onOpen }: StockProps) {
  const { t } = useI18n();
  const { idle, asleep, boxes } = overview;
  const total = boxes.tickets.count;
  const isOld = (bucket: (typeof idle)[number]['bucket']) =>
    bucket === 'm3_6' || bucket === 'gt_6m';
  const old = idle.reduce((sum, { bucket, count }) => sum + (isOld(bucket) ? count : 0), 0);

  return (
    <SectionCard
      as="h2"
      title={
        total > 0
          ? t('idle.title', { share: Math.round((100 * old) / total) })
          : t('idle.title.none')
      }
      desc={t('idle.desc')}
      footer={
        <>
          <span className="text-sm text-[var(--color-text-secondary)]">
            {t('idle.asleep', { count: asleep })}
          </span>
          <CountButton subset="asleep" n={asleep} onOpen={onOpen}>
            {t('idle.clean')}
          </CountButton>
        </>
      }
    >
      <BarList
        aria-label={t('idle.title.none')}
        items={idle.map(({ bucket, count }) => ({
          ...bar(`idle:${bucket}`, count, t(`idle.${bucket}`)),
          intent: isOld(bucket) ? 'warning' : 'brand',
        }))}
        onItemClick={({ id }) => onOpen(id as SubsetKey)}
      />
    </SectionCard>
  );
}
