import { EmptyState, SectionCard } from '@sckyzo/cosmos-react';
import { Check, CircleHelp } from 'lucide-react';
import type { ReactNode } from 'react';
import type { RepoRow } from '../../shared/api.ts';
import { useI18n } from '../i18n/index.ts';
import type { OpenSubset } from './count.tsx';
import { nextRepos } from './figures.ts';
import { RepoList } from './repo-list.tsx';

type RepoCardProps = {
  title: string;
  desc?: string;
  repos: RepoRow[];
  watchDays: number;
  onOpen: OpenSubset;
  /** Whether all was read: an empty card says nothing otherwise. */
  complete: boolean;
  /** What an empty card says. */
  none: string;
  action?: ReactNode;
};

/** A short list of repositories, under a title. */
export function RepoCard(props: RepoCardProps) {
  const { t } = useI18n();
  const { repos, complete } = props;
  return (
    <SectionCard as="h2" flush title={props.title} desc={props.desc} action={props.action}>
      {repos.length > 0 ? (
        <RepoList repos={repos} watchDays={props.watchDays} onOpen={props.onOpen} />
      ) : (
        <EmptyState
          compact
          icon={complete ? Check : CircleHelp}
          title={complete ? props.none : t('overview.never_synced')}
        />
      )}
    </SectionCard>
  );
}

type NextProps = Pick<RepoCardProps, 'repos' | 'watchDays' | 'onOpen' | 'complete'>;

export function NextRepos({ repos, ...card }: NextProps) {
  const { t } = useI18n();
  return (
    <RepoCard
      {...card}
      title={t('next.title')}
      desc={t('next.desc')}
      none={t('next.none')}
      repos={nextRepos(repos)}
    />
  );
}
