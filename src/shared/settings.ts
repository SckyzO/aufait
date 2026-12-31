import { z } from 'zod';

/** The address, if `fetch` and a browser can call it: http or https, without credentials. */
export function webAddress(value: string): URL | null {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')) return null;
  return url.username === '' && url.password === '' ? url : null;
}

export const settingsSchema = z.object({
  general: z.object({
    language: z.enum(['auto', 'fr', 'en']),
    weeks: z.literal([4, 12, 26]),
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
  general: { language: 'auto', weeks: 12 },
  appearance: {
    theme: 'system',
    accent: 'blue',
    density: 'default',
    textSize: 'md',
    motion: 'full',
    sidebar: 'open',
  },
  overview: { boxes: 'charts' },
  repos: { forks: false, archived: false, newRepos: true },
  alerts: { lateMinutes: 120, heartbeatUrl: '' },
};
