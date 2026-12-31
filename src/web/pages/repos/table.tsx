import { Button, DataTable, SearchInput, Select, type ColumnDef } from '@sckyzo/cosmos-react';
import { Pin } from 'lucide-react';
import type { RepoRow, ViewContext } from '../../../shared/api.ts';
import { type RepoQuery, SHOWN_STATES, type Sort, type SortKey } from '../../filter.ts';
import { useI18n } from '../../i18n/index.ts';
import { CountButton, type OpenSubset } from '../../parts/count.tsx';
import { repoDetail, stateOf } from '../../parts/figures.ts';
import { StateBadge } from '../../parts/repo-list.tsx';

const PAGE_SIZE = 25;

type Filters = Pick<RepoQuery, 'text' | 'state' | 'source'>;

export function filterRepos(repos: RepoRow[], { text, state, source }: Filters): RepoRow[] {
  const sought = text.trim().toLowerCase();
  return repos.filter(
    (repo) =>
      (state === null || stateOf(repo) === state) &&
      (source === null || repo.sourceId === source) &&
      `${repo.owner}/${repo.name}`.toLowerCase().includes(sought)
  );
}

// From what asks the most. What is not followed has no CI to place.
const CI_ORDER = ['failure', 'unknown', 'pending', 'success', 'none'] as const;

type SpaceName = (repo: RepoRow) => string | null;
type Value = (repo: RepoRow, spaceName: SpaceName) => string | number | null;

const VALUES: Record<SortKey, Value> = {
  name: ({ name, owner }) => `${name}/${owner}`,
  space: (repo, spaceName) => spaceName(repo),
  state: (repo) => SHOWN_STATES.indexOf(stateOf(repo)),
  tickets: ({ open }) => open,
  bots: ({ bots }) => bots,
  ci: ({ follow, ci }) => (follow === 'full' ? CI_ORDER.indexOf(ci) : null),
  activity: ({ activeAt }) => activeAt,
};

const collator = new Intl.Collator('en');

/** Pinned ones first, whatever the order asked. Without one, the rows stay where the map has them. */
export function orderRepos(repos: RepoRow[], sort: Sort, spaceName: SpaceName): RepoRow[] {
  const compare = (a: RepoRow, b: RepoRow): number => {
    if (!sort) return 0;
    const [x, y] = [a, b].map((repo) => VALUES[sort.key](repo, spaceName));
    // What has no figure is last, both ways.
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    const order =
      typeof x === 'string' ? collator.compare(x, y as string) : (x as number) - (y as number);
    return sort.direction === 'asc' ? order : -order;
  };
  return [...repos].sort((a, b) => Number(b.pinned) - Number(a.pinned) || compare(a, b));
}

type ReposTableProps = {
  /** All those of the map, in its order. */
  repos: RepoRow[];
  context: Pick<ViewContext, 'now' | 'rules' | 'sources' | 'spaces'>;
  query: RepoQuery;
  onQuery: (change: Partial<RepoQuery>, options?: { replace: boolean }) => void;
  onOpen: OpenSubset;
  /** What an empty table says, before any filter. */
  none: string;
};

