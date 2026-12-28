import { EmptyState, Link, SectionCard, SegmentedControl } from '@sckyzo/cosmos-react';
import { Check, CircleHelp } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useSearch } from 'wouter';
import type { Overview, SubsetKey } from '../../shared/api.ts';
import { useOverview } from '../api.ts';
import { type Filter, pageHref, type Weeks, WEEKS } from '../filter.ts';
import { type I18n, useI18n } from '../i18n/index.ts';
import { Boxes } from '../parts/boxes.tsx';
import type { OpenSubset } from '../parts/count.tsx';
import { isCalm, syncedAt, unreadable } from '../parts/figures.ts';
import { FlowChart } from '../parts/flow-chart.tsx';
import { ItemList } from '../parts/item-list.tsx';
import { NextRepos } from '../parts/next-repos.tsx';
import { RepoMap } from '../parts/repo-map.tsx';
import { StockByAge, StockByRepo } from '../parts/stock.tsx';
import { SubsetDrawer } from '../parts/subset-drawer.tsx';
import { useFilter, ViewFrame } from '../parts/view-frame.tsx';

export function OverviewPage({ defaultWeeks }: { defaultWeeks: Weeks }) {
  const i18n = useI18n();
  const { t } = i18n;
  const [open, setOpen] = useState<SubsetKey | null>(null);
  const { filter, setFilter } = useFilter(defaultWeeks);
  const query = useOverview(filter);
  const { data: overview } = query;

  return (
    <ViewFrame
      name={t('overview.title')}
      problem={t('problem.overview')}
      title={overview && titleOf(overview, filter, i18n)}
      description={overview && descriptionOf(overview, i18n)}
      overview={overview}
      queries={[query]}
      filter={filter}
      onFilter={setFilter}
      actions={
        <SegmentedControl
          size="sm"
          aria-label={t('overview.weeks')}
          value={String(filter.weeks)}
          onChange={(value) =>
            setFilter({
              ...filter,
              weeks: WEEKS.find((weeks) => String(weeks) === value) ?? filter.weeks,
            })
          }
          options={WEEKS.map((weeks) => ({
            value: String(weeks),
            label: t('overview.weeks.option', { count: weeks }),
          }))}
        />
      }
    >
      {overview && (
        <>
          <Figures overview={overview} onOpen={setOpen} />
          <SubsetDrawer
            subset={open}
            overview={overview}
            filter={filter}
            onClose={() => setOpen(null)}
          />
        </>
      )}
    </ViewFrame>
  );
}

function titleOf(overview: Overview, { space }: Filter, { t, today }: I18n): string {
  if (!isCalm(overview)) return today(overview.now);
  const name = overview.spaces.find(({ id }) => id === space)?.name;
  return name === undefined ? t('overview.calm') : t('overview.calm.space', { space: name });
}

function descriptionOf({ repos, sources, now }: Overview, { t, ago }: I18n): string {
  const at = syncedAt(sources);
  const missing = unreadable(sources);
  return [
    t('overview.followed', { count: repos.length }),
    at === null ? t('overview.never_synced') : t('overview.synced', { ago: ago(at, now) }),
    ...(missing > 0 ? [t('overview.unreadable', { count: missing })] : []),
  ].join(' ');
}

function Figures({ overview, onOpen }: { overview: Overview; onOpen: OpenSubset }) {
  return (
    <>
      <Boxes overview={overview} onOpen={onOpen} />
      <Row columns="lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <Todo overview={overview} />
        <FlowChart overview={overview} onOpen={onOpen} />
      </Row>
      <Row columns="lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <RepoMap overview={overview} onOpen={onOpen} />
        <NextRepos repos={overview.repos} onOpen={onOpen} />
      </Row>
      <Row columns="lg:grid-cols-2">
        <StockByRepo overview={overview} onOpen={onOpen} />
        <StockByAge overview={overview} onOpen={onOpen} />
      </Row>
    </>
  );
}

const Row = ({ columns, children }: { columns: string; children: ReactNode }) => (
  <div className={`grid grid-cols-[minmax(0,1fr)] items-stretch gap-6 ${columns}`}>{children}</div>
);

function Todo({ overview }: { overview: Overview }) {
  const { t } = useI18n();
  const search = useSearch();
  const { count } = overview.boxes.todo;
  return (
    <SectionCard
      as="h2"
      flush
      title={t('subset.todo')}
      desc={t('todo.desc')}
      action={
        count > 0 && (
          <Link href={pageHref('/inbox', search, 'todo')} className="text-xs">
            {t('todo.all', { count })}
          </Link>
        )
      }
    >
      {count > 0 ? (
        <ItemList items={overview.todo} now={overview.now} />
      ) : isCalm(overview) ? (
        <EmptyState compact intent="success" icon={Check} title={t('todo.none')} />
      ) : (
        <EmptyState
          compact
          intent="warning"
          icon={CircleHelp}
          title={t('todo.unknown')}
          description={t('todo.unknown.help')}
        />
      )}
    </SectionCard>
  );
}
