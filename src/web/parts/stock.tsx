import { BarList, Link, SectionCard } from '@sckyzo/cosmos-react';
import { Archive, CircleCheck, CircleDot, CirclePlus } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { useSearch } from 'wouter';
import type { Overview, StockPage, SubsetKey, ViewContext } from '../../shared/api.ts';
import type { Settings } from '../../shared/settings.ts';
import { pageHref } from '../filter.ts';
import { useI18n } from '../i18n/index.ts';
import { BoxCard, BoxRow } from './box-card.tsx';
import { Columns, Curve } from './box-drawings.tsx';
import { Bar, type Part, partsOf, Ring } from './box-parts.tsx';
import { Count, CountButton, type OpenSubset } from './count.tsx';
import { weekStart } from './flow-chart.tsx';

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
  const search = useSearch();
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
          <CountButton subset="asleep" n={asleep} onOpen={onOpen}>
            {t('idle.asleep', { count: asleep })}
          </CountButton>
          <Link href={pageHref('/repos/stock', search)} className="text-sm">
            {t('idle.clean')}
          </Link>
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

type StockBoxesProps = {
  data: Pick<StockPage, 'open' | 'flow' | 'asleep'> & {
    context: Pick<ViewContext, 'now' | 'rules'>;
  };
  onOpen: OpenSubset;
  complete: boolean;
  look: Settings['overview']['boxes'];
};

type Box = Pick<
  ComponentProps<typeof BoxCard>,
  'label' | 'value' | 'icon' | 'iconIntent' | 'onClick' | 'sentence'
> & {
  parts: Part[];
  drawing: ReactNode; // in the `charts` look, with the line under it
  words: ReactNode;
  said?: string;
};

export function StockBoxes({ data, onOpen, complete, look }: StockBoxesProps) {
  const i18n = useI18n();
  const { t, number } = i18n;
  const { open, flow, asleep, context } = data;
  const total = open.at(-1)?.count ?? 0;
  const weeks = flow.length;
  const sumOf = (key: 'opened' | 'closed') => flow.reduce((sum, week) => sum + week[key], 0);
  const net = sumOf('opened') - sumOf('closed');
  // Nothing read is not zero.
  const sentence = (text: string) => (complete ? text : t('box.todo.unknown'));

  const split = partsOf({ nudge: asleep.count, other: total - asleep.count }, t).map((part) => ({
    ...part,
    label: t(part.kind === 'nudge' ? 'backlog.part.asleep' : 'backlog.part.active'),
  }));
  const ends = (from: string) => (
    <>
      <span>{from}</span>
      <span>{t('box.today')}</span>
    </>
  );

  const box = ({ parts, drawing, words, said, ...card }: Box) => (
    <BoxCard
      {...card}
      legendLines={2}
      longParts
      look={look}
      parts={parts}
      words={look === 'charts' && words}
      said={look === 'charts' && said}
      drawing={
        look === 'charts' ? (
          drawing
        ) : look === 'rings' ? (
          <Ring parts={parts} />
        ) : (
          <Bar parts={parts} />
        )
      }
    />
  );

  /** A total of the period: no list holds it, so it opens nothing. */
  const totalBox = (key: 'opened' | 'closed', color: string, icon: Box['icon']) => {
    const label = t(`flow.${key}`);
    const columns = flow.map((week) => {
      const title = t('box.day', {
        day: weekStart(week.weeksAgo, context.now, i18n),
        count: week[key],
      });
      return { title, parts: [{ n: week[key], color }] };
    });
    return box({
      icon,
      iconIntent: key === 'closed' ? 'success' : undefined,
      label,
      value: number(sumOf(key)),
      // In the other looks, a ring or a bar of one part, which the drawing of the weeks says better.
      parts: look === 'charts' ? [] : partsOf({ [key]: sumOf(key) }, t),
      drawing: <Columns columns={columns} />,
      words: ends(t('box.weeks', { count: weeks })),
      said: columns.map(({ title }) => title).join(', '),
      sentence: sentence(t('backlog.period', { count: weeks })),
    });
  };

  const history = t('box.history', { count: weeks, from: open[0]?.count ?? 0, to: total });

  return (
    <BoxRow minCardWidth="9rem">
      {box({
        icon: CircleDot,
        label: t('backlog.box.open'),
        value: <Count subset="tickets" n={total} />,
        onClick: () => onOpen('tickets'),
        parts: split,
        drawing: <Curve values={open.map(({ count }) => count)} title={history} />,
        words: ends(t('box.weeks', { count: weeks })),
        said: history,
        sentence: sentence(
          net === 0
            ? t('backlog.delta.none', { count: weeks })
            : t('backlog.delta', { change: `${net > 0 ? '+' : ''}${number(net)}`, count: weeks })
        ),
      })}
      {totalBox('opened', 'bg-brand-500', CirclePlus)}
      {totalBox('closed', 'bg-category-teal', CircleCheck)}
      {box({
        icon: Archive,
        iconIntent: 'warning',
        label: t('backlog.box.asleep'),
        value: <Count subset="asleep" n={asleep.count} />,
        onClick: () => onOpen('asleep'),
        parts: split,
        drawing: <Bar parts={split} />,
        words: <span>{t('backlog.share')}</span>,
        sentence: sentence(t('backlog.asleep.since', { count: context.rules.asleepDays })),
      })}
    </BoxRow>
  );
}
