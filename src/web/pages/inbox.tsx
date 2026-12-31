import { EmptyState, IconButton, Button, SectionCard, Tabs } from '@sckyzo/cosmos-react';
import { AlarmClockOff, Check, CircleHelp, Eye, Undo2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useSearch } from 'wouter';
import type { Inbox, ItemRow, ViewContext } from '../../shared/api.ts';
import type { useInbox } from '../api.ts';
import { type ListName, LISTS, pageHref, readList, type Weeks } from '../filter.ts';
import { type I18n, useI18n } from '../i18n/index.ts';
import type { MarksChange } from '../marks.ts';
import { isComplete, unreadable } from '../parts/figures.ts';
import { ItemList } from '../parts/item-list.tsx';
import { SnoozeMenu } from '../parts/snooze-menu.tsx';
import { useHideRepo, useMarksChange } from '../parts/undo-toast.tsx';
import { useFilter, ViewFrame } from '../parts/view-frame.tsx';
import { WaitingGrid } from '../parts/waiting-grid.tsx';

const listTitle = (list: ListName, { t }: I18n): string =>
  list === 'todo' || list === 'new' ? t(`subset.${list}`) : t(`inbox.${list}`);

type InboxProps = { defaultWeeks: Weeks; lists: ReturnType<typeof useInbox> };

export function InboxPage({ defaultWeeks, lists }: InboxProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const search = useSearch();
  const list = readList(search);
  const { filter, setFilter } = useFilter(defaultWeeks);
  const { data: inbox, context: overview } = lists;
  const oldest = inbox?.todo.reduce((min, row) => Math.min(min, row.since), Infinity);
  // Nothing hidden, no list of it: but it stays while I am on it.
  const tabs = LISTS.filter((name) => name !== 'hidden' || name === list || !!inbox?.hidden.length);
  // On a phone, the number goes under the name so that the lists show, and five take smaller words.
  const tabClass = `max-sm:flex-col max-sm:gap-0.5 max-sm:[&>span:last-child]:me-auto ${
    tabs.length > 4 ? 'max-sm:px-1! max-sm:text-xs' : 'max-sm:px-2!'
  }`;

  return (
    <ViewFrame
      name={t('inbox.title')}
      problem={t('problem.inbox')}
      title={t('inbox.title')}
      description={overview && descriptionOf(overview, oldest, i18n)}
      overview={overview}
      queries={[lists]}
      filter={filter}
      onFilter={setFilter}
    >
      {overview && inbox && (
        <>
          <Tabs value={list} variant="underline">
            <Tabs.List aria-label={t('inbox.lists')}>
              {tabs.map((name) => (
                <Tabs.Trigger
                  key={name}
                  value={name}
                  href={pageHref('/inbox', search, name)}
                  className={tabClass}
                  badge={<span data-list={name}>{i18n.number(inbox[name].length)}</span>}
                >
                  {listTitle(name, i18n)}
                </Tabs.Trigger>
              ))}
            </Tabs.List>
          </Tabs>
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-[minmax(0,8fr)_minmax(0,5fr)]">
            {/* The selection belongs to one list of one space. */}
            <ListCard
              key={`${list} ${filter.space}`}
              list={list}
              items={inbox[list]}
              overview={overview}
              stale={!!lists.error}
            />
            <WaitingGrid inbox={inbox} now={overview.now} />
          </div>
        </>
      )}
    </ViewFrame>
  );
}

function descriptionOf(
  { now, sources }: ViewContext,
  oldest: number | undefined,
  { t, ago }: I18n
): string | undefined {
  const texts = [];
  if (oldest !== undefined && oldest !== Infinity) {
    texts.push(`${t('subset.todo')}, ${t('box.todo.oldest', { ago: ago(oldest, now) })}`);
  }
  const missing = unreadable(sources);
  if (missing > 0) texts.push(t('overview.unreadable', { count: missing }));
  return texts.join('. ') || undefined;
}

type ListCardProps = { list: keyof Inbox; items: ItemRow[]; overview: ViewContext; stale: boolean };

