import { useLayoutEffect, useRef, useState } from 'react';
import { Bar, Mark, type Part } from './box-parts.tsx';

const HEIGHT = 40; // of every drawing, as `h-10`
const NUMBER = 14; // the room of the number over a column

export type Column = {
  title: string;
  parts: { n: number; color: string }[];
  marked?: boolean; // a thicker line under it, for what colour alone would say
};

// Outside the box of the column, so that all of them keep one baseline.
const MARKED =
  'after:absolute after:inset-x-0 after:-bottom-1 after:h-0.5 after:bg-gray-900 dark:after:bg-white after:forced-color-adjust-none forced-colors:after:bg-[CanvasText]';

/** A column each, on one scale. A column without anything keeps its place. */
export function Columns({ columns, numbers }: { columns: Column[]; numbers?: boolean }) {
  const totals = columns.map(({ parts }) => parts.reduce((sum, { n }) => sum + n, 0));
  const most = Math.max(1, ...totals);
  const room = HEIGHT - (numbers ? NUMBER : 0);
  // Many columns leave no room for space between them.
  const gap = columns.length > 40 ? 'gap-0' : columns.length > 8 ? 'gap-0.5' : 'gap-1';
  return (
    <span className={`flex h-10 ${gap}`}>
      {columns.map(({ title, parts, marked }, i) => (
        <span
          key={i}
          title={title}
          className={`relative flex min-w-0 flex-1 flex-col justify-end border-b border-gray-200 dark:border-gray-700 ${marked ? MARKED : ''}`}
        >
          {numbers && totals[i]! > 0 && (
            <span className="text-center text-2xs leading-none font-semibold text-gray-900 tabular-nums dark:text-white">
              {totals[i]}
            </span>
          )}
          <span
            className="mt-px flex flex-col-reverse gap-px overflow-hidden rounded-t-xs forced-color-adjust-none"
            style={{ height: (totals[i]! / most) * (room - 3) }}
          >
            {parts
              .filter(({ n }) => n > 0)
              .map(({ n, color }, part) => (
                <span
                  key={part}
                  className={`min-h-0.5 ${color}`}
                  style={{ flexGrow: n, flexBasis: 0 }}
                />
              ))}
          </span>
        </span>
      ))}
    </span>
  );
}

// Sides of a mark in px, the largest first. Under 5, a square and a circle are the same dot.
const SIZES = [8, 6, 5];
const BETWEEN = 2;

/** The largest mark of which `count` hold in a drawing as wide as `width`, or null if none does. */
export function markSize(count: number, width: number): number | null {
  const along = (length: number, size: number) => Math.floor((length + BETWEEN) / (size + BETWEEN));
  return SIZES.find((size) => count <= along(width, size) * along(HEIGHT, size)) ?? null;
}

// The marks of cosmos have fixed sizes, and corners and edges made for those: a square of 5 px with
// them would be a dot.
const RESIZED = 'size-full! *:size-full!';
const SMALL = { square: '*:rounded-[1px]', circle: '*:border', diamond: '' };

export type Marked = { id: string; title: string; part: Part };

/** A mark each, or the bar of `parts` when there are more than the drawing holds. */
export function Marks({ marks, parts }: { marks: Marked[]; parts: Part[] }) {
  const box = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);
  const size = markSize(marks.length, width);
  return (
    <span ref={box} className="flex h-10 flex-wrap content-end items-end gap-0.5 overflow-hidden">
      {size !== null &&
        marks.map(({ id, title, part }) => (
          <span key={id} title={title} className="grid" style={{ width: size, height: size }}>
            <Mark part={part} className={`${RESIZED} ${SMALL[part.shape]}`} />
          </span>
        ))}
      {size === null && width > 0 && (
        <span className="block w-full">
          <Bar parts={parts} />
        </span>
      )}
    </span>
  );
}

/** A line over its area, from zero, stretched to the box. */
export function Curve({ values, title }: { values: number[]; title: string }) {
  const most = Math.max(1, ...values);
  const line = values
    .map((value, i) => {
      const x = (i / Math.max(1, values.length - 1)) * 100;
      return `${x.toFixed(1)} ${(HEIGHT - (value / most) * (HEIGHT - 3)).toFixed(1)}`;
    })
    .join('L');
  return (
    <span title={title} className="block h-10 border-b border-gray-200 dark:border-gray-700">
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="block size-full">
        <path d={`M${line}L100 40L0 40Z`} className="fill-brand-500/15" />
        <path
          d={`M${line}`}
          fill="none"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
          className="stroke-brand-500 forced-colors:stroke-[CanvasText]"
        />
      </svg>
    </span>
  );
}
