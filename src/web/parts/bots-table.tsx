import { Badge, DataTable, EmptyState } from '@sckyzo/cosmos-react';
import type { BotsPage, BotState } from '../../shared/api.ts';
import { useI18n } from '../i18n/index.ts';

type BotRepo = BotsPage['repos'][number];
type BotsTableProps = {
  repos: BotRepo[];
  /** Whether everything has been read: without it, no row is not the same as no update. */
  complete: boolean;
  onOpen: (repoId: string) => void;
};

/** One row to a repository, in the order of the server: those with a failure first. */
export function BotsTable({ repos, complete, onOpen }: BotsTableProps) {
  const { t, number } = useI18n();
  if (repos.length === 0) {
    return <EmptyState compact title={t(complete ? 'bots.none' : 'bots.unknown')} />;
  }

  const column = (state: BotState, label: string) => ({
    key: state,
    label,
    align: 'end' as const,
    render: (repo: BotRepo) => {
      const n = repo[state].length;
      const figure = (
        <span data-state={state} className="tabular-nums">
          {number(n)}
        </span>
      );
      return state === 'failed' && n > 0 ? (
        <Badge size="sm" intent="danger">
          {figure}
        </Badge>
      ) : (
        figure
      );
    },
  });

  return (
    <DataTable
      aria-label={t('bots.table')}
      rows={repos}
      rowKey={(repo) => repo.repoId}
      onRowClick={(repo) => onOpen(repo.repoId)}
      pagination={false}
      mobileLayout="cards"
      card={false}
      columns={[
        {
          key: 'name',
          label: t('bots.repo'),
          mobile: 'title',
          render: (repo) => <bdi className="font-medium wrap-anywhere">{repo.name}</bdi>,
        },
        column('ready', t('bots.ready')),
        column('failed', t('box.part.failed')),
        column('waiting', t('bots.waiting')),
      ]}
    />
  );
}
