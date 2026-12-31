import { KpiGrid } from '@sckyzo/cosmos-react';
import { Bot, CircleDot, Hourglass, Inbox, Sparkles, TriangleAlert } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import type { Overview } from '../../shared/api.ts';
import type { Settings } from '../../shared/settings.ts';
import { useI18n } from '../i18n/index.ts';
import { BoxCard } from './box-card.tsx';
import { Columns, Curve, Marks } from './box-drawings.tsx';
import { Bar, type Part, partsOf, Ring, spoken } from './box-parts.tsx';
import { Count, type OpenSubset } from './count.tsx';

const DAY = 86_400_000;
const AGES = ['0', '1', '2', '3'] as const;

type BoxesProps = {
  overview: Overview;
  onOpen: OpenSubset;
  complete: boolean;
  look: Settings['overview']['boxes'];
  hidden: Settings['overview']['hidden'];
};

type Box = Pick<ComponentProps<typeof BoxCard>, 'icon' | 'intent' | 'iconIntent' | 'sentence'> & {
  parts: Part[];
  drawing: ReactNode; // in the `charts` look, with the line under it
  words: ReactNode;
  said?: string; // what that drawing shows beyond the legend
  figure?: string; // in place of the number
};

/** The colour of the text that stands out, kept where the colours are forced. */
const STRONG = 'bg-gray-900 dark:bg-white forced-colors:bg-[CanvasText]';

export function Boxes({ overview, onOpen, complete, look, hidden }: BoxesProps) {
  const { t, ago, date, day, number } = useI18n();
  const { boxes, charts, now, visitRef } = overview;
  const { todo, nudge, ci_failed: red, bots } = boxes;

  // Left out of the grid, which then shares its width among those that stay.
  const box = (subset: keyof typeof boxes, { parts, drawing, words, said, figure, ...card }: Box) =>
    !hidden.includes(subset) && (
      <BoxCard
        {...card}
        label={t(`subset.${subset}`)}
        value={
          <Count subset={subset} n={boxes[subset].count}>
            {figure}
          </Count>
        }
        onClick={() => onOpen(subset)}
        look={look}
        parts={parts}
        words={look === 'charts' && words}
        said={look === 'charts' && said}
        drawing={
          look === 'charts' ? (
            drawing
          ) : look === 'rings' ? (
            <Ring parts={parts} />
          ) : (
            <Bar parts={parts} />
          )
        }
      />
    );

  const empty = (key: 'box.todo.none' | 'box.nudge.none' | 'box.ci_failed.none') =>
    t(complete ? key : 'box.todo.unknown');

  /** Columns by age or by wait, their names under them and said in words. */
  const byTime = <K extends 'age' | 'wait'>(of: K, splits: Parameters<typeof partsOf>[0][]) => {
    const columns = AGES.map((i) => {
      const parts = partsOf(splits[Number(i)]!, t);
      const total = parts.reduce((sum, { n }) => sum + n, 0);
      const name = t(`box.${of}.${i}`);
      return { title: `${name}: ${spoken(parts, number) || number(0)}`, name, total, parts };
    });
    return {
      drawing: <Columns columns={columns} numbers />,
      words: AGES.map((i) => (
        <span key={i} className="flex-1 text-center">
          {t(`box.${of}.${i}.short`)}
        </span>
      )),
      said: columns.map(({ name, total }) => `${name} ${number(total)}`).join(', '),
    };
  };

  /** What the two ends of a period are. */
  const ends = (from: string) => (
    <>
      <span>{from}</span>
      <span>{t('box.today')}</span>
    </>
  );

  const { days, unseen } = charts.new;
  const news = days.map((count, i) => {
    const ago = days.length - 1 - i;
    const isUnseen = ago < unseen;
    const said = isUnseen ? 'box.day.unseen' : 'box.day';
    return {
      title: t(said, { day: day(now - ago * DAY), count }),
      marked: isUnseen,
      // Apart from the parts of the legend, or the days would read as replies.
      parts: [{ n: count, color: isUnseen ? STRONG : 'bg-gray-500' }],
    };
  });
  const sumOf = (counts: number[]) => counts.reduce((sum, n) => sum + n, 0);

  const marks = charts.ci_failed.repos.map(({ id, name, kind }) => {
    const part = partsOf({ [kind]: 1 }, t)[0]!;
    return { id, title: `${name}: ${part.label}`, part };
  });
  const robots = charts.bots.repos.map(({ name, parts }) => {
    const held = partsOf(parts, t);
    return { title: `${name}: ${spoken(held, number)}`, parts: held };
  });

  const { open } = charts.tickets;
  const weeks = (open.length - 1) / 7;
  const history = t('box.history', { count: weeks, from: open[0] ?? 0, to: open.at(-1) ?? 0 });

  const failing = partsOf(charts.ci_failed.parts, t);
  const updates = partsOf(charts.bots.parts, t);
  return (
    <KpiGrid minCardWidth="9rem">
      {box('todo', {
        icon: Inbox,
        intent: 'brand',
        parts: partsOf(charts.todo.parts, t),
        ...byTime('age', charts.todo.ages),
        sentence:
          todo.oldest === null
            ? empty('box.todo.none')
            : t('box.todo.oldest', { ago: ago(todo.oldest, now) }),
      })}
      {/* On the first visit there is nothing to compare with: a zero would say that nothing happened. */}
      {box('new', {
        icon: Sparkles,
        figure: visitRef === null ? '–' : undefined,
        parts: partsOf(charts.new.parts, t),
        drawing: <Columns columns={news} />,
        words: ends(t('box.days')),
        said: t('box.activity', {
          count: sumOf(days),
          unseen: sumOf(days.slice(days.length - unseen)),
        }),
        sentence: visitRef === null ? t('box.new.first') : t('box.new', { date: date(visitRef) }),
      })}
      {box('nudge', {
        icon: Hourglass,
        iconIntent: 'warning',
        parts: partsOf(charts.nudge.parts, t),
        ...byTime('wait', charts.nudge.ages),
        sentence:
          nudge.waiting > 0 ? t('box.nudge', { count: nudge.waiting }) : empty('box.nudge.none'),
      })}
      {box('ci_failed', {
        icon: TriangleAlert,
        intent: red.count > 0 ? 'danger' : 'neutral',
        iconIntent: 'danger',
        parts: failing,
        drawing: <Marks marks={marks} parts={failing} />,
        words: <span>{t('box.per_repo')}</span>,
        sentence:
          red.first === null
            ? empty('box.ci_failed.none')
            : t('box.ci_failed', { count: red.count, name: red.first }),
      })}
      {box('bots', {
        icon: Bot,
        parts: updates,
        drawing: <Columns columns={robots} />,
        words: <span>{t('box.per_repo')}</span>,
        said: t('repos', { count: robots.length }),
        // The legend already says how many are failing.
        sentence: updates.length === 0 && t('box.bots', { count: bots.failed }),
      })}
      {box('tickets', {
        icon: CircleDot,
        parts: partsOf(charts.tickets.parts, t),
        drawing: <Curve values={open} title={history} />,
        words: ends(t('box.weeks', { count: weeks })),
        said: history,
        sentence: t('box.tickets'),
      })}
    </KpiGrid>
  );
}
