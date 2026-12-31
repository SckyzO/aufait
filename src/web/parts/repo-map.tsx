import {
  NodeGrid,
  type NodeGridNode,
  type NodeGridState,
  SectionCard,
  StateMark,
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
import { repoDetail, repoText, stateOf } from './figures.ts';
import { ViewSwitch, type ViewMode } from './view-switch.tsx';

// In the order of the rules, which is the one of the legend. Shape and fill tell them apart too.
const LOOKS: Record<RepoState | 'unknown', Omit<NodeGridState, 'id' | 'label'>> = {
  todo: { intent: 'info', shape: 'circle' },
  ci_failed: { intent: 'danger', shape: 'square' },
  watch: { intent: 'warning', shape: 'diamond' },
  open: { intent: 'success', shape: 'circle' },
  calm: { intent: 'success', shape: 'circle', fill: 'hollow' },
  unknown: { intent: 'neutral', shape: 'circle' },
};
type State = keyof typeof LOOKS;
const STATES = Object.keys(LOOKS) as State[];

// NodeGrid's tooltip is a dark panel in both themes, gray-900 or gray-700: the words of a problem
// take a shade that reads on it (4.5:1).
const PROBLEM: Partial<Record<State, string>> = {
  todo: 'font-semibold text-blue-300',
  ci_failed: 'font-semibold text-red-400 dark:text-red-300',
  watch: 'font-semibold text-amber-400',
};
// The red and blue marks are made for a card: one shade lighter, they reach 3:1 on that panel. Not
// in forced colors, whose panel can be white.
const LIGHTER_MARKS =
  'not-forced-colors:[--color-red-500:var(--color-red-400)] not-forced-colors:[--color-blue-500:var(--color-blue-400)]';

// NodeGrid only adds words to the name of a mark along with a dot on it. This invisible character,
// at the end of a name, asks for the words alone.
const CI_UNREAD = '\u2060';

function TipDetail({ repo, watchDays }: { repo: RepoRow; watchDays: number }) {
  const i18n = useI18n();
  const state = stateOf(repo);
  const fine = state === 'open' || state === 'calm';
  return (
    <span className={`flex gap-1.5 ${LIGHTER_MARKS}`}>
      <span className="flex h-[1lh] items-center">
        <StateMark state={LOOKS[state]} {...(fine && { className: 'opacity-50' })} />
      </span>
      <span className={`min-w-0 wrap-break-word ${PROBLEM[state] ?? ''}`}>
        {/* NodeGrid writes the state just above: a repository that is fine does not say it twice. */}
        {fine ? repoDetail(repo, i18n, watchDays) : repoText(repo, i18n, watchDays)}
      </span>
    </span>
  );
}

type MapProps = {
  overview: Pick<Overview, 'repos' | 'spaces' | 'rules'>;
  onOpen: OpenSubset;
  complete: boolean;
};

export function RepoMap({ overview, onOpen, complete }: MapProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const [mode, setMode] = useState<ViewMode>('chart');
  const { repos, spaces, rules } = overview;

  const toLookAt = repos.filter(({ state }) => state !== 'open' && state !== 'calm').length;
  const node = (repo: RepoRow): NodeGridNode => {
    const state = stateOf(repo);
    return {
      id: repo.id,
      // An unknown state already says it.
      label: repo.ciUnknown && state !== 'unknown' ? `${repo.name}${CI_UNREAD}` : repo.name,
      // The line of a group counts by state every node that is not OK, and the legend already does.
      status: 'OK',
      state,
      // With nothing open, the state above is all there is to say.
      detail:
        state === 'calm' && !repoDetail(repo, i18n, rules.watchDays) ? undefined : (
          <TipDetail repo={repo} watchDays={rules.watchDays} />
        ),
    };
  };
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
          groups={groups}
          ariaLabel={t('map.label')}
          emptyMessage={t(complete ? 'map.none' : 'overview.never_synced')}
          labels={{
            groupSize: (count) => t('repos', { count }),
            node: (name, state) =>
              name.endsWith(CI_UNREAD)
                ? `${name.slice(0, -1)}, ${state}, ${t('repo.ci_unknown')}`
                : `${name}, ${state}`,
          }}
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
                <TableCell>{repoText(repo, i18n, rules.watchDays)}</TableCell>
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
