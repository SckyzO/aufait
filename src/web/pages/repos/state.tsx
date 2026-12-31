import { Button, Drawer, EmptyState, SectionCard } from '@sckyzo/cosmos-react';
import { Archive, Bot, FolderGit2, TriangleAlert } from 'lucide-react';
import { type ComponentProps, type ReactNode, useState } from 'react';
import { useSearch, useSearchParams } from 'wouter';
import type { Overview, RepoRow, SubsetKey, ViewContext } from '../../../shared/api.ts';
import type { Settings } from '../../../shared/settings.ts';
import { useOverview } from '../../api.ts';
import { changedRepoQuery, readRepoQuery, type RepoQuery, type Weeks } from '../../filter.ts';
import { useI18n } from '../../i18n/index.ts';
import { useReposPage } from '../../pages-api.ts';
import { BoxCard, BoxRow } from '../../parts/box-card.tsx';
import { Columns, Marks } from '../../parts/box-drawings.tsx';
import { Bar, type Part, partsOf, Ring, spoken } from '../../parts/box-parts.tsx';
import { CiBySource } from '../../parts/ci-by-source.tsx';
import { Count, type OpenSubset } from '../../parts/count.tsx';
import { isComplete } from '../../parts/figures.ts';
import { RepoCard } from '../../parts/next-repos.tsx';
import { RepoList } from '../../parts/repo-list.tsx';
import { RepoMap } from '../../parts/repo-map.tsx';
import { SubsetDrawer } from '../../parts/subset-drawer.tsx';
import { descriptionOf, useFilter, ViewFrame } from '../../parts/view-frame.tsx';
import { ReposTable } from './table.tsx';

const URGENT_SHOWN = 8;

/** The repositories that a figure counts, when no key of the API names them. */
type Listed = { title: string; repos: RepoRow[] };

type StatePageProps = {
  defaultWeeks: Weeks;
  look: Settings['overview']['boxes'];
  tabs: ReactNode;
};

export function StatePage({ defaultWeeks, look, tabs }: StatePageProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const { filter, setFilter } = useFilter(defaultWeeks);
  const page = useReposPage(filter);
  // What the boxes draw. The navigation reads it already.
  const overview = useOverview(filter);
  const query = readRepoQuery(useSearch());
  const [, setSearch] = useSearchParams();
  const [subset, setSubset] = useState<SubsetKey | null>(null);
  const [listed, setListed] = useState<Listed | null>(null);

  const setQuery = (
    change: Partial<RepoQuery>,
    options?: { replace?: boolean; state?: object }
  ) => {
    // The table asks for the first page after a sort that already took us there: the same address
    // twice would make "back" do nothing.
    const next = changedRepoQuery(location.search, change);
    if (next !== null) setSearch(new URLSearchParams(next), options);
  };
  // The panel of a repository lives in the address, so that "back" closes it.
  const open: OpenSubset = (key) =>
    key.startsWith('repo:')
      ? setQuery({ repo: key.slice('repo:'.length) }, { state: { panel: true } })
      : setSubset(key);
  const close = () => {
    if (query.repo === null) setSubset(null);
    else if (history.state?.panel) history.back();
    // Reached by a link: there is nothing of mine to go back to.
    else setQuery({ repo: null }, { replace: true });
  };

  const context = page.data?.context;
  const complete = !!context && !page.error && isComplete(context.sources);
  return (
    <ViewFrame
      name={t('repos.title')}
      problem={t('park.problem')}
      title={t('repos.title')}
      description={
        context && !page.error ? descriptionOf(page.data!.repos.length, context, i18n) : undefined
      }
      overview={context}
      queries={[page, overview]}
      filter={filter}
      onFilter={setFilter}
    >
      {page.data && overview.data && context && (
        <>
          {tabs}
          <Boxes
            repos={page.data.repos}
            overview={overview.data}
            context={context}
            complete={complete}
            look={look}
            onOpen={open}
            onShow={setListed}
          />
          <RepoMap
            overview={{ repos: page.data.repos, spaces: context.spaces, rules: context.rules }}
            onOpen={open}
            complete={complete}
          />
          <div className="grid grid-cols-[minmax(0,1fr)] items-stretch gap-6 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
            <Urgent
              repos={page.data.repos}
              urgent={page.data.urgent}
              watchDays={context.rules.watchDays}
              complete={complete}
              onOpen={open}
              onShow={setListed}
            />
            <CiBySource
              repos={page.data.repos}
              sources={context.sources}
              onShow={(title, repos) => setListed({ title, repos })}
            />
          </div>
          <ReposTable
            repos={page.data.repos}
            context={context}
            query={query}
            onQuery={setQuery}
            onOpen={open}
            none={t(complete ? 'map.none' : 'overview.never_synced')}
          />
          {page.data.elsewhere.length > 0 && (
            <SectionCard
              as="h2"
              flush
              title={t('park.elsewhere.title')}
              desc={t('park.elsewhere.desc')}
            >
              <RepoList
                repos={page.data.elsewhere}
                watchDays={context.rules.watchDays}
                onOpen={open}
              />
            </SectionCard>
          )}
          <SubsetDrawer
            subset={query.repo === null ? subset : `repo:${query.repo}`}
            context={context}
            repos={[...page.data.repos, ...page.data.elsewhere]}
            stale={!!page.error}
            filter={filter}
            onClose={close}
          />
          <ListDrawer
            list={listed}
            watchDays={context.rules.watchDays}
            onClose={() => setListed(null)}
          />
        </>
      )}
    </ViewFrame>
  );
}

