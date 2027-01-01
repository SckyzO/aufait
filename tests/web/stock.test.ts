import { createElement as h, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { Router } from 'wouter';
import { createDemo } from '../../src/demo/dataset.ts';
import { buildView } from '../../src/rules/view.ts';
import type { StockPage, ViewContext } from '../../src/shared/api.ts';
import type { Settings } from '../../src/shared/settings.ts';
import { createI18n, I18nContext } from '../../src/web/i18n/index.ts';
import { weekStart } from '../../src/web/parts/flow-chart.tsx';
import { IdleGrid } from '../../src/web/parts/idle-grid.tsx';
import { StockBoxes } from '../../src/web/parts/stock.tsx';
import { titleOf } from '../../src/web/parts/subset-drawer.tsx';
import { NOW, OPT } from '../rules/build.ts';

function stock(asleepDays = OPT.asleepDays): StockPage & { context: ViewContext } {
  const { snapshot, marks, visit } = createDemo(NOW, 'normal');
  const view = buildView({
    snapshot,
    marks,
    visitRef: visit.reference,
    options: { ...OPT, asleepDays },
    spaceId: null,
    weeks: 12,
    lateMinutes: 120,
    demo: true,
  });
  return { ...view.stock(), context: view.overview() };
}

function render(children: ReactNode) {
  const i18n = h(I18nContext, { value: createI18n('en'), children });
  const html = renderToStaticMarkup(h(Router, { ssrPath: '/repos/stock', children: i18n }));
  // What is read: the words, without the markup.
  return { html, text: html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ') };
}

const numbers = (html: string) =>
  [...html.matchAll(/data-subset="([^"]+)" data-count="(\d+)"/g)].map(([, key, n]) => [
    key,
    Number(n),
  ]);

const boxes = (data: ReturnType<typeof stock>, look: Settings['overview']['boxes'] = 'charts') =>
  render(h(StockBoxes, { data, look, onOpen: () => {}, complete: true }));

describe.each(['charts', 'bars', 'rings'] as const)('the boxes drawn as %s', (look) => {
  const data = stock();
  const { html, text } = boxes(data, look);

  test('only what a list can show is a number to open', () => {
    expect(numbers(html)).toEqual([
      ['tickets', data.open.at(-1)!.count],
      ['asleep', data.asleep.count],
    ]);
    // The totals of the period have no list: no button, and nothing that looks like one.
    expect(html.match(/<button/g)).toHaveLength(2);
  });

  test('says what was opened and closed over the period', () => {
    const sum = (key: 'opened' | 'closed') => data.flow.reduce((n, week) => n + week[key], 0);
    expect(text).toContain(`Opened ${sum('opened')}`);
    expect(text).toContain(`Closed ${sum('closed')}`);
    const net = sum('opened') - sum('closed');
    expect(text).toContain(`${net > 0 ? '+' : ''}${net} over 12 weeks`);
  });
});

test('the sentence of the asleep tickets follows the setting', () => {
  expect(boxes(stock()).text).toContain('idle for 180 days');
  expect(boxes(stock(90)).text).toContain('idle for 90 days');
});

const grid = (data: ReturnType<typeof stock>, total = data.open.at(-1)!.count) =>
  render(
    h(IdleGrid, {
      grid: data.grid,
      total,
      asleepDays: data.context.rules.asleepDays,
      complete: true,
      onOpen: () => {},
    })
  );

describe('the grid of the repositories by idle time', () => {
  const data = stock();
  const { html, text } = grid(data);
  const cells = data.grid.flatMap(({ repoId, counts }) =>
    Object.entries(counts).map(([bucket, n]) => [`cell:${bucket}:${repoId}`, n] as const)
  );

  test('opens each cell that holds something, and no empty one', () => {
    expect(numbers(html)).toEqual(cells.filter(([, n]) => n > 0));
    expect(html.match(/<button/g)).toHaveLength(cells.filter(([, n]) => n > 0).length);
  });

  test('names its rows and its columns', () => {
    expect(html.match(/<th[^>]*scope="row"/g)).toHaveLength(data.grid.length);
    expect(text).toContain('over 6 months');
    for (const { name } of data.grid) expect(text).toContain(name);
  });

  test('says when it leaves repositories out, and leads to all of them', () => {
    expect(text).toContain('The 8 repositories with the most open tickets');
    expect(html).toContain('href="/repos"');
    const shown = cells.reduce((sum, [, n]) => sum + n, 0);
    const all = grid(data, shown);
    expect(all.text).not.toContain('The 8 repositories');
    expect(all.html).not.toContain('href="/repos"');
  });

  test('does not pass its fixed ages off as the setting', () => {
    expect(text).not.toContain('These ages are fixed');
    expect(grid(stock(90)).text).toContain(
      'These ages are fixed. A ticket is “asleep” after 90 days without activity.'
    );
  });
});

describe.each(['fr', 'en'] as const)('a week of the backlog line, in %s', (lang) => {
  const i18n = createI18n(lang);
  const day = weekStart(2, NOW, i18n);

  test('names its list by the date that the line gives that week', () => {
    // The line dates the end of a week, which is the start of the next one.
    expect(titleOf('open:3', undefined, NOW, i18n)).toBe(i18n.t('subset.open', { day }));
  });
});
