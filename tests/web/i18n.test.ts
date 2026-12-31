import { describe, expect, test } from 'vitest';
import { ERROR_CODES } from '../../src/shared/api.ts';
import { REASONS } from '../../src/shared/model.ts';
import {
  createI18n,
  join,
  LANGUAGES,
  resolveLanguage,
  type Lang,
} from '../../src/web/i18n/index.ts';

const LANGS = Object.keys(LANGUAGES) as Lang[];
const fr = createI18n('fr');
const en = createI18n('en');
// Intl puts no-break spaces inside numbers and before some French signs.
const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ');

describe.each(LANGS)('%s', (lang) => {
  const { t } = createI18n(lang);

  test.each([
    ...REASONS.map((code) => `reason.${code}` as const),
    ...(['todo', 'ci_failed', 'watch', 'open', 'calm'] as const).map((s) => `state.${s}` as const),
    'error.unreachable' as const,
    ...ERROR_CODES.map((code) => `error.${code}` as const),
  ])('%s has a label', (key) => expect(t(key, { wait: '' }).trim()).not.toBe(''));

  test.each(['todo', 'ci_failed', 'pr_blocked', 'bot_failed', 'idle'] as const)(
    'the repository reason %s has a label, with its count',
    (code) => {
      for (const count of [1, 3]) {
        const text = t(`repoReason.${code}`, { count, days: 90 });
        expect(text.trim()).not.toBe('');
        expect(text).not.toContain('{');
        if (code !== 'ci_failed') expect(text).toContain(String(count));
      }
    }
  );
});

test('every language has the same keys and the same parameters', () => {
  const params = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  const shape = (lang: Lang) =>
    Object.entries(LANGUAGES[lang].dictionary)
      .map(([key, entry]) => {
        const forms = typeof entry === 'string' ? [entry] : [entry.one, entry.other];
        return [key, forms.map(params)] as const;
      })
      .sort(([a], [b]) => a.localeCompare(b));
  for (const lang of LANGS) expect(shape(lang)).toEqual(shape('fr'));
});

test.each([
  [0, '0 dépôt', '0 repositories'],
  [1, '1 dépôt', '1 repository'],
  [2, '2 dépôts', '2 repositories'],
  [1234, '1 234 dépôts', '1,234 repositories'],
  // French has a third category, "many", for whole millions.
  [1_000_000, '1 000 000 dépôts', '1,000,000 repositories'],
])('plural of %i', (count, french, english) => {
  expect(plain(fr.t('repos', { count }))).toBe(french);
  expect(en.t('repos', { count })).toBe(english);
});

test.each([
  ['auto', ['fr-CA'], 'fr'],
  ['auto', ['de'], 'en'],
  ['auto', ['de', 'fr-FR', 'en'], 'fr'],
  ['auto', ['EN-gb', 'fr'], 'en'],
  ['auto', ['fro', 'de'], 'en'],
  ['auto', [], 'en'],
  ['en', ['fr'], 'en'],
  ['fr', ['en'], 'fr'],
] as const)('language %s in a browser set to %j', (choice, browser, expected) =>
  expect(resolveLanguage(choice, browser)).toBe(expected)
);

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2027, 0, 15, 12);

test('deleting a source keeps the repository choices', () => {
  expect(fr.t('sources.delete.body')).toContain('réglages des dépôts sont conservés');
  expect(en.t('sources.delete.body')).toContain('Repository settings are kept');
});

test.each([
  [0, '0 dépôt lu sur 3', '0 repositories read out of 3'],
  [1, '1 dépôt lu sur 3', '1 repository read out of 3'],
  [2, '2 dépôts lus sur 3', '2 repositories read out of 3'],
])('first collection progress at %i', (done, french, english) => {
  const progress = { count: done, total: 3 };
  expect(fr.t('sources.state.first', progress)).toContain(french);
  expect(en.t('sources.state.first', progress)).toContain(english);
});

test.each([
  [30 * SECOND, 'maintenant', 'now'],
  [MINUTE, 'il y a 1 minute', '1 minute ago'],
  [59 * MINUTE, 'il y a 59 minutes', '59 minutes ago'],
  [23 * HOUR, 'il y a 23 heures', '23 hours ago'],
  [47 * HOUR, 'il y a 1 jour', '1 day ago'],
  [29 * DAY, 'il y a 29 jours', '29 days ago'],
  [31 * DAY, 'il y a 1 mois', '1 month ago'],
  [364 * DAY, 'il y a 11 mois', '11 months ago'],
  [800 * DAY, 'il y a 2 ans', '2 years ago'],
  // The clocks of the browser and of the forge never agree exactly.
  [-5 * MINUTE, 'maintenant', 'now'],
])('ago, %i ms earlier', (elapsed, french, english) => {
  expect(plain(fr.ago(NOW - elapsed, NOW))).toBe(french);
  expect(en.ago(NOW - elapsed, NOW)).toBe(english);
});

