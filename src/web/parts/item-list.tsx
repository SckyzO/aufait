import { Badge, IconBox, StackedList } from '@sckyzo/cosmos-react';
import { CircleDot, GitPullRequest } from 'lucide-react';
import type { ItemRow } from '../../shared/api.ts';
import type { ReasonCode } from '../../shared/model.ts';
import { type I18n, useI18n } from '../i18n/index.ts';

const RED: ReadonlySet<ReasonCode> = new Set<ReasonCode>(['ci_failed', 'conflict']);

function itemBadge({ state, reason }: ItemRow, { t }: I18n) {
  if (state !== 'open') return <Badge size="sm">{t(`item.${state}`)}</Badge>;
  if (reason === null) return undefined;
  const intent = RED.has(reason) ? 'danger' : reason === 'ready' ? 'success' : 'info';
  return (
    <Badge size="sm" intent={intent}>
      {t(`reason.${reason}`)}
    </Badge>
  );
}

/** Each row opens its item on the forge: nothing is read or answered here. */
export function ItemList({ items, now }: { items: ItemRow[]; now: number }) {
  const i18n = useI18n();
  const { t, ago } = i18n;
  return (
    <StackedList card={false} density="compact" className="px-6">
      {items.map((item) => (
        <StackedList.Item
          key={item.id}
          href={item.url}
          avatar={<IconBox icon={item.type === 'pr' ? GitPullRequest : CircleDot} size="sm" />}
          title={
            <>
              {/* Written by anyone: it may be very long, and without a space to break at. */}
              <span className="line-clamp-2 wrap-anywhere">{item.title}</span>
              <span className="sr-only"> {t('item.new_tab')}</span>
            </>
          }
          details={[`${t(`item.${item.type}`)} ${item.repo} #${item.number}`, item.author]}
          badge={itemBadge(item, i18n)}
          timestamp={ago(item.since, now)}
        />
      ))}
    </StackedList>
  );
}
