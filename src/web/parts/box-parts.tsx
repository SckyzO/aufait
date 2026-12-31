import { StateMark } from '@sckyzo/cosmos-react';
import type { CiKind, NewKind, NudgeKind, Split, TicketKind, TodoKind } from '../../shared/api.ts';
import type { I18n } from '../i18n/index.ts';

type Kind = TodoKind | NewKind | NudgeKind | CiKind | TicketKind;
type Tone = 'info' | 'teal' | 'success' | 'warning' | 'danger' | 'neutral';
type Look = { tone: Tone; shape: 'square' | 'circle' | 'diamond'; fill?: 'hatched' | 'hollow' };

// A shape and a fill for each part of a box: colour alone says nothing. The CI ones are those of the
// map of the repositories.
const LOOKS: Record<Kind, Look> = {
  reply: { tone: 'info', shape: 'square' },
  review: { tone: 'teal', shape: 'square', fill: 'hatched' },
  fix: { tone: 'danger', shape: 'diamond' },
  merge: { tone: 'success', shape: 'circle' },
  replies: { tone: 'info', shape: 'square' },
  opened: { tone: 'success', shape: 'circle' },
  closed: { tone: 'neutral', shape: 'circle', fill: 'hollow' },
  nudge: { tone: 'warning', shape: 'diamond' },
  recent: { tone: 'neutral', shape: 'circle' },
  failed: { tone: 'danger', shape: 'square' },
  green: { tone: 'success', shape: 'circle' },
  other: { tone: 'neutral', shape: 'circle', fill: 'hollow' },
  issue: { tone: 'info', shape: 'circle' },
  pr: { tone: 'teal', shape: 'square' },
};

// The colours that cosmos gives these intents to its own marks.
const FILL: Record<Tone, string> = {
  info: 'bg-blue-500',
  teal: 'bg-category-teal',
  success: 'bg-green-600 dark:bg-green-500',
  warning: 'bg-amber-600 dark:bg-amber-500',
  danger: 'bg-red-500',
  neutral: 'bg-gray-500 dark:bg-gray-400',
};
const STROKE: Record<Tone, string> = {
  info: 'stroke-blue-500',
  teal: 'stroke-category-teal',
  success: 'stroke-green-600 dark:stroke-green-500',
  warning: 'stroke-amber-600 dark:stroke-amber-500',
  danger: 'stroke-red-500',
  neutral: 'stroke-gray-500 dark:stroke-gray-400',
};

export type Part = Look & { kind: Kind; n: number; label: string; color: string };

/** The parts that hold something, in their order. */
export const partsOf = (split: Partial<Split<Kind>>, t: I18n['t']): Part[] =>
  (Object.entries(split) as [Kind, number][])
    .filter(([, n]) => n > 0)
    .map(([kind, n]) => ({
      kind,
      n,
      label: t(`box.part.${kind}`),
      color: FILL[LOOKS[kind].tone],
      ...LOOKS[kind],
    }));

export const spoken = (parts: Part[], number: I18n['number']): string =>
  parts.map(({ label, n }) => `${label} ${number(n)}`).join(', ');

export const Mark = ({ part, className }: { part: Part; className?: string }) => (
  <StateMark
    size="sm"
    state={{ intent: part.tone, shape: part.shape, fill: part.fill }}
    className={className}
  />
);

/** A part never breaks: its box puts each on a line, or one after the other. */
export function Legend({ parts, number }: { parts: Part[]; number: I18n['number'] }) {
  return parts.map((part) => (
    <span
      key={part.kind}
      className="flex items-center gap-1.5 whitespace-nowrap @max-[12em]:gap-[3px]"
    >
      <Mark part={part} />
      <span className="min-w-0 truncate text-gray-600 dark:text-gray-400">{part.label}</span>
      <span className="font-semibold text-gray-900 tabular-nums dark:text-white">
        {number(part.n)}
      </span>
    </span>
  ));
}

export function Bar({ parts }: { parts: Part[] }) {
  return (
    <span className="flex h-3 gap-0.5 overflow-hidden rounded-full bg-gray-100 forced-color-adjust-none dark:bg-gray-800">
      {parts.map(({ kind, n, color }) => (
        <span key={kind} className={`min-w-0.75 ${color}`} style={{ flexGrow: n, flexBasis: 0 }} />
      ))}
    </span>
  );
}

const LEAST = 3; // of 100: one repository in a thousand still shows
const GAP = 1.5;

/** The share of each part of a ring, out of 100. What the small ones gain is taken from the largest. */
export function ringShares(values: number[]): number[] {
  const total = values.reduce((a, b) => a + b, 0);
  const shares = values.map((value) => Math.max(LEAST, (value / total) * 100));
  const largest = shares.indexOf(Math.max(...shares));
  if (largest >= 0) shares[largest]! -= shares.reduce((a, b) => a + b, 0) - 100;
  return shares;
}

export function Ring({ parts }: { parts: Part[] }) {
  const shares = ringShares(parts.map(({ n }) => n));
  return (
    <svg viewBox="0 0 56 56" className="block size-full -rotate-90 forced-color-adjust-none">
      {parts.length === 0 && (
        <circle
          cx="28"
          cy="28"
          r="23.5"
          fill="none"
          strokeWidth="9"
          className="stroke-gray-100 dark:stroke-gray-800"
        />
      )}
      {parts.map(({ kind, tone }, i) => (
        <circle
          key={kind}
          cx="28"
          cy="28"
          r="23.5"
          fill="none"
          strokeWidth="9"
          pathLength="100"
          strokeDasharray={`${shares[i]! - (parts.length > 1 ? GAP : 0)} 100`}
          strokeDashoffset={-shares.slice(0, i).reduce((a, b) => a + b, 0)}
          className={STROKE[tone]}
        />
      ))}
    </svg>
  );
}
