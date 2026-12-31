import { createContext, useContext } from 'react';
import type { LabelsInput } from '@sckyzo/cosmos-react';
import type { ChartLabelsInput } from '@sckyzo/cosmos-charts';
import { frenchChartLabels } from '@sckyzo/cosmos-charts/locales/fr';
import { frenchLabels } from '@sckyzo/cosmos-react/locales/fr';
import type { Settings } from '../../shared/settings.ts';
import { bots as enBots } from './en/bots.ts';
import { common as enCommon } from './en/common.ts';
import { data as enData } from './en/data.ts';
import { inbox as enInbox } from './en/inbox.ts';
import { overview as enOverview } from './en/overview.ts';
import { repos as enRepos } from './en/repos.ts';
import { rules as enRules } from './en/rules.ts';
import { search as enSearch } from './en/search.ts';
import { security as enSecurity } from './en/security.ts';
import { settings as enSettings } from './en/settings.ts';
import { spaces as enSpaces } from './en/spaces.ts';
import { stock as enStock } from './en/stock.ts';
import { bots as frBots } from './fr/bots.ts';
import { common as frCommon } from './fr/common.ts';
import { data as frData } from './fr/data.ts';
import { inbox as frInbox } from './fr/inbox.ts';
import { overview as frOverview } from './fr/overview.ts';
import { repos as frRepos } from './fr/repos.ts';
import { rules as frRules } from './fr/rules.ts';
import { search as frSearch } from './fr/search.ts';
import { security as frSecurity } from './fr/security.ts';
import { settings as frSettings } from './fr/settings.ts';
import { spaces as frSpaces } from './fr/spaces.ts';
import { stock as frStock } from './fr/stock.ts';

/** Every part, unless a key is already in one before it: its text would be lost without a word. */
type Apart<Parts, Seen extends PropertyKey = never> = Parts extends [infer First, ...infer Rest]
  ? [First & Record<keyof First & Seen, never>, ...Apart<Rest, Seen | keyof First>]
  : Parts;
type Joined<Parts> = Parts extends [infer First, ...infer Rest] ? First & Joined<Rest> : unknown;

export const join = <Parts extends object[]>(...parts: Parts & Apart<Parts>): Joined<Parts> =>
  Object.assign({}, ...parts) as Joined<Parts>;

const fr = join(
  frCommon,
  frOverview,
  frInbox,
  frSettings,
  frStock,
  frRepos,
  frBots,
  frSearch,
  frRules,
  frSpaces,
  frSecurity,
  frData
);
const en = join(
  enCommon,
  enOverview,
  enInbox,
  enSettings,
  enStock,
  enRepos,
  enBots,
  enSearch,
  enRules,
  enSpaces,
  enSecurity,
  enData
);

/** French says which texts exist: each file of another language has to satisfy its twin. */
type Dictionary = typeof fr;

export type Lang = Exclude<Settings['general']['language'], 'auto'>;
export type Key = keyof Dictionary;
export type Params = Record<string, string | number>;

type Language = {
  label: string;
  locale: string;
  dictionary: Dictionary;
  /** The texts cosmos writes itself. What is left out is in English. */
  cosmos: LabelsInput;
  charts: ChartLabelsInput;
};

export const LANGUAGES: Record<Lang, Language> = {
  fr: {
    label: 'Français',
    locale: 'fr-FR',
    dictionary: fr,
    cosmos: frenchLabels,
    charts: frenchChartLabels,
  },
  en: { label: 'English', locale: 'en-US', dictionary: en, cosmos: {}, charts: {} },
};

export function resolveLanguage(
  choice: Settings['general']['language'],
  browser: readonly string[]
): Lang {
  if (choice !== 'auto') return choice;
  const known = Object.keys(LANGUAGES) as Lang[];
  for (const tag of browser) {
    const language = tag.toLowerCase().split('-')[0];
    const match = known.find((lang) => lang === language);
    if (match) return match;
  }
  return 'en';
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const UNITS = [
  ['year', 365 * DAY],
  ['month', (365 / 12) * DAY],
  ['day', DAY],
  ['hour', HOUR],
  ['minute', MINUTE],
] as const;

export type I18n = ReturnType<typeof createI18n>;

export function createI18n(lang: Lang) {
  const { locale, dictionary } = LANGUAGES[lang];
  const plural = new Intl.PluralRules(locale);
  const numbers = new Intl.NumberFormat(locale);
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const days = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' });
  const yearless = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
  const fullDays = new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  const moments = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
  const relative = new Intl.RelativeTimeFormat(locale);
  const justNow = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(0, 'second');

  const number = (n: number) => numbers.format(n);

  const t = <K extends Key>(key: K, params: Params = {}): string => {
    const entry: string | { one: string; other: string } = dictionary[key];
    const text =
      typeof entry === 'string'
        ? entry
        : plural.select(Number(params.count)) === 'one'
          ? entry.one
          : entry.other;
    return text.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
      const value = params[name] ?? placeholder;
      return typeof value === 'number' ? number(value) : value;
    });
  };

  return {
    lang,
    number,
    date: (ms: number) => dates.format(ms),
    /** "28 Dec", for the axis of a chart. */
    day: (ms: number) => days.format(ms),
    /** "Mon, Dec 28, 8:00 AM", for a date to come: its day matters more than its year. */
    moment: (ms: number) => moments.format(ms),
    /** "Monday, December 28", as a title: French does not capitalize its days by itself. */
    today(ms: number): string {
      const text = fullDays.format(ms);
      return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
    },

    t,

    /** How long before `now` the moment `ms` was: "3 days ago". */
    ago(ms: number, now: number): string {
      const elapsed = now - ms;
      const unit = UNITS.find(([, length]) => elapsed >= length);
      return unit ? relative.format(-Math.floor(elapsed / unit[1]), unit[0]) : justNow;
    },

    /** The same in as little room as a tile has: "3 d". Never under a minute. */
    age(ms: number, now: number): string {
      const elapsed = now - ms;
      const [unit, length] =
        UNITS.find(([, length]) => elapsed >= length) ?? (['minute', MINUTE] as const);
      const count = Math.max(1, Math.floor(elapsed / length));
      return t(`age.${unit}`, { count });
    },

    /**
     * "Dec 28, 8:00 AM", with its year once the day and the month no longer say which date it is.
     * Not by the calendar year: every January, yesterday would take the room of a year.
     */
    lately: (ms: number, now: number) =>
      now - ms < 300 * DAY ? yearless.format(ms) : dates.format(ms),

    /** When to try again, never too early: "in 2 minutes". */
    wait: (seconds: number) =>
      seconds < 60
        ? relative.format(Math.ceil(seconds), 'second')
        : relative.format(Math.ceil(seconds / 60), 'minute'),
  };
}

export const I18nContext = createContext<I18n | null>(null);

export function useI18n(): I18n {
  const i18n = useContext(I18nContext);
  if (!i18n) throw new Error('useI18n needs an I18nContext above it');
  return i18n;
}
