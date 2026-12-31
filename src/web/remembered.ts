import { DEFAULT_SETTINGS, settingsSchema, type Settings } from '../shared/settings.ts';

// The server only gives the settings once signed in. This copy lets the sign-in page, and the first
// paint of every load, already have the right language and theme. public/theme.js reads it too.
const KEY = 'aufait:settings';
// Those two sections only, named: this copy stays after signing out, and others can hold a secret.
const remembered = settingsSchema.pick({ general: true, appearance: true });

export function rememberSettings({ general, appearance }: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ general, appearance }));
  } catch {
    // The browser blocks the storage: the settings still come from the server.
  }
}

export function recallSettings(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '') as Partial<Settings>;
    // An older version did not write what was added since: that takes its default.
    const copy = remembered.parse({
      general: { ...DEFAULT_SETTINGS.general, ...saved.general },
      appearance: { ...DEFAULT_SETTINGS.appearance, ...saved.appearance },
    });
    return { ...DEFAULT_SETTINGS, ...copy };
  } catch {
    // Nothing remembered, storage blocked, or a value this version does not know.
    return DEFAULT_SETTINGS;
  }
}
