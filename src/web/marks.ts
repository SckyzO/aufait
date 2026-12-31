import type { Inbox, ItemRow } from '../shared/api.ts';
import type { Mark } from '../shared/model.ts';

export type MarksChange =
  | { action: 'snooze'; until: number | null }
  | { action: 'seen' }
  | { action: 'wake' }
  | { action: 'hide' }
  | { action: 'show' };
/** `items` as they were on screen when I clicked, `shownAt` the clock of the view that showed them. */
export type MarksWrite = {
  change: MarksChange;
  items: readonly Pick<ItemRow, 'id' | 'eventAt'>[];
  shownAt: number;
};

const backAt = ({ snoozedUntil }: ItemRow) => snoozedUntil ?? Number.MAX_SAFE_INTEGER;

/** The lists as the server will give them back, to show a change before it answers. */
export function applyWrite(inbox: Inbox, { change, items, shownAt }: MarksWrite): Inbox {
  const chosen = new Map(items.map(({ id, eventAt }) => [id, eventAt]));
  // A row that has moved on since the click is one the server leaves where it is. My own choice to
  // wake, hide or show one holds whatever has happened.
  const heedsActivity = change.action === 'snooze' || change.action === 'seen';
  const isChosen = ({ id, eventAt }: ItemRow) =>
    chosen.has(id) && (!heedsActivity || eventAt <= chosen.get(id)!);
  const without = (rows: ItemRow[]) => rows.filter((row) => !isChosen(row));
  switch (change.action) {
    case 'snooze': {
      const moved = Object.values(inbox)
        .flat()
        .filter(isChosen)
        .map((row) => ({ ...row, snoozedUntil: change.until, nudge: false, returnedAt: null }));
      return {
        todo: without(inbox.todo),
        waiting: without(inbox.waiting),
        new: without(inbox.new),
        snoozed: [...without(inbox.snoozed), ...moved].sort((a, b) => backAt(a) - backAt(b)),
        hidden: inbox.hidden,
      };
    }
    case 'seen': {
      const seen = inbox.waiting
        .filter(isChosen)
        .map((row) => ({ ...row, since: shownAt, nudge: false }));
      return { ...inbox, new: without(inbox.new), waiting: [...without(inbox.waiting), ...seen] };
    }
    case 'wake':
      return { ...inbox, snoozed: without(inbox.snoozed) };
    case 'hide': {
      const moved = Object.values(inbox).flat().filter(isChosen);
      return {
        todo: without(inbox.todo),
        waiting: without(inbox.waiting),
        new: without(inbox.new),
        snoozed: without(inbox.snoozed),
        hidden: [...without(inbox.hidden), ...moved].sort((a, b) => a.since - b.since),
      };
    }
    case 'show':
      return { ...inbox, hidden: without(inbox.hidden) };
  }
}

/**
 * What can still be undone after undoing the change `id`. Its items also leave the later changes:
 * undoing those next would bring back a state that is no longer the past.
 */
export function withoutItems<T extends { id: number; previous?: Mark[] }>(
  undos: readonly T[],
  id: number,
  confirmed: Mark[]
): T[] {
  const undone = new Set(confirmed.map((m) => m.itemId));
  return undos
    .map((undo) =>
      undo.id < id || !undo.previous
        ? undo
        : { ...undo, previous: undo.previous.filter(({ itemId }) => !undone.has(itemId)) }
    )
    .filter(({ previous }) => previous === undefined || previous.length > 0);
}

const DAY = 86_400_000;
export const AGES = ['lt_1d', 'd1_7', 'w1_2', 'gt_2w'] as const;
export type Age = (typeof AGES)[number];

export function ageOf(since: number, now: number): Age {
  const days = (now - since) / DAY;
  return days < 1 ? 'lt_1d' : days < 7 ? 'd1_7' : days < 14 ? 'w1_2' : 'gt_2w';
}
