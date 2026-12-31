import { KpiGrid, SectionCard } from '@sckyzo/cosmos-react';
import { CircleCheck, Hourglass, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import type { BotsPage as Figures, BotState, SubsetKey } from '../../shared/api.ts';
import type { Settings } from '../../shared/settings.ts';
import type { Weeks } from '../filter.ts';
import { useI18n } from '../i18n/index.ts';
import { useBotsPage } from '../pages-api.ts';
import { BotsTable } from '../parts/bots-table.tsx';
import { BoxCard } from '../parts/box-card.tsx';
import { Columns } from '../parts/box-drawings.tsx';
import { Bar, type Part, partsOf, Ring } from '../parts/box-parts.tsx';
import { Count } from '../parts/count.tsx';
import { isComplete } from '../parts/figures.ts';
import { SubsetDrawer } from '../parts/subset-drawer.tsx';
import { useFilter, ViewFrame } from '../parts/view-frame.tsx';

type BotsPageProps = { defaultWeeks: Weeks; look: Settings['overview']['boxes'] };

export function BotsPage({ defaultWeeks, look }: BotsPageProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState<SubsetKey | null>(null);
  const { filter, setFilter } = useFilter(defaultWeeks);
  const query = useBotsPage(filter);
  const { data } = query;
  // History navigation can take the repository away while its drawer is open.
  if (open?.startsWith('repo:') && data && !query.isPlaceholderData) {
    if (!data.repos.some(({ repoId }) => `repo:${repoId}` === open)) setOpen(null);
  }
  const complete = !!data && !query.error && isComplete(data.context.sources);

  return (
    <ViewFrame
      name={t('bots.title')}
      problem={t('problem.bots')}
      title={t('bots.title')}
      description={t('bots.desc')}
      overview={data?.context}
      queries={[query]}
      filter={filter}
      onFilter={setFilter}
    >
      {data && (
        <>
          <Boxes repos={data.repos} complete={complete} look={look} onOpen={setOpen} />
          <SectionCard as="h2" flush title={t('bots.table')} desc={t('bots.table.desc')}>
            <BotsTable
              repos={data.repos}
              complete={complete}
              onOpen={(id) => setOpen(`repo:${id}`)}
            />
          </SectionCard>
          <SubsetDrawer
            subset={open}
            context={data.context}
            repos={[]}
            stale={!!query.error}
            filter={filter}
            onClose={() => setOpen(null)}
          />
        </>
      )}
    </ViewFrame>
  );
}

const BOXES = [
  { state: 'ready', icon: CircleCheck, kind: 'green', help: 'bots.ready.help' },
  { state: 'failed', icon: TriangleAlert, kind: 'failed', help: 'bots.failed.help' },
  { state: 'waiting', icon: Hourglass, kind: 'recent', help: 'bots.waiting.help' },
] as const;

type BoxesProps = {
  repos: Figures['repos'];
  complete: boolean;
  look: Settings['overview']['boxes'];
  onOpen: (subset: SubsetKey) => void;
};

/** What each state holds: of all the updates, and per repository in the order of the table. */
function Boxes({ repos, complete, look, onOpen }: BoxesProps) {
  const { t, number } = useI18n();
  const countOf = (state: BotState) => repos.reduce((sum, repo) => sum + repo[state].length, 0);
  const total = countOf('ready') + countOf('failed') + countOf('waiting');
  const label = {
    ready: t('bots.ready'),
    failed: t('box.part.failed'),
    waiting: t('bots.waiting'),
  };

  return (
    <KpiGrid minCardWidth="12rem">
      {BOXES.map(({ state, icon, kind, help }) => {
        const n = countOf(state);
        const parts: Part[] = partsOf({ [kind]: n, other: total - n }, t).map((part) =>
          part.kind === kind ? { ...part, label: label[state] } : part
        );
        const columns = repos.map((repo) => ({
          title: `${repo.name}: ${number(repo[state].length)}`,
          parts: partsOf({ [kind]: repo[state].length }, t),
        }));
        return (
          <BoxCard
            key={state}
            icon={icon}
            intent={state === 'failed' && n > 0 ? 'danger' : 'neutral'}
            {...(state === 'failed' && { iconIntent: 'danger' })}
            label={label[state]}
            value={<Count subset={`bots_${state}`} n={n} />}
            onClick={() => onOpen(`bots_${state}`)}
            look={look}
            parts={parts}
            legendLines={2}
            words={look === 'charts' && <span>{t('box.per_repo')}</span>}
            said={
              look === 'charts' &&
              t('repos', { count: repos.filter((repo) => repo[state].length > 0).length })
            }
            drawing={
              look === 'charts' ? (
                <Columns columns={columns} />
              ) : look === 'rings' ? (
                <Ring parts={parts} />
              ) : (
                <Bar parts={parts} />
              )
            }
            sentence={n === 0 && !complete ? t('box.todo.unknown') : t(help)}
          />
        );
      })}
    </KpiGrid>
  );
}