export function ReposTable({ repos, context, query, onQuery, onOpen, none }: ReposTableProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const { sources, spaces, rules, now } = context;
  // One that is gone, or a bookmark of another instance, filters nothing.
  const source = sources.find(({ id }) => id === query.source)?.id ?? null;
  const filters = { text: query.text, state: query.state, source };
  const isFiltered = query.text !== '' || query.state !== null || source !== null;
  const spaceName: SpaceName = ({ spaceId }) =>
    spaces.find(({ id }) => id === spaceId)?.name ?? null;
  const rows = orderRepos(filterRepos(repos, filters), query.sort, spaceName);
  // Past the end, for one of a bookmark, is the last page and not an empty one.
  const page = Math.min(query.page, Math.max(1, Math.ceil(rows.length / PAGE_SIZE)));

  const columns: ColumnDef<RepoRow>[] = [
    {
      key: 'name',
      label: t('map.repo'),
      minWidth: '10rem',
      sortable: true,
      mobile: 'title',
      render: (repo) => (
        <span className="flex min-w-0 items-center gap-2">
          {repo.pinned && (
            <>
              <Pin className="size-3.5 shrink-0 fill-current" aria-hidden />
              <span className="sr-only">{t('park.pinned')} </span>
            </>
          )}
          <span className="min-w-0 wrap-anywhere">
            <bdi className="block font-medium">{repo.name}</bdi>
            <bdi className="block text-xs text-gray-600 dark:text-gray-400">{repo.owner}</bdi>
          </span>
        </span>
      ),
    },
    ...(spaces.length > 0
      ? [
          {
            key: 'space',
            label: t('overview.space'),
            minWidth: '7rem',
            sortable: true,
            render: (repo: RepoRow) => (
              <bdi className="wrap-anywhere">{spaceName(repo) ?? '–'}</bdi>
            ),
          },
        ]
      : []),
    {
      key: 'state',
      label: t('park.col.reason'),
      minWidth: '12rem',
      sortable: true,
      render: (repo) => {
        const detail = repoDetail(repo, i18n, rules.watchDays);
        return (
          <span className="inline-flex flex-col items-start gap-1 max-sm:items-end">
            <StateBadge repo={repo} size="sm" />
            {detail && <span className="text-xs text-gray-600 dark:text-gray-400">{detail}</span>}
          </span>
        );
      },
    },
    {
      key: 'tickets',
      label: t('subset.tickets'),
      width: '7rem',
      minWidth: '5rem',
      align: 'end',
      sortable: true,
      // A panel with nothing to list is not worth a link.
      render: (repo) =>
        repo.open > 0 ? (
          <CountButton subset={`repo:${repo.id}`} n={repo.open} onOpen={onOpen} />
        ) : (
          i18n.number(0)
        ),
    },
    {
      key: 'bots',
      label: t('subset.bots'),
      width: '9rem',
      minWidth: '7rem',
      align: 'end',
      sortable: true,
      // Not a button: nothing opens on the updates of one repository alone.
      render: (repo) => i18n.number(repo.bots),
    },
    {
      key: 'ci',
      label: t('park.col.ci'),
      width: '7rem',
      minWidth: '6rem',
      sortable: true,
      render: ({ follow, ci }) => (follow === 'full' ? t(`park.ci.state.${ci}`) : '–'),
    },
    {
      key: 'activity',
      label: t('park.col.activity'),
      width: '10rem',
      minWidth: '8rem',
      sortable: true,
      render: ({ activeAt }) => (activeAt === null ? '–' : i18n.ago(activeAt, now)),
    },
  ];

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <SearchInput
          aria-label={t('repos.search')}
          placeholder={t('repos.search')}
          value={query.text}
          onChange={(text) => onQuery({ text }, { replace: true })}
          className="min-w-0 grow sm:max-w-sm"
        />
        <Select
          fullWidth={false}
          aria-label={t('map.state')}
          value={query.state ?? ''}
          options={[
            { value: '', label: t('park.filter.state.all') },
            ...SHOWN_STATES.map((state) => ({ value: state, label: t(`state.${state}`) })),
          ]}
          onChange={({ target }) =>
            onQuery({ state: SHOWN_STATES.find((state) => state === target.value) ?? null })
          }
        />
        {sources.length > 1 && (
          <Select
            fullWidth={false}
            className="max-w-full"
            aria-label={t('park.filter.source')}
            value={source ?? ''}
            options={[
              { value: '', label: t('park.filter.source.all') },
              ...sources.map(({ id, name }) => ({ value: id, label: name })),
            ]}
            onChange={({ target }) => onQuery({ source: target.value || null })}
          />
        )}
      </div>
      <DataTable
        manual
        pagination="auto"
        page={page}
        pageSize={PAGE_SIZE}
        rowCount={rows.length}
        onPageChange={(page) => onQuery({ page })}
        mobileLayout="cards"
        aria-label={t('park.table')}
        rows={rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)}
        columns={columns}
        rowKey={({ id }) => id}
        onRowClick={({ id }) => onOpen(`repo:${id}`)}
        sort={query.sort}
        // The keys of the columns are those that the address takes.
        onSortChange={(sort) => onQuery({ sort: sort as Sort })}
        emptyTitle={isFiltered ? t('repos.match.none') : none}
        emptyAction={
          isFiltered && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onQuery({ text: '', state: null, source: null })}
            >
              {t('park.filter.clear')}
            </Button>
          )
        }
      />
    </div>
  );
}
