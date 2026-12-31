import { KpiCard, type KpiCardProps, KpiGrid, type KpiGridProps } from '@sckyzo/cosmos-react';
import type { ReactNode } from 'react';
import type { Settings } from '../../shared/settings.ts';
import { useI18n } from '../i18n/index.ts';
import { Legend, type Part } from './box-parts.tsx';

// What a part of a box holds follows its own width, in the size of its text: not those of the window.
// "Narrow" below is under 12em, 192 px at the normal size.

// What the drawing takes. A bar needs far less than columns do, and a ring grows with its box.
const ZONE = {
  charts: 'h-10',
  bars: 'h-3',
  rings: 'size-14 shrink-0 @min-[13em]:size-18 @min-[22em]:size-22',
};
// Written out: Tailwind only makes the classes that it can read.
const LINES = { 1: 'min-h-[1lh]', 2: 'min-h-[2lh]', 3: 'min-h-[3lh]', 4: 'min-h-[4lh]' };
// The same for a legend that runs on: two parts hold on one line of a box that is not narrow.
const RUNNING = { 1: LINES[1], 2: 'min-h-[2lh] @min-[12em]:min-h-[1lh]', 3: LINES[2], 4: LINES[2] };

// A ring and its legend stand side by side while the box holds the ring, which keeps its size, and
// the longest part, which grows with the text. Under that, the legend goes under the ring.
const BESIDE = {
  short: {
    row: '@max-[calc(64px+4.75em)]:flex-col @max-[calc(64px+4.75em)]:items-start',
    legend: '@max-[calc(64px+4.75em)]:justify-start @min-[calc(64px+4.75em)]:flex-1',
  },
  long: {
    row: '@max-[calc(64px+7.25em)]:flex-col @max-[calc(64px+7.25em)]:items-start',
    legend: '@max-[calc(64px+7.25em)]:justify-start @min-[calc(64px+7.25em)]:flex-1',
  },
};
// The header, the figure, the sentence and the chart of a box, each on a track of the row.
const TRACKS =
  'grid! grid-cols-[minmax(0,1fr)] row-span-4 grid-rows-subgrid px-3.5! pt-2.5! pb-3! [&_.mt-2]:mt-1 [&_.mt-3]:mt-1.5 [&_.text-3xl]:leading-none';
// A wide box keeps its icon beside the title and the figure, without the height it took. A narrow
// one puts it beside the figure, which is always short: the title has the whole width.
// The header is as high as the longest title of the row: a title of one line stays at its top.
const ICON =
  '[&>span:first-child]:@container [&>span:first-child]:relative [&>span:first-child]:items-start [&_.size-10]:-mb-7 [&_.size-10]:self-start @max-[12em]:[&_.size-10]:absolute @max-[12em]:[&_.size-10]:top-full @max-[12em]:[&_.size-10]:right-0 @max-[12em]:[&_.size-10]:mt-1 @max-[12em]:[&_.size-10]:mb-0 @max-[12em]:[&_.size-10]:size-8';

/** A row of boxes. Its tracks are shared: each level is as high as the highest of the row. */
export function BoxRow({ children, ...grid }: Pick<KpiGridProps, 'children' | 'minCardWidth'>) {
  return (
    <KpiGrid
      {...grid}
      // The rows of boxes are spaced by their own margin: a gap would part the tracks of one box.
      className="[&>div]:-mb-4 [&>div]:gap-y-0 [&>div>div]:row-span-4 [&>div>div]:mb-4 [&>div>div]:grid-rows-subgrid"
    >
      {children}
    </KpiGrid>
  );
}

type BoxCardProps = Pick<
  KpiCardProps,
  'label' | 'value' | 'icon' | 'intent' | 'iconIntent' | 'onClick'
> & {
  look: Settings['overview']['boxes'];
  drawing: ReactNode;
  words: ReactNode; // the line under the drawing, of the charts only
  said: ReactNode; // to a screen reader, what the drawing shows beyond the legend
  parts: Part[];
  sentence: string | false;
  /** The most parts a box of the row has: one value for the whole row. */
  legendLines?: keyof typeof LINES;
  /** A legend of the row has a long name: beside a ring it takes more room. */
  longParts?: boolean;
};

/**
 * The one column of every box, in every look: title, figure, sentence, drawing, its words, legend.
 * The legend of a ring is beside it. In a `BoxRow`, each level is at one height across the row.
 */
export function BoxCard({
  look,
  drawing,
  words,
  said,
  parts,
  sentence,
  legendLines = 4,
  longParts,
  ...card
}: BoxCardProps) {
  const { number } = useI18n();
  const rings = look === 'rings';
  const beside = BESIDE[longParts ? 'long' : 'short'];
  return (
    <KpiCard
      {...card}
      className={`${TRACKS} ${ICON}`}
      sub={
        <span className="@container block">
          {/* The whole sentence stays for a screen reader, and under the pointer. */}
          <span
            data-box-sentence
            title={sentence || undefined}
            className="block h-[1lh] truncate text-gray-600 @max-[12em]:text-2xs dark:text-gray-400"
          >
            <bdi>{sentence}</bdi>
          </span>
        </span>
      }
      chart={
        <span className="@container block">
          <span className={rings ? `flex items-center gap-2 ${beside.row}` : 'block'}>
            {said && <span className="sr-only">{said}</span>}
            <span aria-hidden="true" data-box-drawing className={`block ${ZONE[look]}`}>
              {drawing}
            </span>
            {look === 'charts' && (
              // The room above is for the mark under the days not seen yet. In the narrowest box the
              // words stop growing with the text: they would be cut.
              <span
                aria-hidden="true"
                data-box-words
                className="mt-1 flex h-[1lh] justify-between gap-1 overflow-hidden text-2xs leading-tight whitespace-nowrap text-gray-600 @max-[8em]:text-[0.625rem] dark:text-gray-400"
              >
                {words}
              </span>
            )}
            <span
              data-box-legend
              className={`flex text-xs leading-tight @max-[12em]:text-2xs ${
                rings
                  ? `min-w-0 flex-col justify-center ${beside.legend} ${LINES[legendLines]}`
                  : `mt-0.5 flex-wrap content-start gap-x-3 @max-[12em]:-mr-2.5 @max-[12em]:gap-x-1.5 ${RUNNING[legendLines]}`
              }`}
            >
              <Legend parts={parts} number={number} />
            </span>
          </span>
        </span>
      }
    />
  );
}
