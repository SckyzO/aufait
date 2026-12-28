import type { Inbox, ItemRow } from '../shared/api.ts';
import type { Mark } from '../shared/model.ts';

export type MarksChange =
  { action: 'snooze'; until: number | null } | { action: 'seen' } | { action: 'wake' };
export type MarksWrite = { change: MarksChange; ids: readonly string[] };

const backAt = ({ snoozedUntil }: ItemRow) => snoozedUntil ?? Number.MAX_SAFE_INTEGER;

/** The lists as the server will give them back, to show a change before it answers. */
export function applyWrite(inbox: Inbox, { change, ids }: MarksWrite, now: number): Inbox {
  const chosen = new Set(ids);
  const without = (rows: ItemRow[]) => rows.filter(({ id }) => !chosen.has(id));
  switch (change.action) {
    case 'snooze': {
      const moved = Object.values(inbox)
        .flat()
        .filter(({ id }) => chosen.has(id))
        .map((row) => ({ ...row, snoozedUntil: change.until, nudge: false, returnedAt: null }));
      return {
        todo: without(inbox.todo),
        waiting: without(inbox.waiting),
        new: without(inbox.new),
        snoozed: [...without(inbox.snoozed), ...moved].sort((a, b) => backAt(a) - backAt(b)),
      };
    }
    case 'seen': {
      const seen = inbox.waiting
        .filter(({ id }) => chosen.has(id))
        .map((row) => ({ ...row, since: now, nudge: false }));
      return { ...inbox, new: without(inbox.new), waiting: [...without(inbox.waiting), ...seen] };
    }
    case 'wake':
      return { ...inbox, snoozed: without(inbox.snoozed) };
  }
}

/**
 * What can still be undone after undoing the change `id`. Its items also leave the later changes:
 * undoing those next would bring back a state that is no longer the past.
 */
export function withoutItems<T extends { id: number; previous: Mark[] }>(
  undos: readonly T[],
  id: number
): T[] {
  const undone = new Set(undos.find((undo) => undo.id === id)?.previous.map((m) => m.itemId));
  return undos
    .filter((undo) => undo.id !== id)
    .map((undo) =>
      undo.id < id
        ? undo
        : { ...undo, previous: undo.previous.filter(({ itemId }) => !undone.has(itemId)) }
    )
    .filter(({ previous }) => previous.length > 0);
}

const DAY = 86_400_000;
export const AGES = ['lt_1d', 'd1_7', 'w1_2', 'gt_2w'] as const;
export type Age = (typeof AGES)[number];

export function ageOf(since: number, now: number): Age {
  const days = (now - since) / DAY;
  return days < 1 ? 'lt_1d' : days < 7 ? 'd1_7' : days < 14 ? 'w1_2' : 'gt_2w';
}
