import { Button, EmptyState, SectionCard } from '@sckyzo/cosmos-react';
import { AlarmClock, Check, CircleHelp } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import type { ItemRow, StockResponse, SubsetKey } from '../../../shared/api.ts';
import type { Settings } from '../../../shared/settings.ts';
import { useOverview } from '../../api.ts';
import { filterQuery, type Weeks } from '../../filter.ts';
import { useI18n } from '../../i18n/index.ts';
import type { MarksChange } from '../../marks.ts';
import { useStockPage } from '../../pages-api.ts';
import { isComplete } from '../../parts/figures.ts';
import { FlowChart } from '../../parts/flow-chart.tsx';
import { IdleGrid } from '../../parts/idle-grid.tsx';
import { ItemList } from '../../parts/item-list.tsx';
import { useLeavingRows } from '../../parts/leaving-rows.ts';
import { SnoozeMenu } from '../../parts/snooze-menu.tsx';
import { StockLine } from '../../parts/stock-line.tsx';
import { StockBoxes } from '../../parts/stock.tsx';
import { SubsetDrawer } from '../../parts/subset-drawer.tsx';
import { useHideRepo, useMarksChange } from '../../parts/undo-toast.tsx';
import { descriptionOf, useFilter, ViewFrame } from '../../parts/view-frame.tsx';
import { WeeksSwitch } from '../../parts/weeks-switch.tsx';

type StockPageProps = {
  defaultWeeks: Weeks;
  look: Settings['overview']['boxes'];
  tabs: ReactNode;
};

export function StockPage({ defaultWeeks, look, tabs }: StockPageProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const [open, setOpen] = useState<SubsetKey | null>(null);
  const { filter, setFilter } = useFilter(defaultWeeks);
  const query = useStockPage(filter);
  const { data } = query;
  // How many repositories are followed. The navigation reads it already.
  const overview = useOverview(filter);
  // History navigation can change the space or the period under an open drawer.
  const asked = filterQuery(filter);
  const [last, setLast] = useState(asked);
  if (last !== asked) {
    setLast(asked);
    setOpen(null);
  }
  const complete = !!data && !query.error && isComplete(data.context.sources);

  return (
    <ViewFrame
      name={t('repos.title')}
      problem={t('backlog.problem')}
      title={t('repos.title')}
      description={
        data && overview.data && !query.error
          ? descriptionOf(overview.data.repos.length, data.context, i18n)
          : undefined
      }
      overview={data?.context}
      queries={[query, overview]}
      filter={filter}
      onFilter={setFilter}
      actions={<WeeksSwitch filter={filter} onFilter={setFilter} />}
    >
      {data && (
        <>
          {tabs}
          <StockBoxes data={data} onOpen={setOpen} complete={complete} look={look} />
          <div className="grid grid-cols-[minmax(0,1fr)] items-stretch gap-6 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
            <FlowChart overview={{ ...data.context, flow: data.flow }} onOpen={setOpen} />
            <StockLine
              open={data.open}
              now={data.context.now}
              sources={data.context.sources}
              onOpen={setOpen}
            />
          </div>
          <IdleGrid
            grid={data.grid}
            total={data.open.at(-1)?.count ?? 0}
            asleepDays={data.context.rules.asleepDays}
            complete={complete}
            onOpen={setOpen}
          />
          {/* The selection belongs to one space. */}
          <Asleep key={filter.space} data={data} complete={complete} onOpen={setOpen} />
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

type AsleepProps = { data: StockResponse; complete: boolean; onOpen: (subset: SubsetKey) => void };

function Asleep({ data, complete, onOpen }: AsleepProps) {
  const { t } = useI18n();
  const change = useMarksChange();
  const hideRepo = useHideRepo();
  const { count, first: items } = data.asleep;
  const { now, rules } = data.context;
  const { rows, card, kept, selected, setSelected, leave } = useLeavingRows(items);

  function act(marksChange: MarksChange, chosen: ItemRow[]) {
    leave(chosen);
    change(marksChange, chosen, now);
  }

  const rowActions = (item: ItemRow) => (
    <SnoozeMenu
      title={item.title}
      onSnooze={(until) => act({ action: 'snooze', until }, [item])}
      count={1}
      onHide={() => act({ action: 'hide' }, [item])}
      repo={{
        name: item.repo,
        onHide: () => {
          leave([item]);
          hideRepo(item);
        },
      }}
    />
  );
  const bulkActions = (
    <SnoozeMenu
      onSnooze={(until) => act({ action: 'snooze', until }, kept)}
      count={kept.length}
      onHide={() => act({ action: 'hide' }, kept)}
    />
  );

  return (
    <div ref={card} tabIndex={-1} className="outline-hidden">
      <SectionCard
        as="h2"
        flush
        title={t('backlog.box.asleep')}
        desc={[
          t('backlog.asleep.desc', { count: rules.asleepDays }),
          ...(count > 0 ? [t('backlog.asleep.snoozed')] : []),
        ].join('. ')}
        action={
          count > 0 && (
            <Button variant="link" size="sm" onClick={() => onOpen('asleep')}>
              {t('backlog.asleep.all', { count })}
            </Button>
          )
        }
      >
        {items.length > 0 ? (
          <ItemList
            ref={rows}
            items={items}
            now={now}
            actions={rowActions}
            selection={{ selected, onChange: setSelected, actions: bulkActions }}
          />
        ) : count > 0 ? (
          <EmptyState compact icon={AlarmClock} title={t('backlog.asleep.all_snoozed')} />
        ) : complete ? (
          <EmptyState compact intent="success" icon={Check} title={t('backlog.asleep.none')} />
        ) : (
          <EmptyState
            compact
            intent="warning"
            icon={CircleHelp}
            title={t('subset.empty')}
            description={t('todo.unknown.help')}
          />
        )}
      </SectionCard>
    </div>
  );
}
