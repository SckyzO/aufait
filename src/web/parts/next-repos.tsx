import { EmptyState, SectionCard } from '@sckyzo/cosmos-react';
import { Check } from 'lucide-react';
import type { RepoRow } from '../../shared/api.ts';
import { useI18n } from '../i18n/index.ts';
import type { OpenSubset } from './count.tsx';
import { nextRepos } from './figures.ts';
import { RepoList } from './repo-list.tsx';

export function NextRepos({ repos, onOpen }: { repos: RepoRow[]; onOpen: OpenSubset }) {
  const { t } = useI18n();
  const next = nextRepos(repos);
  return (
    <SectionCard as="h2" flush title={t('next.title')} desc={t('next.desc')}>
      {next.length > 0 ? (
        <RepoList repos={next} onOpen={onOpen} />
      ) : (
        <EmptyState compact icon={Check} title={t('next.none')} />
      )}
    </SectionCard>
  );
}
