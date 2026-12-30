import { RULE_DEFAULTS } from '../rules/reasons.ts';
import { endSnoozes } from '../rules/snooze.ts';
import type { Mark, Snapshot } from '../shared/model.ts';
import type { Stores } from './db/stores.ts';

/** A wake-up is final, even if the reason goes away: to call in the transaction that uses the marks. */
export function currentMarks(stores: Stores, snapshot: Snapshot, now: number): Mark[] {
  const saved = stores.marks.all();
  const marks = endSnoozes(saved, snapshot, { ...RULE_DEFAULTS, now });
  const ended = marks.filter((mark, i) => mark !== saved[i]);
  if (ended.length > 0) stores.marks.restore(ended);
  return marks;
}
