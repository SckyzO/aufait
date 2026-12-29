import {
  AlertBanner,
  Badge,
  Drawer,
  EmptyState,
  ErrorState,
  LoadingState,
} from '@sckyzo/cosmos-react';
import { ExternalLink, FolderGit2, Inbox } from 'lucide-react';
import { useState } from 'react';
import type { Overview, Subset, SubsetKey } from '../../shared/api.ts';
import { useSubset } from '../api.ts';
import { errorText } from '../error-text.ts';
import type { Filter } from '../filter.ts';
import { type I18n, useI18n } from '../i18n/index.ts';
import { repoDetail, stateOf } from './figures.ts';
import { weekStart } from './flow-chart.tsx';
import { ItemList } from './item-list.tsx';
import { RepoList, STATE_INTENT } from './repo-list.tsx';

type SubsetDrawerProps = {
  /** Null when closed. */
  subset: SubsetKey | null;
  overview: Overview;
  stale: boolean;
  filter: Filter;
  onClose: () => void;
};

const repoOf = (subset: SubsetKey, { repos }: Overview) =>
  repos.find(({ id }) => `repo:${id}` === subset);

function titleOf(subset: SubsetKey, overview: Overview, i18n: I18n): string {
  const { t } = i18n;
  if (subset.startsWith('repo:')) return repoOf(subset, overview)?.name ?? '';
  if (subset.startsWith('idle:')) {
    return t('subset.idle', {
      age: t(`idle.${subset.slice(5) as Overview['idle'][number]['bucket']}`),
    });
  }
  for (const flow of ['opened', 'closed'] as const) {
    if (subset.startsWith(`${flow}:`)) {
      const weeksAgo = Number(subset.slice(flow.length + 1));
      return t(`subset.${flow}`, { day: weekStart(weeksAgo, overview.now, i18n) });
    }
  }
  return t(`subset.${subset as keyof Overview['boxes'] | 'asleep'}`);
}

export function SubsetDrawer({ subset, overview, stale, filter, onClose }: SubsetDrawerProps) {
  const i18n = useI18n();
  // The panel slides out with what it showed.
  const [last, setLast] = useState(subset);
  if (subset !== null && subset !== last) setLast(subset);
  const query = useSubset(subset, filter, overview);
  // Nothing read is not zero.
  const isUnknown =
    last !== null && repoOf(last, overview)?.readable === false && query.data?.items.length === 0;

  return (
    <Drawer open={subset !== null} onClose={onClose} width="w-[40rem]" initialFocus="title">
      <Drawer.Header
        title={last ? titleOf(last, overview, i18n) : ''}
        icon={last?.startsWith('repo:') ? FolderGit2 : Inbox}
        description={query.data && !isUnknown ? countOf(query.data, i18n) : undefined}
        onClose={onClose}
      />
      <Drawer.Body className="px-0">
        {stale && (
          <AlertBanner intent="warning">
            {i18n.t('problem.refresh', { date: i18n.date(overview.now) })}
          </AlertBanner>
        )}
        {last && <Content subset={last} query={query} overview={overview} />}
      </Drawer.Body>
    </Drawer>
  );
}

const countOf = ({ items, repos }: Subset, { t }: I18n): string =>
  repos.length > 0
    ? t('repos', { count: repos.length })
    : t('subset.count', { count: items.length });

type ContentProps = {
  subset: SubsetKey;
  query: ReturnType<typeof useSubset>;
  overview: Overview;
};

function Content({ subset, query, overview }: ContentProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const { data, error, refetch } = query;
  const repo = repoOf(subset, overview);
  const firstVisit = subset === 'new' && overview.visitRef === null;

  return (
    <>
      {repo && (
        <div className="flex flex-wrap items-center gap-3 px-6 pb-4 text-sm">
          <Badge intent={STATE_INTENT[repo.state]}>{t(`state.${stateOf(repo)}`)}</Badge>
          <span>{repoDetail(repo, i18n)}</span>
          <a
            href={repo.url}
            target="_blank"
            rel="noopener noreferrer"
            className="focus-visible:focus-indicator ms-auto inline-flex items-center gap-1 rounded-sm underline"
          >
            {t('subset.forge')}
            <ExternalLink className="size-4" aria-hidden />
            <span className="sr-only"> {t('item.new_tab')}</span>
          </a>
        </div>
      )}
      {data ? (
        data.items.length > 0 ? (
          <ItemList items={data.items} now={overview.now} />
        ) : data.repos.length > 0 ? (
          <RepoList repos={data.repos} />
        ) : (
          <EmptyState
            compact
            title={t(repo && !repo.readable ? 'state.unknown' : 'subset.empty')}
            {...(firstVisit && { description: t('box.new.first') })}
          />
        )
      ) : error ? (
        <ErrorState
          compact
          title={t('subset.error')}
          description={errorText(error, i18n)}
          onRetry={() => void refetch()}
        />
      ) : (
        <LoadingState compact />
      )}
    </>
  );
}