type UrgentProps = {
  repos: RepoRow[];
  urgent: string[];
  watchDays: number;
  complete: boolean;
  onOpen: OpenSubset;
  onShow: (list: Listed) => void;
};

function Urgent({ repos, urgent, watchDays, complete, onOpen, onShow }: UrgentProps) {
  const { t } = useI18n();
  const byId = new Map(repos.map((repo) => [repo.id, repo]));
  const all = urgent.flatMap((id) => byId.get(id) ?? []);
  const title = t('park.urgent.title');
  return (
    <RepoCard
      title={title}
      repos={all.slice(0, URGENT_SHOWN)}
      watchDays={watchDays}
      onOpen={onOpen}
      complete={complete}
      none={t('park.urgent.none')}
      action={
        all.length > URGENT_SHOWN && (
          <Button variant="link" size="sm" onClick={() => onShow({ title, repos: all })}>
            <span data-list="urgent" data-count={all.length}>
              {t('park.urgent.all', { count: all.length })}
            </span>
          </Button>
        )
      }
    />
  );
}

type ListDrawerProps = { list: Listed | null; watchDays: number; onClose: () => void };

function ListDrawer({ list, watchDays, onClose }: ListDrawerProps) {
  const { t } = useI18n();
  // The panel slides out with what it showed.
  const [last, setLast] = useState(list);
  if (list !== null && list !== last) setLast(list);
  return (
    <Drawer open={list !== null} onClose={onClose} width="w-[40rem]" initialFocus="title">
      <Drawer.Header
        title={last?.title ?? ''}
        icon={FolderGit2}
        description={last ? t('repos', { count: last.repos.length }) : undefined}
        onClose={onClose}
      />
      <Drawer.Body className="px-0">
        {last &&
          (last.repos.length > 0 ? (
            <RepoList repos={last.repos} watchDays={watchDays} />
          ) : (
            <EmptyState compact title={t('subset.empty')} />
          ))}
      </Drawer.Body>
    </Drawer>
  );
}

// The marks of the map, among the looks that the boxes know.
const TO_LOOK_AT = [
  ['todo', 'issue'],
  ['ci_failed', 'failed'],
  ['watch', 'nudge'],
] as const;

type BoxesProps = {
  repos: RepoRow[];
  overview: Overview;
  context: ViewContext;
  complete: boolean;
  look: Settings['overview']['boxes'];
  onOpen: OpenSubset;
  onShow: (list: Listed) => void;
};

type Box = Pick<
  ComponentProps<typeof BoxCard>,
  'label' | 'value' | 'icon' | 'intent' | 'iconIntent' | 'sentence' | 'onClick'
> & {
  parts: Part[];
  drawing: ReactNode; // of the `charts` look, with the line under it
  words: ReactNode;
  said?: string; // what that drawing shows beyond the legend
};

