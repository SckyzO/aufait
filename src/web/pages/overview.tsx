import {
  AlertBanner,
  Badge,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  SectionCard,
  SegmentedControl,
} from '@sckyzo/cosmos-react';
import { Check, CircleHelp, Unplug } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { useSearch, useSearchParams } from 'wouter';
import type { Overview, SubsetKey } from '../../shared/api.ts';
import { ApiError, useOverview } from '../api.ts';
import { errorText } from '../error-text.ts';
import { type Filter, filterQuery, readFilter, type Weeks, WEEKS } from '../filter.ts';
import { type I18n, useI18n } from '../i18n/index.ts';
import { Boxes } from '../parts/boxes.tsx';
import { CountButton, type OpenSubset } from '../parts/count.tsx';
import { isCalm, syncedAt, unreadable } from '../parts/figures.ts';
import { FlowChart } from '../parts/flow-chart.tsx';
import { ItemList } from '../parts/item-list.tsx';
import { LateBanner } from '../parts/late-banner.tsx';
import { NextRepos } from '../parts/next-repos.tsx';
import { RepoMap } from '../parts/repo-map.tsx';
import { StockByAge, StockByRepo } from '../parts/stock.tsx';
import { SubsetDrawer } from '../parts/subset-drawer.tsx';

export function OverviewPage({ defaultWeeks }: { defaultWeeks: Weeks }) {
  const i18n = useI18n();
  const { t, date } = i18n;
  const search = useSearch();
  const [, setSearch] = useSearchParams();
  const [open, setOpen] = useState<SubsetKey | null>(null);

  const filter = readFilter(search, defaultWeeks);
  const query = useOverview(filter);
  const { data: overview, error, dataUpdatedAt, isPlaceholderData, refetch } = query;
  const change = (next: Partial<Filter>) => setSearch(filterQuery({ ...filter, ...next }));

  // An old bookmark: the server refuses a space that is gone.
  const isGone =
    filter.space !== null && error instanceof ApiError && error.code === 'invalid_input';
  useEffect(() => {
    if (isGone) setSearch(filterQuery({ space: null, weeks: filter.weeks }), { replace: true });
  }, [isGone, filter.weeks, setSearch]);

  if (!overview || isGone) {
    return (
      <>
        <h1 className="sr-only">{t('overview.title')}</h1>
        {error && !isGone ? (
          <ErrorState
            title={t('problem.overview')}
            description={errorText(error, i18n)}
            onRetry={() => void refetch()}
          />
        ) : (
          <LoadingState />
        )}
      </>
    );
  }

  const { sources, spaces } = overview;
  return (
    <>
      <PageHeader
        as="h1"
        title={titleOf(overview, filter, i18n)}
        badge={overview.demo && <Badge>{t('overview.demo')}</Badge>}
        description={sources.length > 0 ? descriptionOf(overview, i18n) : undefined}
        actions={
          sources.length > 0 && (
            <>
              {spaces.length > 0 && (
                <SegmentedControl
                  size="sm"
                  aria-label={t('overview.space')}
                  value={filter.space ?? ''}
                  onChange={(space) => change({ space: space || null })}
                  options={[
                    { value: '', label: t('overview.space.all') },
                    ...spaces.map(({ id, name }) => ({ value: id, label: name })),
                  ]}
                />
              )}
              <SegmentedControl
                size="sm"
                aria-label={t('overview.weeks')}
                value={String(filter.weeks)}
                onChange={(value) => change({ weeks: WEEKS.find((w) => String(w) === value) })}
                options={WEEKS.map((weeks) => ({
                  value: String(weeks),
                  label: t('overview.weeks.option', { count: weeks }),
                }))}
              />
            </>
          )
        }
      />
      {error && (
        <AlertBanner
          role="status"
          intent="warning"
          title={t('problem.refresh', { date: date(dataUpdatedAt) })}
        >
          {errorText(error, i18n)}
        </AlertBanner>
      )}
      {sources.length === 0 ? (
        <EmptyState icon={Unplug} title={t('source.none')} description={t('source.none.help')} />
      ) : (
        <>
          <LateBanner overview={overview} />
          {/* The figures of the previous filter, for the moment it takes to read the new ones. */}
          <div
            aria-busy={isPlaceholderData}
            inert={isPlaceholderData}
            className="grid grid-cols-[minmax(0,1fr)] gap-6"
          >
            <Figures overview={overview} onOpen={setOpen} />
          </div>
          <SubsetDrawer
            subset={open}
            overview={overview}
            filter={filter}
            onClose={() => setOpen(null)}
          />
        </>
      )}
    </>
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
        <Todo overview={overview} onOpen={onOpen} />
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

function Todo({ overview, onOpen }: { overview: Overview; onOpen: OpenSubset }) {
  const { t } = useI18n();
  const { count } = overview.boxes.todo;
  return (
    <SectionCard
      as="h2"
      flush
      title={t('subset.todo')}
      desc={t('todo.desc')}
      action={
        count > 0 && (
          <CountButton subset="todo" n={count} onOpen={onOpen}>
            {t('todo.all', { count })}
          </CountButton>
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
