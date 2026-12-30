import { KpiCard, KpiGrid } from '@sckyzo/cosmos-react';
import { Bot, CircleDot, Hourglass, Inbox, Sparkles, TriangleAlert } from 'lucide-react';
import type { Overview } from '../../shared/api.ts';
import { useI18n } from '../i18n/index.ts';
import { Count, type OpenSubset } from './count.tsx';

type BoxesProps = { overview: Overview; onOpen: OpenSubset; complete: boolean };

export function Boxes({ overview, onOpen, complete }: BoxesProps) {
  const { t, ago, date } = useI18n();
  const { boxes, now, visitRef } = overview;
  const { todo, nudge, ci_failed: red, bots } = boxes;

  const box = (subset: keyof typeof boxes, text?: string) => ({
    label: t(`subset.${subset}`),
    value: (
      <Count subset={subset} n={boxes[subset].count}>
        {text}
      </Count>
    ),
    onClick: () => onOpen(subset),
  });

  const empty = (key: 'box.todo.none' | 'box.nudge.none' | 'box.ci_failed.none') =>
    t(complete ? key : 'box.todo.unknown');
  return (
    <KpiGrid minCardWidth="9rem">
      <KpiCard
        {...box('todo')}
        icon={Inbox}
        intent="brand"
        variant={todo.count > 0 ? 'solid' : 'outline'}
        sub={
          todo.oldest === null
            ? empty('box.todo.none')
            : t('box.todo.oldest', { ago: ago(todo.oldest, now) })
        }
      />
      {/* On the first visit there is nothing to compare with: a zero would say that nothing happened. */}
      <KpiCard
        {...box('new', visitRef === null ? '–' : undefined)}
        icon={Sparkles}
        sub={visitRef === null ? t('box.new.first') : t('box.new', { date: date(visitRef) })}
      />
      <KpiCard
        {...box('nudge')}
        icon={Hourglass}
        iconIntent="warning"
        sub={nudge.waiting > 0 ? t('box.nudge', { count: nudge.waiting }) : empty('box.nudge.none')}
      />
      <KpiCard
        {...box('ci_failed')}
        icon={TriangleAlert}
        iconIntent="danger"
        sub={
          red.first === null
            ? empty('box.ci_failed.none')
            : t('box.ci_failed', { count: red.count, name: red.first })
        }
      />
      <KpiCard {...box('bots')} icon={Bot} sub={t('box.bots', { count: bots.failed })} />
      <KpiCard {...box('tickets')} icon={CircleDot} sub={t('box.tickets')} />
    </KpiGrid>
  );
}
