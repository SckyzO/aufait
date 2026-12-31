import {
  Link,
  SectionCard,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@sckyzo/cosmos-react';
import { useSearch } from 'wouter';
import { IDLE, type StockPage } from '../../shared/api.ts';
import { DEFAULT_SETTINGS } from '../../shared/settings.ts';
import { pageHref } from '../filter.ts';
import { useI18n } from '../i18n/index.ts';
import type { OpenSubset } from './count.tsx';

const EMPTY =
  'text-[var(--color-text-secondary)] bg-[color-mix(in_oklab,var(--color-text-secondary)_10%,var(--color-bg-panel))]';
// The shades of the grid of the inbox: the more there is, the stronger. The number says the same.
const SHADES = [
  { from: 0, legend: '0', className: EMPTY },
  {
    from: 1,
    legend: '1',
    className: 'bg-[color-mix(in_oklab,var(--color-brand-500)_25%,var(--color-bg-panel))]',
  },
  {
    from: 3,
    legend: '3',
    className: 'bg-[color-mix(in_oklab,var(--color-brand-500)_45%,var(--color-bg-panel))]',
  },
  { from: 5, legend: '5', className: 'bg-brand-500 text-white' },
] as const;
const shade = (n: number) => SHADES.findLast(({ from }) => n >= from)!.className;

type IdleGridProps = {
  grid: StockPage['grid'];
  /** The open tickets of every repository, those of the grid or not. */
  total: number;
  asleepDays: number;
  complete: boolean;
  onOpen: OpenSubset;
};

export function IdleGrid({ grid, total, asleepDays, complete, onOpen }: IdleGridProps) {
  const { t, number } = useI18n();
  const search = useSearch();
  const shown = grid.reduce(
    (sum, { counts }) => sum + IDLE.reduce((row, bucket) => row + counts[bucket], 0),
    0
  );
  const others = total - shown;
  const title =
    others > 0 ? t('backlog.grid.title.top', { count: grid.length }) : t('backlog.grid.title');

  return (
    <SectionCard
      as="h2"
      title={title}
      desc={t('backlog.grid.desc')}
      empty={grid.length === 0}
      labels={{ empty: t(complete ? 'stock.none' : 'overview.never_synced') }}
      footer={
        others > 0 && (
          <>
            <span className="text-sm text-[var(--color-text-secondary)]">
              {t('backlog.grid.others', { count: others })}
            </span>
            <Link href={pageHref('/repos', search)} className="text-sm">
              {t('backlog.grid.all')}
            </Link>
          </>
        )
      }
    >
      <ul aria-hidden="true" className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {SHADES.map(({ legend, className }) => (
          <li key={legend} className="flex items-center gap-1.5">
            <span className={`size-3 rounded-xs ${className}`} />
            {t(`backlog.grid.legend.${legend}`)}
          </li>
        ))}
      </ul>
      <Table density="compact">
        <TableCaption className="sr-only">{title}</TableCaption>
        <TableHead>
          <TableRow>
            <TableHeaderCell className="px-1!">{t('backlog.grid.repo')}</TableHeaderCell>
            {IDLE.map((bucket) => (
              <TableHeaderCell
                key={bucket}
                className="px-0.5! text-center! normal-case!"
                aria-label={t(`idle.${bucket}`)}
              >
                <span aria-hidden="true">{t(`backlog.age.${bucket}`)}</span>
                <span className="sr-only">{t(`idle.${bucket}`)}</span>
              </TableHeaderCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {grid.map(({ repoId, name, counts }) => (
            <TableRow key={repoId}>
              <TableHeaderCell
                scope="row"
                className="px-1! font-normal! tracking-normal! normal-case! wrap-anywhere"
              >
                {name}
              </TableHeaderCell>
              {IDLE.map((bucket) => {
                const n = counts[bucket];
                const subset = `cell:${bucket}:${repoId}` as const;
                const look = `flex h-10 w-full items-center justify-center rounded-md text-sm font-semibold tabular-nums ${shade(n)}`;
                return (
                  <TableCell key={bucket} className="w-[14%] px-0.5!">
                    {n > 0 ? (
                      <button
                        type="button"
                        aria-label={t('backlog.grid.cell', {
                          cell: t('subset.cell', { repo: name, age: t(`idle.${bucket}`) }),
                          count: number(n),
                        })}
                        onClick={() => onOpen(subset)}
                        className={`focus-visible:focus-indicator cursor-pointer ${look}`}
                      >
                        <span data-subset={subset} data-count={n}>
                          {number(n)}
                        </span>
                      </button>
                    ) : (
                      <span className={look}>{number(n)}</span>
                    )}
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {/* The ages of the columns do not move with the setting: when it does, say so. */}
      {asleepDays !== DEFAULT_SETTINGS.rules.asleepDays && (
        <p className="mt-3 text-xs text-[var(--color-text-secondary)]">
          {t('backlog.grid.fixed', { count: asleepDays })}
        </p>
      )}
    </SectionCard>
  );
}
