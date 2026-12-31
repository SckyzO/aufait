/** What the export of the settings holds, and what the import takes. */
import { z } from 'zod';
import type { Settings } from './settings.ts';
import { login, repoChoiceBody } from './sources.ts';
import { foldName, MAX_SPACES, spaceBody, spaceOwnerBody } from './spaces.ts';

export const MAX_IMPORT_BYTES = 1024 * 1024;
export const EXPORT_VERSION = 1;

const distinct = (keys: string[]): boolean => new Set(keys).size === keys.length;

// Keep every key of the JSON for the count of ignored settings, even `__proto__` which z.record
// skips. Each section, whatever its name, must itself be an object.
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const owner = z.strictObject({ host: spaceOwnerBody.shape.host, login });
const space = z.strictObject({ name: spaceBody.shape.name, owners: z.array(owner) });
const choice = z.strictObject({
  id: z
    .string()
    .min(1)
    .refine((id) => id.isWellFormed()),
  follow: repoChoiceBody.shape.follow.unwrap(),
  pinned: z.boolean(),
  // Named apart: a space may well be called « none » or « auto ».
  space: z.union([z.enum(['auto', 'none']), z.strictObject({ name: spaceBody.shape.name })]),
});

/** All that can be checked of a file before anything of it is written. */
export const exportSchema = z
  .strictObject({
    app: z.literal('aufait'),
    version: z.literal(EXPORT_VERSION),
    // Each setting is judged alone, as the database does: an unknown one only loses itself.
    settings: z.custom<Record<string, Record<string, unknown>>>(
      (value) => isObject(value) && Object.values(value).every(isObject)
    ),
    spaces: z.array(space).max(MAX_SPACES),
    repos: z.array(choice),
  })
  .refine(({ spaces }) => distinct(spaces.map(({ name }) => foldName(name))))
  .refine(({ spaces }) =>
    distinct(
      spaces.flatMap(({ owners }) => owners.map((o) => `${o.host}/${o.login.toLowerCase()}`))
    )
  )
  .refine(({ spaces, repos }) => {
    const names = new Set(spaces.map(({ name }) => name));
    return repos.every(({ space }) => typeof space === 'string' || names.has(space.name));
  })
  .refine(({ repos }) => distinct(repos.map(({ id }) => id)));

/** Without the heartbeat address: it is worth a secret. */
export type ExportFile = Omit<z.infer<typeof exportSchema>, 'settings'> & {
  settings: Omit<Settings, 'alerts'> & { alerts: Omit<Settings['alerts'], 'heartbeatUrl'> };
};
/** The file as it is written: readable, unless only that would make it too large to be taken back. */
export function exportText(file: ExportFile): string {
  const readable = JSON.stringify(file, null, 2);
  const tooLarge = new TextEncoder().encode(readable).length > MAX_IMPORT_BYTES;
  return tooLarge ? JSON.stringify(file) : readable;
}

export type ImportAnswer = {
  ignored: number; // settings of the file that this version does not take
  waiting: number; // repositories of the file that no source has brought yet
};
