import { EmptyState, SectionCard } from '@sckyzo/cosmos-react';
import { Check, CircleHelp } from 'lucide-react';
import type { RepoRow } from '../../shared/api.ts';
import { useI18n } from '../i18n/index.ts';
import type { OpenSubset } from './count.tsx';
import { nextRepos } from './figures.ts';
import { RepoList } from './repo-list.tsx';

type NextProps = { repos: RepoRow[]; onOpen: OpenSubset; complete: boolean };

export function NextRepos({ repos, onOpen, complete }: NextProps) {
  const { t } = useI18n();
  const next = nextRepos(repos);
  return (
    <SectionCard as="h2" flush title={t('next.title')} desc={t('next.desc')}>
      {next.length > 0 ? (
        <RepoList repos={next} onOpen={onOpen} />
      ) : (
        <EmptyState
          compact
          icon={complete ? Check : CircleHelp}
          title={t(complete ? 'next.none' : 'overview.never_synced')}
        />
      )}
    </SectionCard>
  );
}
