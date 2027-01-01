import {
  AlertBanner,
  Button,
  Drawer,
  EmptyState,
  ErrorState,
  LoadingState,
  Select,
} from '@sckyzo/cosmos-react';
import { ExternalLink, EyeOff, FolderGit2, Inbox, Pin } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useState } from 'react';
import type { IdleBucket, RepoRow, Subset, SubsetKey, ViewContext } from '../../shared/api.ts';
import { useChangeRepo, useRepos, useSubset } from '../api.ts';
import { errorText } from '../error-text.ts';
import type { Filter } from '../filter.ts';
import { type I18n, type Key, useI18n } from '../i18n/index.ts';
import { repoDetail } from './figures.ts';
import { weekStart } from './flow-chart.tsx';
import { ItemList } from './item-list.tsx';
import { RepoList, StateBadge } from './repo-list.tsx';
import { useHideRepo } from './undo-toast.tsx';

type Context = Pick<ViewContext, 'now' | 'visitRef' | 'rules' | 'demo' | 'spaces'>;

type SubsetDrawerProps = {
  /** Null when closed. */
  subset: SubsetKey | null;
  context: Context;
  /** Those the page already knows, for a title as the panel opens. */
  repos: RepoRow[];
  stale: boolean;
  filter: Filter;
  onClose: () => void;
};

/** The repository of a list about one, or of one of its ages. */
const repoIdOf = (subset: SubsetKey): string | undefined =>
  /^(?:repo|cell:[^:]+):(.+)$/.exec(subset)?.[1];

// A record, so that a key added to the API without a title does not compile.
const TITLES: Record<Exclude<SubsetKey, `${string}:${string}`>, Key> = {
  todo: 'subset.todo',
  waiting: 'inbox.waiting',
  nudge: 'subset.nudge',
  new: 'subset.new',
  snoozed: 'inbox.snoozed',
  hidden: 'inbox.hidden',
  ci_failed: 'subset.ci_failed',
  bots: 'subset.bots',
  tickets: 'subset.tickets',
  asleep: 'subset.asleep',
  bots_ready: 'subset.bots_ready',
  bots_failed: 'subset.bots_failed',
  bots_waiting: 'subset.bots_waiting',
};

/** `repo` is unknown until the list comes, when the page did not have it. */
export function titleOf(
  subset: SubsetKey,
  repo: RepoRow | undefined,
  now: number,
  i18n: I18n
): string {
  const { t } = i18n;
  const [kind, value] = subset.split(':');
  const name = repo?.name ?? t('subset.repo');
  switch (kind) {
    case 'repo':
      return name;
    case 'cell':
      return t('subset.cell', { repo: name, age: t(`idle.${value as IdleBucket}`) });
    case 'idle':
      return t('subset.idle', { age: t(`idle.${value as IdleBucket}`) });
    case 'open':
      // The end of a week, as the line dates it, is the start of the next one.
      return t('subset.open', { day: weekStart(Number(value) - 1, now, i18n) });
    case 'opened':
    case 'closed':
      return t(`subset.${kind}`, { day: weekStart(Number(value), now, i18n) });
    default:
      return t(TITLES[subset as keyof typeof TITLES]);
  }
}

export function SubsetDrawer({
  subset,
  context,
  repos,
  stale,
  filter,
  onClose,
}: SubsetDrawerProps) {
  const i18n = useI18n();
  // The panel slides out with what it showed.
  const [last, setLast] = useState(subset);
  if (subset !== null && subset !== last) setLast(subset);
  const query = useSubset(subset, filter, context);
  const id = last === null ? undefined : repoIdOf(last);
  // Once the rows arrive even a null repository is an answer: it may have left the space.
  const repo = query.data ? (query.data.repo ?? undefined) : repos.find((row) => row.id === id);
  const hideRepo = useHideRepo();

  // An old bookmark, or a repository hidden meanwhile: there is nothing to show.
  const isGone = subset?.startsWith('repo:') === true && query.data?.repo === null;
  const leave = useEffectEvent(onClose);
  useEffect(() => {
    if (isGone) leave();
  }, [isGone]);
  // Nothing read is not zero.
  const isUnknown =
    repo?.readable === false && query.data?.items.length === 0 && query.data.bots.length === 0;

  return (
    <Drawer open={subset !== null} onClose={onClose} width="w-[40rem]" initialFocus="title">
      <Drawer.Header
        title={last ? titleOf(last, repo, context.now, i18n) : ''}
        icon={id === undefined ? Inbox : FolderGit2}
        description={query.data && !isUnknown ? countOf(query.data, i18n) : undefined}
        onClose={onClose}
      />
      <Drawer.Body className="px-0">
        {stale && (
          <AlertBanner intent="warning">
            {i18n.t('problem.refresh', { date: i18n.date(context.now) })}
          </AlertBanner>
        )}
        {repo && last?.startsWith('repo:') && (
          <RepoActions
            key={repo.id}
            repo={repo}
            context={context}
            onHide={() => {
              onClose();
              hideRepo({ repoId: repo.id, repo: repo.name });
            }}
          />
        )}
        {last && <Content subset={last} repo={repo} query={query} context={context} />}
      </Drawer.Body>
    </Drawer>
  );
}

