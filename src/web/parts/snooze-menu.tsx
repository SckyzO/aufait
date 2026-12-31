import { Button, Input, Menu, Modal } from '@sckyzo/cosmos-react';
import { AlarmClock, CalendarDays, Coffee, EyeOff, FolderX, Sunrise } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { useI18n } from '../i18n/index.ts';
import { snoozeDays, snoozeUntil, snoozeUntilDay } from '../snooze.ts';

type SnoozeMenuProps = {
  /** The title of the row, for a menu of its own. Without it, the menu is the one of a selection. */
  title?: string;
  disabled?: boolean;
  /** What to know before choosing. */
  note?: string;
  /** Null until the next activity. */
  onSnooze: (until: number | null) => void;
  /** For good, and until I say otherwise: the ticket of the row, or those of a selection. */
  onHide: () => void;
  /** How many tickets that is. */
  count: number;
  /** The repository of the row. A selection may be of several: it has none. */
  repo?: { name: string; onHide: () => void };
};

export function SnoozeMenu({ title, disabled, note, onSnooze, ...hiding }: SnoozeMenuProps) {
  const { t } = useI18n();
  const [picking, setPicking] = useState(false);
  const label = t('act.snooze');

  return (
    <>
      <Menu align="end">
        {title === undefined ? (
          <Menu.Trigger variant="secondary" size="sm" icon={AlarmClock} disabled={disabled}>
            {/* On a phone, the icon alone: the bar of a selection has no room for more. */}
            <span className="max-sm:sr-only">{label}</span>
          </Menu.Trigger>
        ) : (
          <Menu.Trigger
            // The look of a small IconButton, which cosmos 0.21.0 does not let another button take.
            className="inline-flex h-ctrl-28 w-ctrl-28 items-center justify-center rounded-md text-[var(--color-text-muted)] hover:bg-black/5 hover:text-[var(--color-text-primary)] dark:hover:bg-white/10"
            aria-label={t('act.on', { action: label, title })}
            title={label}
          >
            <AlarmClock className="size-4" aria-hidden />
          </Menu.Trigger>
        )}
        <Menu.Content width="w-72" aria-label={t('snooze.until')}>
          <Choices note={note} onSnooze={onSnooze} onPick={() => setPicking(true)} />
          <Menu.Separator />
          <Hiding {...hiding} />
        </Menu.Content>
      </Menu>
      <Modal open={picking} onClose={() => setPicking(false)} size="sm">
        <DayForm
          onClose={() => setPicking(false)}
          onSnooze={(until) => {
            setPicking(false);
            onSnooze(until);
          }}
        />
      </Modal>
    </>
  );
}

type ChoicesProps = Pick<SnoozeMenuProps, 'note' | 'onSnooze'> & { onPick: () => void };

function useToday() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const refresh = () => setNow(new Date());
    const timer = setTimeout(refresh, midnight.getTime() - Date.now());
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [now]);
  return now;
}

/** Apart, to read the clock when the menu opens: the page may have been there since yesterday. */
function Choices({ note, onSnooze, onPick }: ChoicesProps) {
  const { t, moment } = useI18n();
  const now = useToday();
  return (
    <Menu.Group label={t('snooze.until')}>
      {note && <p className="px-4 pb-2 text-xs text-[var(--color-text-secondary)]">{note}</p>}
      {(['tomorrow', 'monday'] as const).map((choice) => {
        const until = snoozeUntil(choice, now);
        return (
          <Menu.Item
            key={choice}
            icon={choice === 'tomorrow' ? Sunrise : AlarmClock}
            description={moment(until)}
            onSelect={() => onSnooze(snoozeUntil(choice, new Date()))}
          >
            {t(`snooze.${choice}`)}
          </Menu.Item>
        );
      })}
      <Menu.Item icon={CalendarDays} onSelect={onPick}>
        {t('snooze.date')}
      </Menu.Item>
      <Menu.Item
        icon={Coffee}
        description={t('snooze.nothing.help')}
        onSelect={() => onSnooze(null)}
      >
        {t('snooze.nothing')}
      </Menu.Item>
    </Menu.Group>
  );
}

function Hiding({ onHide, count, repo }: Pick<SnoozeMenuProps, 'onHide' | 'count' | 'repo'>) {
  const { t } = useI18n();
  return (
    <>
      <Menu.Item icon={EyeOff} onSelect={onHide}>
        {t('act.hide', { count })}
      </Menu.Item>
      {repo && (
        <Menu.Item icon={FolderX} description={repo.name} onSelect={repo.onHide}>
          {t('act.hide_repo')}
        </Menu.Item>
      )}
    </>
  );
}

function DayForm({
  onClose,
  onSnooze,
}: {
  onClose: () => void;
  onSnooze: (until: number) => void;
}) {
  const { t } = useI18n();
  const [day, setDay] = useState('');
  const [wrong, setWrong] = useState(false);
  const now = useToday();

  function submit(event: FormEvent) {
    event.preventDefault();
    const until = snoozeUntilDay(day, new Date());
    if (until === null) setWrong(true);
    else onSnooze(until);
  }

  return (
    <form noValidate onSubmit={submit}>
      <Modal.Header title={t('snooze.date')} onClose={onClose} />
      <Modal.Body>
        <Input
          type="date"
          label={t('snooze.day')}
          description={t('snooze.day.help')}
          required
          autoFocus
          {...snoozeDays(now)}
          value={day}
          onChange={({ target }) => {
            setDay(target.value);
            setWrong(false);
          }}
          {...(wrong && { error: t('snooze.day.wrong') })}
        />
      </Modal.Body>
      <Modal.Footer>
        <Button type="submit">{t('act.snooze')}</Button>
      </Modal.Footer>
    </form>
  );
}
