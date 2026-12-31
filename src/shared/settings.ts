import { z } from 'zod';

/** The address, if `fetch` and a browser can call it: http or https, without credentials. */
export function webAddress(value: string): URL | null {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')) return null;
  return url.username === '' && url.password === '' ? url : null;
}

/** What the Overview shows, and each of which can be hidden. */
export const OVERVIEW_BLOCKS = [
  'todo',
  'new',
  'nudge',
  'ci_failed',
  'bots',
  'tickets',
  'todo_list',
  'flow',
  'map',
  'next',
  'stock_repo',
  'stock_age',
] as const;
export type OverviewBlock = (typeof OVERVIEW_BLOCKS)[number];

const days = (min: number, max: number) => z.int().min(min).max(max);
// Forges do not tell logins apart by their case.
const distinct = (names: string[]) =>
  new Set(names.map((name) => name.toLowerCase())).size === names.length;

export const settingsSchema = z.object({
  general: z.object({
    language: z.enum(['auto', 'fr', 'en']),
    weeks: z.literal([4, 12, 26]),
    home: z.enum(['overview', 'inbox', 'repos', 'stock', 'bots']),
  }),
  // Except `sidebar`, the values are the ids of cosmos (CosmosThemeChoice,
  // CosmosAccent…), copied because the server must not depend on a React package.
  appearance: z.object({
    theme: z.enum(['system', 'light', 'sand', 'dark', 'deep-blue']),
    accent: z.enum([
      'blue',
      'indigo',
      'violet',
      'purple',
      'rose',
      'teal',
      'cyan',
      'graphite',
      'red',
      'orange',
      'amber',
      'green',
    ]),
    density: z.enum(['compact', 'default', 'comfortable']),
    textSize: z.enum(['sm', 'md', 'lg', 'xl']),
    motion: z.enum(['full', 'reduced']),
    sidebar: z.enum(['open', 'collapsed']),
  }),
  overview: z.object({
    boxes: z.enum(['charts', 'bars', 'rings']), // what draws the figures at the top
    hidden: z.array(z.enum(OVERVIEW_BLOCKS)),
  }),
  rules: z.object({
    nudgeDays: days(1, 365),
    replyDays: days(1, 90),
    watchDays: days(7, 730),
    asleepDays: days(7, 730),
    teamReviews: z.boolean(), // a review asked of my team is asked of me
    botNames: z.array(z.string().trim().min(1).max(100)).max(50).refine(distinct),
  }),
  repos: z.object({
    forks: z.boolean(),
    archived: z.boolean(),
    newRepos: z.boolean(), // follow in full a new one I administer, where only what involves me is
  }),
  alerts: z.object({
    lateMinutes: z.int().min(15).max(10_080),
    // A query is part of it: that is how some services take the state of a check.
    heartbeatUrl: z.string().refine((value) => value === '' || webAddress(value) !== null),
  }),
});

export type Settings = z.infer<typeof settingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  general: { language: 'auto', weeks: 12, home: 'overview' },
  appearance: {
    theme: 'system',
    accent: 'blue',
    density: 'default',
    textSize: 'md',
    motion: 'full',
    sidebar: 'open',
  },
  overview: { boxes: 'charts', hidden: [] },
  rules: {
    nudgeDays: 14,
    replyDays: 3,
    watchDays: 90,
    asleepDays: 180,
    teamReviews: false,
    botNames: [],
  },
  repos: { forks: false, archived: false, newRepos: true },
  alerts: { lateMinutes: 120, heartbeatUrl: '' },
};
