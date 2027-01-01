import { IconButton } from '@sckyzo/cosmos-react';
import { AlarmClockOff, Eye, Undo2 } from 'lucide-react';
import type { ItemRow, Place } from '../../shared/api.ts';
import { useI18n } from '../i18n/index.ts';
import type { MarksChange } from '../marks.ts';
import { SnoozeMenu } from './snooze-menu.tsx';

type RowActionsProps = {
  item: ItemRow;
  /** The list that holds it. */
  list: Exclude<Place, 'bots'>;
  onAct: (change: MarksChange) => void;
  onHideRepo: () => void;
};

/** What can be done with one ticket, at the end of its row. */
export function RowActions({ item, list, onAct, onHideRepo }: RowActionsProps) {
  const { t } = useI18n();
  return (
    <div className="flex items-center gap-1">
      {list === 'hidden' ? (
        <IconButton
          size="sm"
          aria-label={t('act.on', { action: t('act.show'), title: item.title })}
          title={t('act.show')}
          onClick={() => onAct({ action: 'show' })}
        >
          <Undo2 aria-hidden />
        </IconButton>
      ) : list === 'snoozed' ? (
        <IconButton
          size="sm"
          aria-label={t('act.on', { action: t('act.wake'), title: item.title })}
          title={t('act.wake')}
          onClick={() => onAct({ action: 'wake' })}
        >
          <AlarmClockOff aria-hidden />
        </IconButton>
      ) : (
        item.state === 'open' && (
          <SnoozeMenu
            title={item.title}
            onSnooze={(until) => onAct({ action: 'snooze', until })}
            count={1}
            onHide={() => onAct({ action: 'hide' })}
            repo={{ name: item.repo, onHide: onHideRepo }}
          />
        )
      )}
      {(list === 'new' || list === 'waiting') && (
        <IconButton
          size="sm"
          aria-label={t('act.on', { action: t('act.seen'), title: item.title })}
          title={t('act.seen')}
          onClick={() => onAct({ action: 'seen' })}
        >
          <Eye aria-hidden />
        </IconButton>
      )}
    </div>
  );
}