test.each([
  [30 * SECOND, '1 min', '1 min'],
  [59 * MINUTE, '59 min', '59 min'],
  [23 * HOUR, '23 h', '23 h'],
  [29 * DAY, '29 j', '29 d'],
  [364 * DAY, '11 mois', '11 mo'],
  [366 * DAY, '1 an', '1 y'],
  [800 * DAY, '2 ans', '2 y'],
])('the age of %i ms, as a tile writes it', (elapsed, french, english) => {
  expect(plain(fr.age(NOW - elapsed, NOW))).toBe(french);
  expect(plain(en.age(NOW - elapsed, NOW))).toBe(english);
});

// The demonstration and a last visit follow the clock: the year must not come back every 1st of
// January, when the date of yesterday would take the room of the sentence.
test('the date of a recent visit goes without its year, even across the new year', () => {
  const now = new Date(2027, 0, 1, 9).getTime();
  const eve = new Date(2026, 11, 31, 17, 53).getTime();
  expect(plain(fr.lately(eve, now))).toBe('31 déc., 17:53');
  expect(plain(en.lately(eve, now))).toBe('Dec 31, 5:53 PM');
});

test('after 300 days the day and the month no longer say which date: the year does', () => {
  const now = new Date(2027, 11, 1, 12).getTime();
  const before = (days: number) => now - days * DAY;
  expect(plain(fr.lately(before(299), now))).not.toMatch(/202\d/);
  expect(plain(en.lately(before(299), now))).not.toMatch(/202\d/);
  expect(plain(fr.lately(before(301), now))).toContain('2027');
  expect(plain(en.lately(before(301), now))).toContain('2027');
});

test.each([
  [1, 'dans 1 seconde', 'in 1 second'],
  [59, 'dans 59 secondes', 'in 59 seconds'],
  [61, 'dans 2 minutes', 'in 2 minutes'],
  [900, 'dans 15 minutes', 'in 15 minutes'],
])('a wait of %i s never says less than it is', (seconds, french, english) => {
  expect(plain(fr.wait(seconds))).toBe(french);
  expect(en.wait(seconds)).toBe(english);
});

test('dates and numbers follow the language', () => {
  expect(plain(fr.number(1234.5))).toBe('1 234,5');
  expect(en.number(1234.5)).toBe('1,234.5');
  expect(fr.date(NOW)).toContain('janv. 2027');
  expect(en.date(NOW)).toContain('Jan 15, 2027');
});

// A title comes from a forge: `$&` and `{count}` in it are text.
test('parameters are inserted as they are', () =>
  expect(fr.t('settings.reset.label', { section: '$& {count}' })).toContain('$& {count}'));

test('the date of a snooze says its day', () => {
  const at = new Date(2027, 0, 4, 8).getTime();
  expect(plain(fr.moment(at))).toBe('lun. 4 janv., 8:00');
  expect(plain(en.moment(at))).toBe('Mon, Jan 4, 8:00 AM');
});

test.each([
  [0, '0 point sur 1 000 cette heure', '0 points out of 1,000 this hour'],
  [1, '1 point sur 1 000 cette heure', '1 point out of 1,000 this hour'],
  [2, '2 points sur 1 000 cette heure', '2 points out of 1,000 this hour'],
])('quota of %i points', (used, french, english) => {
  const params = { used, limit: 1000, count: used };
  expect(plain(fr.t('sources.quota.graphql', params))).toBe(french);
  expect(en.t('sources.quota.graphql', params)).toBe(english);
});

test.each([
  [0, '0 requête REST sur 1 000 cette heure', '0 REST requests out of 1,000 this hour'],
  [1, '1 requête REST sur 1 000 cette heure', '1 REST request out of 1,000 this hour'],
  [2, '2 requêtes REST sur 1 000 cette heure', '2 REST requests out of 1,000 this hour'],
])('quota of %i requests', (used, french, english) => {
  const params = { used, limit: 1000, count: used };
  expect(plain(fr.t('sources.quota.rest', params))).toBe(french);
  expect(en.t('sources.quota.rest', params)).toBe(english);
});

// French puts a space before these signs and inside its quotes: none may end up alone on a line.
test('no French text can be cut before a sign', () => {
  const cut = Object.entries(LANGUAGES.fr.dictionary).filter(([, entry]) =>
    (typeof entry === 'string' ? [entry] : [entry.one, entry.other]).some((text) =>
      / [:;!?»]|« /.test(text)
    )
  );
  expect(cut.map(([key]) => key)).toEqual([]);
});

// The types are what is tried here: each line below the comment must fail `tsc`.
test('a key written in two files does not compile', () => {
  // @ts-expect-error the second file would overwrite the first
  join({ same: 'a' }, { same: 'b' });
  // @ts-expect-error even with the same text, and files in between
  join({ same: 'a' }, { other: 'b' }, { same: 'a' });
  expect(join({ a: '1' }, { b: '2' }, { c: '3' })).toEqual({ a: '1', b: '2', c: '3' });
});
