import { BarChart } from '@sckyzo/cosmos-charts';
import {
  SectionCard,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@sckyzo/cosmos-react';
import { type MouseEvent, useState } from 'react';
import type { Overview } from '../../shared/api.ts';
import { type I18n, useI18n } from '../i18n/index.ts';
import { CountButton, type OpenSubset } from './count.tsx';
import { syncedAt } from './figures.ts';
import { ViewSwitch, type ViewMode } from './view-switch.tsx';

// Not the accent: with a teal one, both series would look the same.
const OPENED = '#465fff';
const CLOSED = '#0d9488';

const WEEK = 7 * 86_400_000;
/** The first day of a week: weeks are counted back from now, not from a Monday. */
export const weekStart = (weeksAgo: number, now: number, { day }: I18n): string =>
  day(now - (weeksAgo + 1) * WEEK);

type FlowChartProps = {
  overview: Pick<Overview, 'flow' | 'now' | 'sources'>;
  onOpen: OpenSubset;
};

export function FlowChart({ overview, onOpen }: FlowChartProps) {
  const i18n = useI18n();
  const { t, number } = i18n;
  const [mode, setMode] = useState<ViewMode>('chart');
  const { flow, now, sources } = overview;

  const net = flow.reduce((total, { opened, closed }) => total + opened - closed, 0);
  // A late source has its weeks up to its date. One that was never read whole lacks some of them.
  const title =
    syncedAt(sources) === null
      ? t('overview.never_synced')
      : net === 0
        ? t('flow.flat')
        : t(net > 0 ? 'flow.up' : 'flow.down', { count: Math.abs(net) });

  // BarChart of cosmos 0.21.0 has no handler for its bars, so the one clicked is found in the markup
  // of Recharts. By color and not by rank: the legend can hide a series. The table does the same for
  // the keyboard.
  function openBar({ target }: MouseEvent) {
    const bar = (target as Element).closest('.recharts-bar-rectangle');
    const week = flow[[...(bar?.parentElement?.children ?? [])].indexOf(bar!)];
    if (!bar || !week) return;
    const closed = bar.querySelector(`path[fill="${CLOSED}"]`) !== null;
    onOpen(`${closed ? 'closed' : 'opened'}:${week.weeksAgo}`);
  }

  return (
    <SectionCard
      as="h2"
      title={title}
      desc={t('flow.desc')}
      action={<ViewSwitch title={t('flow.desc')} value={mode} onChange={setMode} />}
    >
      {mode === 'chart' ? (
        // As tall as the list beside it. Out of the flow, or the chart would hold the row at its height.
        <div className="relative h-full min-h-[270px]">
          <div
            onClick={openBar}
            className="absolute inset-0 [&_.recharts-bar-rectangle]:cursor-pointer"
          >
            <BarChart
              height="100%"
              colors={[OPENED, CLOSED]}
              categories={flow.map(({ weeksAgo }) => weekStart(weeksAgo, now, i18n))}
              series={[
                { name: t('flow.opened'), data: flow.map(({ opened }) => opened) },
                { name: t('flow.closed'), data: flow.map(({ closed }) => closed) },
              ]}
              formatValue={number}
              ariaLabel={t('flow.desc')}
            />
          </div>
        </div>
      ) : (
        <Table density="compact" stickyHeader containerClassName="max-h-[270px]">
          <TableCaption className="sr-only">{t('flow.desc')}</TableCaption>
          <TableHead>
            <TableRow>
              <TableHeaderCell>{t('flow.week')}</TableHeaderCell>
              <TableHeaderCell>{t('flow.opened')}</TableHeaderCell>
              <TableHeaderCell>{t('flow.closed')}</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {flow.map(({ weeksAgo, opened, closed }) => (
              <TableRow key={weeksAgo}>
                <TableCell>{weekStart(weeksAgo, now, i18n)}</TableCell>
                <TableCell>
                  <CountButton subset={`opened:${weeksAgo}`} n={opened} onOpen={onOpen} />
                </TableCell>
                <TableCell>
                  <CountButton subset={`closed:${weeksAgo}`} n={closed} onOpen={onOpen} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </SectionCard>
  );
}
