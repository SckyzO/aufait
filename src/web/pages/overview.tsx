import { EmptyState, Link, SectionCard, SegmentedControl } from '@sckyzo/cosmos-react';
import { Check, CircleHelp } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useSearch } from 'wouter';
import type { Overview, SubsetKey } from '../../shared/api.ts';
import type { Settings } from '../../shared/settings.ts';
import { useOverview } from '../api.ts';
import { type Filter, pageHref, type Weeks, WEEKS } from '../filter.ts';
import { type I18n, useI18n } from '../i18n/index.ts';
import { DisplayButton } from '../parts/box-display.tsx';
import { Boxes } from '../parts/boxes.tsx';
import type { OpenSubset } from '../parts/count.tsx';
import { isCalm, isComplete, syncedAt, unreadable } from '../parts/figures.ts';
import { FlowChart } from '../parts/flow-chart.tsx';
import { ItemList } from '../parts/item-list.tsx';
import { NextRepos } from '../parts/next-repos.tsx';
import { RepoMap } from '../parts/repo-map.tsx';
import { StockByAge, StockByRepo } from '../parts/stock.tsx';
import { SubsetDrawer } from '../parts/subset-drawer.tsx';
import { useFilter, ViewFrame } from '../parts/view-frame.tsx';

type OverviewPageProps = {
  defaultWeeks: Weeks;
  look: Settings['overview']['boxes'];
  onLook: (look: Settings['overview']['boxes']) => void;
};

export function OverviewPage({ defaultWeeks, look, onLook }: OverviewPageProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const [open, setOpen] = useState<SubsetKey | null>(null);
  const { filter, setFilter } = useFilter(defaultWeeks);
  const query = useOverview(filter);
  const { data: overview } = query;
  // History navigation can remove the repository or week while its drawer is open.
  if (open && overview && !query.isPlaceholderData) {
    if (open.startsWith('repo:') && !overview.repos.some(({ id }) => `repo:${id}` === open)) {
      setOpen(null);
    }
    if (/^(opened|closed):/.test(open) && Number(open.split(':')[1]) >= filter.weeks) {
      setOpen(null);
    }
  }
  const complete = !!overview && !query.error && isComplete(overview.sources);
  // The figures of the previous filter promise nothing about the space just chosen. They stay as
  // they were until the next ones come: only the title of the page would be read as an answer.
  const isKnownCalm = complete && !query.isPlaceholderData && isCalm(overview);

  return (
    <ViewFrame
      name={t('overview.title')}
      problem={t('problem.overview')}
      title={overview && !query.error ? titleOf(overview, filter, isKnownCalm, i18n) : undefined}
      description={overview && !query.error ? descriptionOf(overview, i18n) : undefined}
      overview={overview}
      queries={[query]}
      filter={filter}
      onFilter={setFilter}
      actions={
        <>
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
          <DisplayButton look={look} onLook={onLook} />
        </>
      }
    >
      {overview && (
        <>
          <Figures overview={overview} onOpen={setOpen} complete={complete} look={look} />
          <SubsetDrawer
            subset={open}
            context={overview}
            repos={overview.repos}
            stale={!!query.error}
            filter={filter}
            onClose={() => setOpen(null)}
          />
        </>
      )}
    </ViewFrame>
  );
}

function titleOf(overview: Overview, { space }: Filter, calm: boolean, { t, today }: I18n): string {
  if (!calm) return today(overview.now);
  const name = overview.spaces.find(({ id }) => id === space)?.name;
  return name === undefined ? t('overview.calm') : t('overview.calm.space', { space: name });
}

function descriptionOf({ repos, sources, now }: Overview, { t, ago }: I18n): string {
  const at = syncedAt(sources);
  const missing = unreadable(sources);
  const paused = sources.filter((source) => source.paused).length;
  return [
    t('overview.followed', { count: repos.length }),
    at === null ? t('overview.never_synced') : t('overview.synced', { ago: ago(at, now) }),
    // Its figures are still counted, and the date leaves it out.
    ...(paused > 0 ? [t('overview.paused', { count: paused })] : []),
    ...(missing > 0 ? [t('overview.unreadable', { count: missing })] : []),
  ].join(' ');
}

type FiguresProps = {
  overview: Overview;
  onOpen: OpenSubset;
  complete: boolean;
  look: Settings['overview']['boxes'];
};

function Figures({ overview, onOpen, complete, look }: FiguresProps) {
  return (
    <>
      <Boxes overview={overview} onOpen={onOpen} complete={complete} look={look} />
      <Row columns="lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <Todo overview={overview} calm={complete && isCalm(overview)} />
        <FlowChart overview={overview} onOpen={onOpen} />
      </Row>
      <Row columns="lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <RepoMap overview={overview} onOpen={onOpen} complete={complete} />
        <NextRepos repos={overview.repos} onOpen={onOpen} complete={complete} />
      </Row>
      <Row columns="lg:grid-cols-2">
        <StockByRepo overview={overview} onOpen={onOpen} complete={complete} />
        <StockByAge overview={overview} onOpen={onOpen} />
      </Row>
    </>
  );
}

const Row = ({ columns, children }: { columns: string; children: ReactNode }) => (
  <div className={`grid grid-cols-[minmax(0,1fr)] items-stretch gap-6 ${columns}`}>{children}</div>
);

function Todo({ overview, calm }: { overview: Overview; calm: boolean }) {
  const { t } = useI18n();
  const search = useSearch();
  const { count } = overview.boxes.todo;
  const missing = unreadable(overview.sources);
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
      ) : calm ? (
        <EmptyState
          compact
          intent="success"
          icon={Check}
          title={t('todo.none')}
          description={missing > 0 ? t('overview.unreadable', { count: missing }) : undefined}
        />
      ) : (
        <EmptyState
          compact
          intent="warning"
          icon={CircleHelp}
          title={t('todo.unknown')}
          description={isCalm(overview) ? undefined : t('todo.unknown.help')}
        />
      )}
    </SectionCard>
  );
}
