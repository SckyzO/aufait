import { DEFAULT_SETTINGS, settingsSchema, type Settings } from '../shared/settings.ts';

// The server only gives the settings once signed in. This copy lets the sign-in page, and the first
// paint of every load, already have the right language and theme. public/theme.js reads it too.
const KEY = 'aufait:settings';

export function rememberSettings(settings: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // The browser blocks the storage: the settings still come from the server.
  }
}

export function recallSettings(): Settings {
  try {
    return settingsSchema.parse(JSON.parse(localStorage.getItem(KEY) ?? ''));
  } catch {
    // Nothing remembered, storage blocked, or written by another version.
    return DEFAULT_SETTINGS;
  }
}
