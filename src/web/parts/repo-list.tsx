import { Badge, IconBox, StackedList } from '@sckyzo/cosmos-react';
import { FolderGit2 } from 'lucide-react';
import type { RepoRow, RepoState } from '../../shared/api.ts';
import { useI18n } from '../i18n/index.ts';
import { Count, type OpenSubset } from './count.tsx';
import { repoDetail, stateOf } from './figures.ts';

const STATE_INTENT = {
  todo: 'info',
  ci_failed: 'danger',
  watch: 'warning',
  open: 'success',
  calm: 'success',
  unknown: 'neutral',
} as const satisfies Record<RepoState | 'unknown', string>;

export function StateBadge({ repo, size }: { repo: RepoRow; size?: 'sm' }) {
  const { t } = useI18n();
  // Not the state as it is: an unreadable repository must not pass for one that is fine.
  const state = stateOf(repo);
  return (
    <Badge {...(size && { size })} intent={STATE_INTENT[state]}>
      {t(`state.${state}`)}
    </Badge>
  );
}

/** Each row opens the tickets of its repository, or the forge when there is no `onOpen`. */
export function RepoList({ repos, onOpen }: { repos: RepoRow[]; onOpen?: OpenSubset }) {
  const i18n = useI18n();
  const { t } = i18n;
  return (
    <StackedList card={false} density="compact" className="px-6">
      {repos.map((repo) => (
        <StackedList.Item
          key={repo.id}
          avatar={<IconBox icon={FolderGit2} size="sm" />}
          title={
            onOpen ? (
              <Count subset={`repo:${repo.id}`} n={repo.open}>
                {repo.name}
              </Count>
            ) : (
              <>
                {repo.name}
                <span className="sr-only"> {t('item.new_tab')}</span>
              </>
            )
          }
          details={[repoDetail(repo, i18n)]}
          badge={<StateBadge repo={repo} size="sm" />}
          {...(onOpen ? { onClick: () => onOpen(`repo:${repo.id}`) } : { href: repo.url })}
        />
      ))}
    </StackedList>
  );
}
