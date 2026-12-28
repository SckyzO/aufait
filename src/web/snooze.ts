const MORNING = 8; // o'clock, in the time zone of the browser
const DAYS_AHEAD = 365; // the server refuses more than a year

const morning = (from: Date, days: number): Date =>
  new Date(from.getFullYear(), from.getMonth(), from.getDate() + days, MORNING);

export function snoozeUntil(choice: 'tomorrow' | 'monday', now: Date): number {
  const days = choice === 'tomorrow' ? 1 : (8 - now.getDay()) % 7 || 7;
  return morning(now, days).getTime();
}

/** As a date field writes it: its own day, not the one of UTC. */
function dayOf(date: Date): string {
  const pad = (n: number, length: number) => String(n).padStart(length, '0');
  return [pad(date.getFullYear(), 4), pad(date.getMonth() + 1, 2), pad(date.getDate(), 2)].join(
    '-'
  );
}

/** The first and the last day that a date field may offer. */
export const snoozeDays = (now: Date): { min: string; max: string } => ({
  min: dayOf(morning(now, 1)),
  max: dayOf(morning(now, DAYS_AHEAD)),
});

/** Null for a day that cannot be chosen: a field still lets one be typed. */
export function snoozeUntilDay(day: string, now: Date): number | null {
  const { min, max } = snoozeDays(now);
  // Written this way, days sort as text.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < min || day > max) return null;
  const [year = 0, month = 0, date = 0] = day.split('-').map(Number);
  return new Date(year, month - 1, date, MORNING).getTime();
}
