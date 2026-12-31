import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { SearchResults } from '../../src/shared/api.ts';
import type { Filter } from '../../src/web/filter.ts';
import {
  later,
  searchOptions,
  useBotsPage,
  useReposPage,
  useSearchResults,
  useStockPage,
  wantedText,
} from '../../src/web/pages-api.ts';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const FILTER: Filter = { space: 'home', weeks: 4 };
const found = (title: string) => ({ repos: [], items: [{ title }] }) as unknown as SearchResults;

/** What a component that calls the hook gets on its first render. */
function render<T>(client: QueryClient, use: () => T): T {
  let value!: T;
  function Capture() {
    value = use();
    return null;
  }
  renderToStaticMarkup(h(QueryClientProvider, { client }, h(Capture)));
  return value;
}

test.each([
  ['repos', useReposPage],
  ['stock', useStockPage],
  ['bots', useBotsPage],
] as const)('the page of the %s reads its figures, over the filter', async (name, use) => {
  const client = new QueryClient();
  render(client, () => use(FILTER));
  const [query] = client.getQueryCache().findAll();
  const path = `/api/pages/${name}?space=home&weeks=4`;
  // Under this key, a snooze or the choice of a repository reads them again.
  expect(query!.queryKey).toEqual(['figures', path]);
  const sent: string[] = [];
  vi.stubGlobal('fetch', async (asked: string) => {
    sent.push(asked);
    return Response.json({ context: { sources: [] } });
  });
  await query!.fetch();
  expect(sent).toEqual([path]);
});

test.each([
  ['', ''],
  ['a', ''],
  [' a ', ''],
  ['ab', 'ab'],
  ['  ab  ', 'ab'],
  ['x'.repeat(201), 'x'.repeat(200)],
])('what is asked for "%s" is "%s"', (text, wanted) => expect(wantedText(text)).toBe(wanted));

test('a question waits for 150 ms without a key, an emptied field does not', () => {
  vi.useFakeTimers();
  const asked: string[] = [];
  const ask = (wanted: string) => asked.push(wanted);
  const cancel = later('ab', ask);
  vi.advanceTimersByTime(149);
  cancel(); // the next key
  later('abc', ask);
  vi.advanceTimersByTime(149);
  expect(asked).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(asked).toEqual(['abc']);
  later('', ask);
  vi.advanceTimersByTime(0);
  expect(asked).toEqual(['abc', '']);
});

describe('the answers of a search', () => {
  /** A field whose text changes, once the delay is over, and a server that answers when told. */
  function field() {
    const client = new QueryClient();
    const waiting = new Map<string, (results: SearchResults) => void>();
    const sent: string[] = [];
    vi.stubGlobal('fetch', (path: string) => {
      sent.push(path);
      const { promise, resolve } = Promise.withResolvers<Response>();
      waiting.set(new URL(path, 'http://x').searchParams.get('q')!, (results) =>
        resolve(Response.json(results))
      );
      return promise;
    });
    const observer = new QueryObserver(client, searchOptions('', FILTER));
    const stop = observer.subscribe(() => {});
    return {
      client,
      sent,
      stop,
      type: (text: string, filter = FILTER) =>
        observer.setOptions(searchOptions(wantedText(text), filter)),
      async answer(text: string, results: SearchResults) {
        waiting.get(text)!(results);
        await vi.waitFor(() =>
          expect(client.isFetching({ queryKey: ['figures'] })).toBeLessThan(2)
        );
        await new Promise((done) => setTimeout(done, 0));
      },
      shown: () => observer.getCurrentResult().data,
    };
  }

  test('nothing is asked under 2 characters', () => {
    const { sent, type, shown, stop } = field();
    type('a');
    expect(sent).toEqual([]);
    expect(shown()).toBeNull();
    stop();
  });

  test('asks over the filter', () => {
    const { sent, type, stop } = field();
    type('a&b #1');
    expect(sent).toEqual(['/api/search?space=home&weeks=4&q=a%26b+%231']);
    stop();
  });

  test('changing space drops matches from the other space immediately', async () => {
    const { type, answer, shown, stop } = field();
    type('ab');
    await answer('ab', found('at home'));
    expect(shown()).toEqual(found('at home'));
    type('ab', { ...FILTER, space: 'office' });
    expect(shown()).toBeUndefined();
    await answer('ab', found('at work'));
    expect(shown()).toEqual(found('at work'));
    stop();
  });

  test('keeps the last answer while I type, and forgets it once the field is emptied', async () => {
    const { type, answer, shown, stop } = field();
    type('ab');
    await answer('ab', found('old'));
    type('abc');
    expect(shown()).toEqual(found('old'));
    type('a');
    expect(shown()).toBeNull();
    type('cd');
    expect(shown()).toBeNull();
    stop();
  });

  test('a slow answer to an old question never replaces the new one', async () => {
    const { type, answer, shown, stop } = field();
    type('ab');
    type('abc');
    await answer('abc', found('new'));
    await answer('ab', found('old'));
    expect(shown()).toEqual(found('new'));
    stop();
  });

  test('an answer is not kept once another question is asked', async () => {
    const { client, type, answer, stop } = field();
    type('ab');
    await answer('ab', found('old'));
    type('cd');
    await answer('cd', found('new'));
    await vi.waitFor(() => expect(client.getQueryCache().findAll()).toHaveLength(1));
    stop();
  });

  // Hidden from the results, a ticket has to leave them: what reads the figures again reads them.
  test('are read again with the figures', async () => {
    const { client, sent, type, answer, shown, stop } = field();
    type('ab');
    await answer('ab', found('hidden soon'));
    expect(shown()).toEqual(found('hidden soon'));
    const refreshed = client.invalidateQueries({ queryKey: ['figures'] });
    expect(sent).toHaveLength(2);
    await answer('ab', { repos: [], items: [] });
    await refreshed;
    expect(shown()).toEqual({ repos: [], items: [] });
    stop();
  });
});

test('a field under 2 characters shows nothing, not even what was read before', () => {
  const client = new QueryClient();
  client.setQueryData(searchOptions('', FILTER).queryKey, found('old'));
  expect(render(client, () => useSearchResults('a', FILTER)).data).toBeUndefined();
});

test('until a question is asked, what there is answers another one than the field', () => {
  // The first render comes before the delay: nothing has been asked for "ab" yet.
  const results = render(new QueryClient(), () => useSearchResults('ab', FILTER));
  expect(results.isPlaceholderData).toBe(true);
});
