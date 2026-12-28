import { Badge, IconBox, StackedList } from '@sckyzo/cosmos-react';
import { CircleDot, GitPullRequest } from 'lucide-react';
import type { ReactNode, Ref } from 'react';
import type { ItemRow } from '../../shared/api.ts';
import type { ReasonCode } from '../../shared/model.ts';
import type { ListName } from '../filter.ts';
import { type I18n, useI18n } from '../i18n/index.ts';

const RED: ReadonlySet<ReasonCode> = new Set<ReasonCode>(['ci_failed', 'conflict']);

/** Why the row is here. Only its list can tell, when nothing is asked of me. */
function itemBadge(item: ItemRow, list: ListName | undefined, { t, moment }: I18n) {
  const { state, reason, nudge, snoozedUntil, returnedAt } = item;
  if (list === 'snoozed') {
    return (
      <Badge size="sm">
        {snoozedUntil === null
          ? t('inbox.item.until_activity')
          : t('inbox.item.until', { date: moment(snoozedUntil) })}
      </Badge>
    );
  }
  if (state !== 'open') return <Badge size="sm">{t(`item.${state}`)}</Badge>;
  if (returnedAt !== null) {
    return (
      <Badge size="sm" intent="info">
        {t('inbox.item.returned')}
      </Badge>
    );
  }
  if (list === 'waiting') {
    return (
      <Badge size="sm" intent={nudge ? 'warning' : 'neutral'}>
        {t(nudge ? 'inbox.item.nudge' : 'inbox.item.waiting')}
      </Badge>
    );
  }
  if (list === 'new') return <Badge size="sm">{t('inbox.item.new')}</Badge>;
  if (reason === null) return undefined;
  const intent = RED.has(reason) ? 'danger' : reason === 'ready' ? 'success' : 'info';
  return (
    <Badge size="sm" intent={intent}>
      {t(`reason.${reason}`)}
    </Badge>
  );
}

type ItemListProps = {
  items: ItemRow[];
  now: number;
  /** The list these rows are, when it is one of the four. */
  list?: ListName;
  /** The controls at the end of a row. */
  actions?: (item: ItemRow) => ReactNode;
  selection?: {
    selected: ReadonlySet<string>;
    onChange: (selected: ReadonlySet<string>) => void;
    /** What can be done with the selection. */
    actions: ReactNode;
  };
  ref?: Ref<HTMLUListElement>;
};

/** Each row opens its item on the forge: nothing is read or answered here. */
export function ItemList({ items, now, list, actions, selection, ref }: ItemListProps) {
  const i18n = useI18n();
  const { t, ago } = i18n;
  const count = selection?.selected.size ?? 0;

  function toggle(id: string, checked: boolean) {
    const next = new Set(selection?.selected);
    if (checked) next.add(id);
    else next.delete(id);
    selection?.onChange(next);
  }

  return (
    <StackedList
      ref={ref}
      card={false}
      density="compact"
      className={selection ? 'px-4 sm:px-6' : 'px-6'}
    >
      {selection && (
        <StackedList.Header
          sticky
          className="-mx-4 min-h-11 px-4! sm:-mx-6 sm:px-6!"
          checked={count > 0 && count === items.length}
          indeterminate={count > 0 && count < items.length}
          onCheckedChange={(all) =>
            selection.onChange(new Set(all ? items.map(({ id }) => id) : []))
          }
          actions={count > 0 && selection.actions}
        >
          <span aria-live="polite">
            {count > 0 ? t('inbox.selected', { count }) : t('inbox.select')}
          </span>
        </StackedList.Header>
      )}
      {items.map((item) => {
        const time = ago(item.since, now);
        return (
          <StackedList.Item
            key={item.id}
            href={item.url}
            avatar={
              <IconBox
                icon={item.type === 'pr' ? GitPullRequest : CircleDot}
                size="sm"
                className={selection && 'max-sm:hidden'}
              />
            }
            title={
              <>
                {/* Written by anyone: it may be very long, and without a space to break at. */}
                <span className="line-clamp-2 wrap-anywhere">{item.title}</span>
                <span className="sr-only"> {t('item.new_tab')}</span>
              </>
            }
            details={[`${t(`item.${item.type}`)} ${item.repo} #${item.number}`, item.author]}
            badge={
              selection ? (
                <span className="flex flex-wrap items-center gap-x-2">
                  {itemBadge(item, list, i18n)}
                  {/* On a phone, the controls need the room at the end of the row. */}
                  <span className="text-xs/5 text-[var(--color-text-secondary)] sm:hidden">
                    {time}
                  </span>
                </span>
              ) : (
                itemBadge(item, list, i18n)
              )
            }
            timestamp={selection ? <span className="max-sm:hidden">{time}</span> : time}
            trailing={actions?.(item)}
            {...(selection && {
              checked: selection.selected.has(item.id),
              onCheckedChange: (checked: boolean) => toggle(item.id, checked),
            })}
          />
        );
      })}
    </StackedList>
  );
}
