import { expect, test } from 'vitest';
import {
  filterQuery,
  pageHref,
  readFilter,
  readList,
  changedRepoQuery,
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
    page: 3,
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

test.each([
  { text: 'fern' },
  { state: 'calm' },
  { source: '2' },
  { sort: { key: 'name', direction: 'asc' } },
] as const)('%o goes back to the first page', (change) => {
  expect(readRepoQuery(withRepoQuery('page=3', change)).page).toBe(1);
});

test('the first page asked again after a sort writes nothing', () => {
  const sort = { key: 'tickets', direction: 'asc' } as const;
  const sorted = changedRepoQuery('?page=2', { sort });
  expect(sorted).toBe('sort=tickets');
  // What the table does next: the same address would be a step of history that does nothing.
  expect(changedRepoQuery(`?${sorted}`, { page: 1 })).toBeNull();
  // From another page by the pagination, it is a step.
  expect(changedRepoQuery('?page=2', { page: 1 })).toBe('');
});

test('opening a repository keeps the page, and the first page leaves no trace', () => {
  expect(readRepoQuery(withRepoQuery('page=3', { repo: 'r' })).page).toBe(3);
  expect(withRepoQuery('page=3', { page: 1 })).toBe('');
});

test('another space goes back to the first page, another period does not', () => {
  expect(withFilter('page=3&q=a', { space: 'work', weeks: 12 })).toBe('space=work&weeks=12&q=a');
  expect(withFilter('space=work&page=3', { space: 'work', weeks: 4 })).toBe(
    'space=work&weeks=4&page=3'
  );
});

test.each([
  'state=nope',
  'sort=nope',
  'sort=-',
  'sort=--name',
  'q=',
  'source=',
  'repo=',
  'page=0',
  'page=-2',
  'page=1.5',
  'page=nope',
])('"%s" is ignored', (search) => {
  expect(readRepoQuery(search)).toEqual({
    text: '',
    state: null,
    source: null,
    sort: null,
    repo: null,
    page: 1,
  });
});
