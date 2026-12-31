import { expect, test } from 'vitest';
import {
  filterQuery,
  pageHref,
  readFilter,
  readList,
  readRepoQuery,
  withFilter,
  withRepoQuery,
} from '../../src/web/filter.ts';

test('without anything in the address, every space over the default period', () => {
  expect(readFilter('', 12)).toEqual({ space: null, weeks: 12 });
});

test('the address wins over the default period', () => {
  expect(readFilter('space=work&weeks=26', 12)).toEqual({ space: 'work', weeks: 26 });
});

test.each(['weeks=5', 'weeks=', 'weeks=abc', 'weeks=012'])('%s falls back to the default', (s) => {
  expect(readFilter(s, 4).weeks).toBe(4);
});

test('an empty space means every space', () => {
  expect(readFilter('space=', 12).space).toBeNull();
});

test('what is written reads back the same', () => {
  const filter = { space: 'a&b=c /é', weeks: 26 } as const;
  expect(readFilter(filterQuery(filter), 4)).toEqual(filter);
  expect(filterQuery({ space: null, weeks: 4 })).toBe('weeks=4');
});

test.each([
  ['', 'todo'],
  ['list=waiting', 'waiting'],
  ['space=work&list=snoozed', 'snoozed'],
  ['list=nonsense', 'todo'],
])('"%s" opens the list %s', (search, list) => expect(readList(search)).toBe(list));

test('a link keeps the space and the period, and nothing else', () => {
  expect(pageHref('/inbox', 'space=a%26b&weeks=4&list=new&x=1')).toBe('/inbox?space=a%26b&weeks=4');
  expect(pageHref('/inbox', 'weeks=4', 'waiting')).toBe('/inbox?weeks=4&list=waiting');
  expect(pageHref('/', '')).toBe('/');
});

test('changing the space or the period leaves the rest of the address alone', () => {
  const next = withFilter('list=new&q=fern&sort=-tickets&repo=a%2F1&space=old&weeks=4', {
    space: null,
    weeks: 26,
  });
  expect(next).toBe('weeks=26&list=new&q=fern&sort=-tickets&repo=a%2F1');
});

test('the address holds the search, the filters, the order and the repository opened', () => {
  const query = {
    text: 'a&b #é',
    state: 'ci_failed',
    source: '2',
    sort: { key: 'tickets', direction: 'desc' },
    repo: 'github.com/42',
  } as const;
  const written = withRepoQuery('space=work', query);
  expect(written.startsWith('space=work&')).toBe(true);
  expect(readRepoQuery(written)).toEqual(query);
});

test('what is not set leaves no trace in the address', () => {
  const set = withRepoQuery('weeks=4', { text: 'x', state: 'calm', repo: 'r' });
  expect(withRepoQuery(set, { text: '', state: null, repo: null })).toBe('weeks=4');
  expect(withRepoQuery('', { sort: { key: 'name', direction: 'asc' } })).toBe('sort=name');
});

test.each(['state=nope', 'sort=nope', 'sort=-', 'sort=--name', 'q=', 'source=', 'repo='])(
  '"%s" is ignored',
  (search) => {
    expect(readRepoQuery(search)).toEqual({
      text: '',
      state: null,
      source: null,
      sort: null,
      repo: null,
    });
  }
);
