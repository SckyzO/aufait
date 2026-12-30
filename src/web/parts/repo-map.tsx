import {
  NodeGrid,
  type NodeGridNode,
  type NodeGridState,
  SectionCard,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@sckyzo/cosmos-react';
import { useState } from 'react';
import type { Overview, RepoRow, RepoState } from '../../shared/api.ts';
import { useI18n } from '../i18n/index.ts';
import { CountButton, type OpenSubset } from './count.tsx';
import { repoText, stateOf } from './figures.ts';
import { ViewSwitch, type ViewMode } from './view-switch.tsx';

// In the order of the rules, which is the one of the legend. Shape and fill tell them apart too.
const LOOKS: Record<RepoState | 'unknown', Omit<NodeGridState, 'id' | 'label'>> = {
  todo: { intent: 'info', shape: 'circle' },
  ci_failed: { intent: 'danger', shape: 'square' },
  watch: { intent: 'warning', shape: 'diamond' },
  open: { intent: 'success', shape: 'circle' },
  calm: { intent: 'success', shape: 'circle', fill: 'hollow' },
  unknown: { intent: 'warning', shape: 'diamond', fill: 'hollow' },
};
const STATES = Object.keys(LOOKS) as (keyof typeof LOOKS)[];

type MapProps = { overview: Overview; onOpen: OpenSubset; complete: boolean };

export function RepoMap({ overview, onOpen, complete }: MapProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const [mode, setMode] = useState<ViewMode>('chart');
  const { repos, spaces } = overview;

  const toLookAt = repos.filter(({ state }) => state !== 'open' && state !== 'calm').length;
  const node = (repo: RepoRow): NodeGridNode => ({
    id: repo.id,
    label: repo.name,
    // Only read for the counts of the header, which is not shown.
    status: 'UNKNOWN',
    state: stateOf(repo),
    detail: repoText(repo, i18n),
    ...(repo.ciUnknown && { marker: 'ci_unknown' }),
  });
  const known = new Set(spaces.map(({ id }) => id));
  const groups = [
    ...spaces.map(({ id, name }) => ({
      id,
      label: name,
      nodes: repos.filter(({ spaceId }) => spaceId === id).map(node),
    })),
    {
      id: '',
      label: t('map.no_space'),
      nodes: repos.filter(({ spaceId }) => !known.has(spaceId ?? '')).map(node),
    },
  ].filter(({ nodes }) => nodes.length > 0);

  return (
    <SectionCard
      as="h2"
      title={t('map.title', { count: toLookAt, total: repos.length })}
      desc={t('map.desc')}
      action={<ViewSwitch title={t('map.label')} value={mode} onChange={setMode} />}
    >
      {mode === 'chart' ? (
        <NodeGrid
          card={false}
          showCounts={false}
          legend
          showGroupCounts
          groupLabelCase="asWritten"
          states={STATES.map((id) => ({ id, label: t(`state.${id}`), ...LOOKS[id] }))}
          markers={[{ id: 'ci_unknown', label: t('repo.ci_unknown'), intent: 'warning' }]}
          groups={groups}
          ariaLabel={t('map.label')}
          emptyMessage={t(complete ? 'map.none' : 'overview.never_synced')}
          labels={{ groupSize: (count) => t('repos', { count }) }}
          onNodeSelect={({ id }) => onOpen(`repo:${id}`)}
        />
      ) : (
        <Table density="compact" stickyHeader containerClassName="max-h-[28rem]">
          <TableCaption className="sr-only">{t('map.label')}</TableCaption>
          <TableHead>
            <TableRow>
              <TableHeaderCell>{t('map.repo')}</TableHeaderCell>
              <TableHeaderCell>{t('map.state')}</TableHeaderCell>
              <TableHeaderCell>{t('map.why')}</TableHeaderCell>
              <TableHeaderCell>{t('subset.tickets')}</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {repos.map((repo) => (
              <TableRow key={repo.id}>
                <TableCell>{repo.name}</TableCell>
                <TableCell>{t(`state.${stateOf(repo)}`)}</TableCell>
                <TableCell>{repoText(repo, i18n)}</TableCell>
                <TableCell>
                  <CountButton subset={`repo:${repo.id}`} n={repo.open} onOpen={onOpen} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </SectionCard>
  );
}
