import {
  Drawer,
  EmptyState,
  SectionCard,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@sckyzo/cosmos-react';
import { Inbox as InboxIcon } from 'lucide-react';
import { useState } from 'react';
import type { Inbox } from '../../shared/api.ts';
import { type I18n, useI18n } from '../i18n/index.ts';
import { type Age, ageOf, AGES } from '../marks.ts';
import { ItemList } from './item-list.tsx';

const ROWS = ['todo', 'new', 'waiting'] as const; // what is snoozed waits for a date, not for someone
type Row = (typeof ROWS)[number];
type Cell = { row: Row; age: Age };

const nameOf = (row: Row, { t }: I18n) =>
  row === 'waiting' ? t('inbox.waiting') : t(`subset.${row}`);

// The more there is, the stronger the color. The number says the same.
const shade = (n: number): string =>
  n === 0
    ? 'text-[var(--color-text-secondary)] bg-[color-mix(in_oklab,var(--color-text-secondary)_10%,var(--color-bg-panel))]'
    : n < 3
      ? 'bg-[color-mix(in_oklab,var(--color-brand-500)_25%,var(--color-bg-panel))]'
      : n < 5
        ? 'bg-[color-mix(in_oklab,var(--color-brand-500)_45%,var(--color-bg-panel))]'
        : 'bg-brand-500 text-white';

export function WaitingGrid({ inbox, now }: { inbox: Inbox; now: number }) {
  const i18n = useI18n();
  const { t, number } = i18n;
  const [open, setOpen] = useState<Cell | null>(null);
  // The panel slides out with what it showed.
  const [last, setLast] = useState(open);
  if (open !== null && open !== last) setLast(open);

  const itemsOf = ({ row, age }: Cell) =>
    inbox[row].filter(({ since }) => ageOf(since, now) === age);
  const cellName = ({ row, age }: Cell) =>
    t('grid.cell', { list: nameOf(row, i18n), age: t(`grid.${age}`) });
  const shown = last ? itemsOf(last) : [];

  return (
    <SectionCard as="h2" title={t('grid.title')} desc={t('grid.desc')}>
      <Table density="compact">
        <TableCaption className="sr-only">{t('grid.title')}</TableCaption>
        <TableHead>
          <TableRow>
            <TableHeaderCell className="px-1!">{t('grid.list')}</TableHeaderCell>
            {AGES.map((age) => (
              <TableHeaderCell
                key={age}
                className="px-1! text-center!"
                aria-label={t(`grid.${age}`)}
              >
                {t(`grid.short.${age}`)}
              </TableHeaderCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {ROWS.map((row) => (
            <TableRow key={row}>
              <TableCell className="px-1!">{nameOf(row, i18n)}</TableCell>
              {AGES.map((age) => {
                const cell = { row, age };
                const n = itemsOf(cell).length;
                return (
                  <TableCell key={age} className="px-1!">
                    <button
                      type="button"
                      data-cell={`${row}:${age}`}
                      data-count={n}
                      aria-label={`${cellName(cell)}\u00a0: ${number(n)}`}
                      onClick={() => setOpen(cell)}
                      className={`focus-visible:focus-indicator h-10 w-full cursor-pointer rounded-md text-sm font-semibold tabular-nums ${shade(n)}`}
                    >
                      {number(n)}
                    </button>
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Drawer
        open={open !== null}
        onClose={() => setOpen(null)}
        width="w-[40rem]"
        initialFocus="title"
      >
        <Drawer.Header
          title={last ? cellName(last) : ''}
          icon={InboxIcon}
          description={t('subset.count', { count: shown.length })}
          onClose={() => setOpen(null)}
        />
        <Drawer.Body className="px-0">
          {last && shown.length > 0 ? (
            <ItemList items={shown} now={now} list={last.row} />
          ) : (
            <EmptyState compact title={t('subset.empty')} />
          )}
        </Drawer.Body>
      </Drawer>
    </SectionCard>
  );
}
