import { z } from 'zod';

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
};
