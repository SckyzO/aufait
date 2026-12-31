import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { createDemo } from '../../src/demo/dataset.ts';
import { buildView } from '../../src/rules/view.ts';
import type { Settings } from '../../src/shared/settings.ts';
import { createI18n, I18nContext } from '../../src/web/i18n/index.ts';
import { markSize } from '../../src/web/parts/box-drawings.tsx';
import { ringShares } from '../../src/web/parts/box-parts.tsx';
import { Boxes } from '../../src/web/parts/boxes.tsx';
import { NOW, OPT } from '../rules/build.ts';

test.each([
  // count, width, the side of a mark
  [0, 138, 8],
  [20, 138, 8],
  [60, 138, 6],
  [93, 138, 5],
  [121, 138, null], // more than 40 px of height hold: a bar
  [93, 0, null], // not measured yet
])('%i repositories in %i px have marks of %s px', (count, width, size) => {
  expect(markSize(count, width)).toBe(size);
});

describe('the parts around a ring', () => {
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

  test('add up to the whole ring', () => {
    expect(ringShares([1, 1, 2])).toEqual([25, 25, 50]);
    expect(ringShares([])).toEqual([]);
  });

  test('keep a small one in sight, taken from the largest', () => {
    const shares = ringShares([1, 999]);
    expect(shares[0]).toBe(3);
    expect(sum(shares)).toBeCloseTo(100);
  });
});

function boxes(look: Settings['overview']['boxes'], variant: 'normal' | 'empty' = 'normal') {
  const { snapshot, marks, visit } = createDemo(NOW, variant);
  const overview = buildView({
    snapshot,
    marks,
    visitRef: visit.reference,
    options: OPT,
    spaceId: null,
    weeks: 12,
    lateMinutes: 120,
    demo: true,
  }).overview();
  const props = { overview, look, onOpen: () => {}, complete: true, hidden: [] };
  const html = renderToStaticMarkup(
    h(I18nContext, { value: createI18n('en'), children: h(Boxes, props) })
  );
  // What is read: the words, without the markup.
  return { overview, html, text: html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ') };
}

describe.each(['charts', 'bars', 'rings'] as const)('the boxes drawn as %s', (look) => {
  test('are six, each with a drawing kept from screen readers', () => {
    const { html } = boxes(look);
    expect(html.match(/data-box-drawing/g)).toHaveLength(6);
    expect(html.match(/<span[^>]*aria-hidden="true"[^>]*data-box-drawing/g)).toHaveLength(6);
  });

  test('say in words what each part counts, and leave out the empty ones', () => {
    const { overview, text } = boxes(look);
    const { reply, review } = overview.charts.todo.parts;
    expect(text).toContain(`Reply ${reply}`);
    expect(text).toContain(`Review ${review}`);
    const empty = boxes(look, 'empty');
    expect(empty.overview.boxes.todo.count).toBe(0);
    expect(empty.text).not.toMatch(/Reply|Review|Fix|Merge/);
    expect(empty.text).toContain('all done');
  });

  test('put the sentence under the figure, whole on hover, then the drawing and its legend', () => {
    const tiles = boxes(look).html.split('<button').slice(1);
    expect(tiles).toHaveLength(6);
    for (const tile of tiles) {
      const at = ['sentence', 'drawing', 'legend'].map((level) =>
        tile.indexOf(`data-box-${level}`)
      );
      expect(at[0]).toBeGreaterThan(-1);
      expect(at).toEqual([...at].sort((a, b) => a - b));
      // The line is cut with an ellipsis where the tile is narrow.
      const [, title, sentence] =
        /data-box-sentence="true"(?: title="([^"]*)")?[^>]*><bdi>(.*?)<\/bdi>/.exec(tile)!;
      expect(title ?? '').toBe(sentence);
    }
  });

  test('say their sentences in the few words that a narrow tile holds', () => {
    const { overview, text } = boxes(look);
    expect(text).toContain('oldest: 12 d');
    expect(text).toMatch(/since Jan \d+, \d+:\d+ [AP]M/);
    expect(text).toContain(`repos, incl. ${overview.boxes.ci_failed.first}`);
  });

  test('do not say twice how many updates of robots are failing', () => {
    const { overview, text } = boxes(look);
    const { failed } = overview.charts.bots.parts;
    expect(failed).toBeGreaterThan(0);
    expect(text).toContain(`Failing ${failed}`);
    expect(text).not.toContain(`${failed} failing`);
  });
});

test('each look draws in its own way', () => {
  const drawn = (look: Settings['overview']['boxes']) => boxes(look).html;
  expect(drawn('charts')).toContain('title="Under a day: ');
  // An icon has circles too: only an arc of a ring has dashes.
  expect(drawn('charts')).not.toContain('stroke-dasharray');
  expect(drawn('bars')).not.toContain('title="Under a day: ');
  expect(drawn('bars')).not.toContain('stroke-dasharray');
  expect(drawn('rings')).toContain('stroke-dasharray');
});

test('a bar needs no line under it, nor the height of the columns', () => {
  const { html } = boxes('bars');
  expect(html).not.toContain('data-box-words');
  expect(html).toMatch(/data-box-drawing="true" class="block h-3"/);
});

test('the days since my visit do not take the colour of a part', () => {
  const { html } = boxes('charts');
  expect(html).toContain('min-h-0.5 bg-gray-900');
  expect(html).not.toContain('after:bg-blue-500');
});

test('what a drawing shows beyond its legend is said to a screen reader', () => {
  const { overview, text } = boxes('charts');
  const { days } = overview.charts.new;
  const moves = days.reduce((a, b) => a + b, 0);
  expect(text).toContain(`Under a day ${sumAt(overview, 0)}`);
  expect(text).toContain(`Activity over 14 days: ${moves}`);
  expect(text).toContain(`Open tickets over 12 weeks: from ${overview.charts.tickets.open[0]}`);
});

const sumAt = (overview: ReturnType<typeof boxes>['overview'], age: number) =>
  Object.values(overview.charts.todo.ages[age]!).reduce((a, b) => a + b, 0);
