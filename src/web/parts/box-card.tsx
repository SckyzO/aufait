import { KpiCard, type KpiCardProps } from '@sckyzo/cosmos-react';
import type { ReactNode } from 'react';
import type { Settings } from '../../shared/settings.ts';
import { useI18n } from '../i18n/index.ts';
import { Legend, type Part } from './box-parts.tsx';

// What the drawing takes. A bar needs far less than columns do.
const ZONE = { charts: 'h-10', bars: 'h-3', rings: 'h-14' };

type BoxCardProps = Pick<
  KpiCardProps,
  'label' | 'value' | 'icon' | 'intent' | 'iconIntent' | 'onClick'
> & {
  look: Settings['overview']['boxes'];
  drawing: ReactNode;
  words: ReactNode; // the line under the drawing, of the charts only
  said: ReactNode; // to a screen reader, what the drawing shows beyond the legend
  parts: Part[];
  sentence: ReactNode;
};

/**
 * The one column of every box, in every look: title, figure, drawing, its words, legend, sentence.
 * What has a varying number of lines comes after the drawings, or keeps the room of the longest, so
 * that each level is at one height across a row.
 */
export function BoxCard({ look, drawing, words, said, parts, sentence, ...card }: BoxCardProps) {
  const { number } = useI18n();
  return (
    <KpiCard
      {...card}
      // The title keeps two lines: KpiCard centers it on the icon, which would move a title of one.
      // Three at the largest text on a phone, where a title of three words takes as many.
      className="p-4! [&_.uppercase]:min-h-[2lh] max-sm:in-data-[text-size=xl]:[&_.uppercase]:min-h-[3lh]"
      chart={
        <span className="block">
          {said && <span className="sr-only">{said}</span>}
          <span aria-hidden="true" data-box-drawing className={`block ${ZONE[look]}`}>
            {drawing}
          </span>
          {look === 'charts' && (
            <span
              aria-hidden="true"
              data-box-words
              className="mt-1 flex h-[1lh] justify-between gap-1 overflow-hidden text-2xs whitespace-nowrap text-gray-600 dark:text-gray-400"
            >
              {words}
            </span>
          )}
          {/* Four lines: what needs me has four parts, the most. */}
          <span data-box-legend className="mt-2 flex min-h-[4lh] flex-col text-xs">
            <Legend parts={parts} number={number} />
          </span>
          <span
            data-box-sentence
            className="mt-2 line-clamp-2 min-h-[2lh] text-xs wrap-break-word text-gray-600 dark:text-gray-400"
          >
            <bdi>{sentence}</bdi>
          </span>
        </span>
      }
    />
  );
}