function countOf({ key, items, repos, bots }: Subset, { t }: I18n): string {
  if (key === 'ci_failed') return t('repos', { count: repos.length });
  if (key === 'bots' || key.startsWith('bots_')) return t('repo.bots', { count: items.length });
  // "0 tickets" above a list of updates would read as a mistake.
  if (items.length === 0 && bots.length > 0) return t('repo.bots', { count: bots.length });
  return t('subset.count', { count: items.length });
}

type RepoActionsProps = { repo: RepoRow; context: Context; onHide: () => void };

/** What I decide about this repository. A demonstration only takes hiding. */
function RepoActions({ repo, context, onHide }: RepoActionsProps) {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center gap-3 px-6 pb-4">
      {!context.demo && <RepoChoices id={repo.id} spaces={context.spaces} />}
      <Button variant="secondary" size="sm" icon={EyeOff} onClick={onHide}>
        {t('park.hide')}
      </Button>
    </div>
  );
}

function RepoChoices({ id, spaces }: { id: string; spaces: Context['spaces'] }) {
  const i18n = useI18n();
  const { t } = i18n;
  const repos = useRepos();
  const [failure, setFailure] = useState<Error | null>(null);
  const { mutate } = useChangeRepo(setFailure);
  const choice = repos.data?.find((one) => one.id === id)?.choice;
  const failed = failure ?? repos.error;
  const change = (value: Parameters<typeof mutate>[0]['change']) => {
    setFailure(null);
    mutate({ id, change: value });
  };

  return (
    <>
      {choice && (
        <>
          <Button
            variant={choice.pinned ? 'primary' : 'secondary'}
            size="sm"
            icon={Pin}
            aria-pressed={choice.pinned}
            onClick={() => change({ pinned: !choice.pinned })}
          >
            {t('park.pin')}
          </Button>
          {spaces.length > 0 && (
            <label className="flex max-w-full items-center gap-2 text-sm">
              {t('overview.space')}
              <Select
                size="sm"
                fullWidth={false}
                value={choice.space}
                options={[
                  { value: 'auto', label: t('park.space.auto') },
                  { value: 'none', label: t('park.space.none') },
                  ...spaces.map((space) => ({ value: space.id, label: space.name })),
                ]}
                onChange={({ target }) => change({ space: target.value })}
              />
            </label>
          )}
        </>
      )}
      {failed && (
        <AlertBanner intent="danger" title={t('problem.change')} className="w-full">
          {errorText(failed, i18n)}
        </AlertBanner>
      )}
    </>
  );
}

type ContentProps = {
  subset: SubsetKey;
  repo: RepoRow | undefined;
  query: ReturnType<typeof useSubset>;
  context: Context;
};

function Content({ subset, repo, query, context }: ContentProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const { data, error, refetch } = query;
  const firstVisit = subset === 'new' && context.visitRef === null;
  const botsTitle = useId();
  const detail = repo && repoDetail(repo, i18n, context.rules.watchDays);

  return (
    <>
      {repo && (
        <div className="flex flex-wrap items-center gap-3 px-6 pb-4 text-sm">
          <StateBadge repo={repo} />
          {detail && <span>{detail}</span>}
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
        data.items.length > 0 || data.bots.length > 0 ? (
          <>
            {data.items.length > 0 && <ItemList items={data.items} now={context.now} />}
            {data.bots.length > 0 && (
              <section aria-labelledby={botsTitle} className="mt-4">
                <h3 id={botsTitle} className="px-6 pb-1 text-sm font-semibold">
                  {t('subset.bots')}
                </h3>
                <ItemList items={data.bots} now={context.now} />
              </section>
            )}
          </>
        ) : data.repos.length > 0 ? (
          <RepoList repos={data.repos} watchDays={context.rules.watchDays} />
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
