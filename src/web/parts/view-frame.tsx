import {
  AlertBanner,
  Badge,
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  SegmentedControl,
} from '@sckyzo/cosmos-react';
import { Unplug } from 'lucide-react';
import { type ReactNode, useCallback, useEffect } from 'react';
import { useLocation, useSearch, useSearchParams } from 'wouter';
import type { ViewContext } from '../../shared/api.ts';
import { ApiError } from '../api.ts';
import { errorText } from '../error-text.ts';
import { type Filter, filterQuery, pageHref, readFilter, type Weeks } from '../filter.ts';
import { useI18n } from '../i18n/index.ts';
import { notices } from './figures.ts';
import { FirstCollection } from './first-collection.tsx';
import { LateBanner, NoAccessBanner } from './late-banner.tsx';
import { TokenBanner } from './token-banner.tsx';

/** The space and the period of the address. The rest of it stays as it is. */
export function useFilter(defaultWeeks: Weeks) {
  const [, setSearch] = useSearchParams();
  const setFilter = useCallback(
    (filter: Filter, options?: { replace: boolean }) =>
      setSearch((now) => {
        const next = new URLSearchParams(filterQuery(filter));
        const list = now.get('list');
        if (list !== null) next.set('list', list);
        return next;
      }, options),
    [setSearch]
  );
  return { filter: readFilter(useSearch(), defaultWeeks), setFilter };
}

type FiguresQuery = {
  data: unknown;
  error: Error | null;
  isPlaceholderData: boolean;
  refetch: () => unknown;
};

type ViewFrameProps = {
  /** The name of the page, until there is a title. */
  name: string;
  /** The title of the failure to load. */
  problem: string;
  title: string | undefined;
  description: string | undefined;
  overview: ViewContext | undefined;
  /** All that the page shows: it waits for each of them. */
  queries: FiguresQuery[];
  filter: Filter;
  onFilter: ReturnType<typeof useFilter>['setFilter'];
  /** More controls, beside the spaces. */
  actions?: ReactNode;
  children: ReactNode;
};

/** What every page of figures says the same way: loading, failing, late, or without a source. */
export function ViewFrame(props: ViewFrameProps) {
  const { overview, queries, filter, onFilter } = props;
  const i18n = useI18n();
  const { t, date } = i18n;
  const [, navigate] = useLocation();
  const search = useSearch();
  const failed = queries.find(({ error }) => error !== null);
  const error = failed?.error ?? null;

  // An old bookmark: the server refuses a space that is gone.
  const isGone =
    filter.space !== null && error instanceof ApiError && error.code === 'invalid_input';
  const { weeks } = filter;
  useEffect(() => {
    if (isGone) onFilter({ space: null, weeks }, { replace: true });
  }, [isGone, weeks, onFilter]);

  if (!overview || queries.some(({ data }) => data === undefined) || isGone) {
    return (
      <>
        <h1 className="sr-only">{props.name}</h1>
        {error && !isGone ? (
          <ErrorState
            title={props.problem}
            description={errorText(error, i18n)}
            onRetry={() => queries.forEach((query) => query.error && query.refetch())}
          />
        ) : (
          <LoadingState />
        )}
      </>
    );
  }

  const { sources, spaces } = overview;
  const isOutdated = queries.some(({ isPlaceholderData }) => isPlaceholderData);
  const said = notices(sources);
  return (
    <>
      <TokenBanner sources={said.tokens} />
      {failed?.error && (
        <AlertBanner
          role="status"
          intent="warning"
          title={t('problem.refresh', { date: date(overview.now) })}
        >
          {errorText(failed.error, i18n)}
        </AlertBanner>
      )}
      <LateBanner sources={said.late} now={overview.now} />
      <NoAccessBanner sources={said.noAccess} />
      <FirstCollection all={sources} collecting={said.first} />
      <PageHeader
        as="h1"
        title={props.title ?? props.name}
        badge={overview.demo && <Badge>{t('overview.demo')}</Badge>}
        description={sources.length > 0 ? props.description : undefined}
        actions={
          sources.length > 0 && (
            <>
              {spaces.length > 0 && (
                <SegmentedControl
                  size="sm"
                  aria-label={t('overview.space')}
                  value={filter.space ?? ''}
                  onChange={(space) => onFilter({ ...filter, space: space || null })}
                  options={[
                    { value: '', label: t('overview.space.all') },
                    ...spaces.map(({ id, name }) => ({ value: id, label: name })),
                  ]}
                />
              )}
              {props.actions}
            </>
          )
        }
      />
      {sources.length === 0 ? (
        <EmptyState
          icon={Unplug}
          intent="brand"
          title={t('source.none')}
          description={t('source.none.help')}
          action={
            <Button onClick={() => navigate(pageHref('/settings/sources', search))}>
              {t('sources.add')}
            </Button>
          }
        />
      ) : (
        // The figures of the previous filter, for the moment it takes to read the new ones. They
        // fade if it lasts.
        <div
          aria-busy={isOutdated}
          inert={isOutdated}
          className={`grid grid-cols-[minmax(0,1fr)] gap-6 transition-opacity ${isOutdated ? 'opacity-50 delay-200' : ''}`}
        >
          {props.children}
        </div>
      )}
    </>
  );
}
