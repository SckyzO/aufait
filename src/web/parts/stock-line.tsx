import { LineAreaChart } from '@sckyzo/cosmos-charts';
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
import { useState } from 'react';
import type { StockPage, ViewContext } from '../../shared/api.ts';
import { useI18n } from '../i18n/index.ts';
import { CountButton, type OpenSubset } from './count.tsx';
import { syncedAt } from './figures.ts';
import { weekStart } from './flow-chart.tsx';
import { ViewSwitch, type ViewMode } from './view-switch.tsx';

type StockLineProps = {
  open: StockPage['open'];
  now: number;
  sources: ViewContext['sources'];
  onOpen: OpenSubset;
};

export function StockLine({ open, now, sources, onOpen }: StockLineProps) {
  const i18n = useI18n();
  const { t, number } = i18n;
  const [mode, setMode] = useState<ViewMode>('chart');
  const title = t(syncedAt(sources) === null ? 'overview.never_synced' : 'backlog.line.title');
  // The end of a week is the start of the next one.
  const dates = open.map(({ weeksAgo }) => weekStart(weeksAgo - 1, now, i18n));

  return (
    <SectionCard
      as="h2"
      title={title}
      desc={t('backlog.line.desc')}
      action={<ViewSwitch title={t('backlog.line.title')} value={mode} onChange={setMode} />}
    >
      {mode === 'chart' ? (
        // As tall as the chart beside it.
        <div className="relative h-full min-h-[270px]">
          <div className="absolute inset-0">
            <LineAreaChart
              height="100%"
              categories={dates}
              series={[{ name: t('backlog.box.open'), data: open.map(({ count }) => count) }]}
              formatValue={number}
              ariaLabel={t('backlog.line.desc')}
            />
          </div>
        </div>
      ) : (
        <Table density="compact" stickyHeader containerClassName="max-h-[270px]">
          <TableCaption className="sr-only">{t('backlog.line.desc')}</TableCaption>
          <TableHead>
            <TableRow>
              <TableHeaderCell>{t('backlog.line.date')}</TableHeaderCell>
              <TableHeaderCell>{t('backlog.box.open')}</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {open.map(({ weeksAgo, count }, i) => (
              <TableRow key={weeksAgo}>
                <TableCell>{dates[i]}</TableCell>
                <TableCell>
                  <CountButton subset={`open:${weeksAgo}`} n={count} onOpen={onOpen} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </SectionCard>
  );
}