function ListCard({ list, items, overview, stale }: ListCardProps) {
  const i18n = useI18n();
  const { t, date } = i18n;
  const change = useMarksChange();
  const hideRepo = useHideRepo();
  const rows = useRef<HTMLUListElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

  // What left the list, here or elsewhere, must not be acted upon, nor come back selected.
  const kept = items.filter(({ id }) => selected.has(id));
  if (kept.length < selected.size) setSelected(new Set(kept.map(({ id }) => id)));

  // The control that had the focus leaves with its row: the row that takes its place gets it.
  const left = useRef<{ id: string; index: number; row?: Element | null } | null>(null);
  useEffect(() => {
    if (left.current === null) return;
    const { id, index, row } = left.current;
    left.current = null;
    if (items[index]?.id === id) return;
    const links = rows.current?.querySelectorAll<HTMLElement>('[data-row-main]');
    const next = links?.[Math.min(index, links.length - 1)] ?? card.current;
    // After the menu or the dialog, which give the focus back as they close.
    requestAnimationFrame(() => {
      const active = document.activeElement;
      const isLost = !active || active === document.body || active.closest('[inert]') !== null;
      if (isLost || row?.contains(active)) next?.focus({ preventScroll: true });
    });
  }, [items]);

  /** The rows that are about to leave give the focus to the one that takes their place. */
  function leave(chosen: ItemRow[]) {
    const ids = chosen.map(({ id }) => id);
    const index = items.findIndex(({ id }) => ids.includes(id));
    const row = rows.current?.querySelectorAll('[data-row-main]')[index]?.closest('li');
    left.current = { id: items[index]?.id ?? '', index, row };
    setSelected((now) => new Set([...now].filter((id) => !ids.includes(id))));
  }

  function act(marksChange: MarksChange, chosen: ItemRow[]) {
    leave(chosen);
    change(marksChange, chosen, overview.now);
  }

  const canBeSeen = list === 'new' || list === 'waiting';
  const open = kept.filter(({ state }) => state === 'open');

  const rowActions = (item: ItemRow) => (
    <div className="flex items-center gap-1">
      {list === 'hidden' ? (
        <IconButton
          size="sm"
          aria-label={t('act.on', { action: t('act.show'), title: item.title })}
          title={t('act.show')}
          onClick={() => act({ action: 'show' }, [item])}
        >
          <Undo2 aria-hidden />
        </IconButton>
      ) : list === 'snoozed' ? (
        <IconButton
          size="sm"
          aria-label={t('act.on', { action: t('act.wake'), title: item.title })}
          title={t('act.wake')}
          onClick={() => act({ action: 'wake' }, [item])}
        >
          <AlarmClockOff aria-hidden />
        </IconButton>
      ) : (
        item.state === 'open' && (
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
        )
      )}
      {canBeSeen && (
        <IconButton
          size="sm"
          aria-label={t('act.on', { action: t('act.seen'), title: item.title })}
          title={t('act.seen')}
          onClick={() => act({ action: 'seen' }, [item])}
        >
          <Eye aria-hidden />
        </IconButton>
      )}
    </div>
  );

  const bulkActions =
    list === 'hidden' ? (
      <Button
        variant="secondary"
        size="sm"
        icon={Undo2}
        onClick={() => act({ action: 'show' }, kept)}
      >
        <span className="max-sm:sr-only">{t('act.show')}</span>
      </Button>
    ) : list === 'snoozed' ? (
      <Button
        variant="secondary"
        size="sm"
        icon={AlarmClockOff}
        onClick={() => act({ action: 'wake' }, kept)}
      >
        <span className="max-sm:sr-only">{t('act.wake')}</span>
      </Button>
    ) : (
      <>
        <SnoozeMenu
          disabled={open.length === 0}
          {...(open.length < kept.length && {
            note: t('snooze.closed', { count: open.length, total: kept.length }),
          })}
          onSnooze={(until) => act({ action: 'snooze', until }, open)}
          count={open.length}
          onHide={() => act({ action: 'hide' }, open)}
        />
        {canBeSeen && (
          <Button
            variant="secondary"
            size="sm"
            icon={Eye}
            onClick={() => act({ action: 'seen' }, kept)}
          >
            <span className="max-sm:sr-only">{t('act.seen')}</span>
          </Button>
        )}
      </>
    );

  const { visitRef } = overview;
  const description =
    list === 'todo'
      ? t('todo.desc')
      : list !== 'new'
        ? t(`inbox.${list}.desc`)
        : visitRef === null
          ? t('box.new.first')
          : t('inbox.new.desc', { date: date(visitRef) });

  return (
    <div ref={card} tabIndex={-1} className="outline-hidden">
      <SectionCard as="h2" flush title={listTitle(list, i18n)} desc={description}>
        {items.length > 0 ? (
          <ItemList
            ref={rows}
            items={items}
            now={overview.now}
            list={list}
            actions={rowActions}
            selection={{ selected, onChange: setSelected, actions: bulkActions }}
          />
        ) : stale ? (
          <EmptyState compact intent="warning" icon={CircleHelp} title={t('subset.empty')} />
        ) : (
          <NothingHere list={list} overview={overview} />
        )}
      </SectionCard>
    </div>
  );
}

function NothingHere({ list, overview }: { list: ListName; overview: ViewContext }) {
  const { t } = useI18n();
  const missing = unreadable(overview.sources);
  // What I snoozed or hid does not depend on a source.
  const isMine = list === 'snoozed' || list === 'hidden';
  if (!isMine && !isComplete(overview.sources)) {
    return (
      <EmptyState
        compact
        intent="warning"
        icon={CircleHelp}
        title={t(list === 'todo' ? 'todo.unknown' : 'subset.empty')}
        description={t('todo.unknown.help')}
      />
    );
  }
  return (
    <EmptyState
      compact
      intent={list === 'todo' ? 'success' : 'neutral'}
      icon={Check}
      title={t(list === 'todo' ? 'todo.none' : `inbox.${list}.none`)}
      description={
        missing > 0 && !isMine ? t('overview.unreadable', { count: missing }) : undefined
      }
    />
  );
}