function Boxes({ repos, overview, context, complete, look, onOpen, onShow }: BoxesProps) {
  const { t, number } = useI18n();
  const { boxes, charts } = overview;

  const box = ({ parts, drawing, words, said, ...card }: Box) => (
    <BoxCard
      {...card}
      legendLines={3}
      longParts
      look={look}
      parts={parts}
      words={look === 'charts' && words}
      said={look === 'charts' && said}
      drawing={
        look === 'charts' ? (
          drawing
        ) : look === 'rings' ? (
          <Ring parts={parts} />
        ) : (
          <Bar parts={parts} />
        )
      }
    />
  );
  /** Zero never means "not read yet". */
  const unlessUnread = (count: number, sentence: string) =>
    count === 0 && !complete ? t('box.todo.unknown') : sentence;

  const toLook = repos.filter(({ state }) => TO_LOOK_AT.some(([known]) => known === state));
  const states = new Map<string, Part>(
    TO_LOOK_AT.flatMap(([state, kind]) =>
      partsOf({ [kind]: toLook.filter((repo) => repo.state === state).length }, t).map(
        (part) => [state, { ...part, label: t(`state.${state}`) }] as const
      )
    )
  );
  const stateParts = [...states.values()];

  const red = boxes.ci_failed;
  const failing = partsOf(charts.ci_failed.parts, t);
  const marks = charts.ci_failed.repos.map(({ id, name, kind }) => {
    const part = partsOf({ [kind]: 1 }, t)[0]!;
    return { id, title: `${name}: ${part.label}`, part };
  });

  const { asleep } = overview;
  const ages = partsOf({ nudge: asleep, other: boxes.tickets.count - asleep }, t).map((part) => ({
    ...part,
    label: t(part.kind === 'nudge' ? 'park.asleep' : 'park.active'),
  }));
  const idle = overview.idle.map(({ bucket, count }) => ({
    bucket,
    title: `${t(`idle.${bucket}`)}: ${number(count)}`,
    parts: [{ n: count, color: 'bg-gray-500' }],
  }));

  const updates = partsOf(charts.bots.parts, t);
  const robots = charts.bots.repos.map(({ name, parts }) => {
    const held = partsOf(parts, t);
    return { title: `${name}: ${spoken(held, number)}`, parts: held };
  });

  const perRepo = <span>{t('box.per_repo')}</span>;
  return (
    <BoxRow minCardWidth="9rem">
      {box({
        label: t('park.box.look'),
        icon: FolderGit2,
        intent: 'brand',
        value: (
          <span data-list="look" data-count={toLook.length}>
            {number(toLook.length)}
          </span>
        ),
        onClick: () => onShow({ title: t('park.box.look'), repos: toLook }),
        parts: stateParts,
        drawing: (
          <Marks
            marks={toLook.map(({ id, name, state }) => ({
              id,
              title: `${name}: ${t(`state.${state}`)}`,
              part: states.get(state)!,
            }))}
            parts={stateParts}
          />
        ),
        words: perRepo,
        sentence: unlessUnread(toLook.length, t('park.box.look.of', { total: repos.length })),
      })}
      {box({
        label: t('subset.ci_failed'),
        icon: TriangleAlert,
        intent: red.count > 0 ? 'danger' : 'neutral',
        iconIntent: 'danger',
        value: <Count subset="ci_failed" n={red.count} />,
        onClick: () => onOpen('ci_failed'),
        parts: failing,
        drawing: <Marks marks={marks} parts={failing} />,
        words: perRepo,
        sentence:
          red.first === null
            ? unlessUnread(red.count, t('box.ci_failed.none'))
            : t('box.ci_failed', { count: red.count, name: red.first }),
      })}
      {box({
        label: t('subset.asleep'),
        icon: Archive,
        value: <Count subset="asleep" n={asleep} />,
        onClick: () => onOpen('asleep'),
        parts: ages,
        drawing: <Columns columns={idle} numbers />,
        words: idle.map(({ bucket }) => (
          <span key={bucket} className="flex-auto text-center">
            {t(`park.idle.${bucket}.short`)}
          </span>
        )),
        said: t('park.ages', { ages: idle.map(({ title }) => title).join(', ') }),
        sentence: unlessUnread(asleep, t('park.asleep.since', { days: context.rules.asleepDays })),
      })}
      {box({
        label: t('subset.bots'),
        icon: Bot,
        value: <Count subset="bots" n={boxes.bots.count} />,
        onClick: () => onOpen('bots'),
        parts: updates,
        drawing: <Columns columns={robots} />,
        words: perRepo,
        said: t('repos', { count: robots.length }),
        // The legend already says how many are failing.
        sentence:
          updates.length === 0 &&
          unlessUnread(boxes.bots.count, t('box.bots', { count: boxes.bots.failed })),
      })}
    </BoxRow>
  );
}
