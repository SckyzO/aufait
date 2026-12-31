/** What the API of the spaces takes and gives. */
import { z } from 'zod';
import { login } from './sources.ts';

/** `host`: that of the address of the forge, as in the id of its repositories. */
export type SpaceOwner = { host: string; login: string };
export type SpaceSetting = {
  id: string;
  name: string;
  repos: number; // those followed that the filter shows
  owners: SpaceOwner[];
};

export const MAX_SPACES = 8; // the filter is a row of buttons

/** COLLATE NOCASE only knows ASCII: « École » and « école » have to be one name. */
export const foldName = (name: string): string => name.normalize().toLowerCase();

export const spaceBody = z.strictObject({ name: z.string().trim().min(1).max(30) });
export const spaceOrderBody = z.strictObject({ ids: z.array(z.string()).max(MAX_SPACES) });
export const spaceOwnerBody = z.strictObject({
  host: z
    .string()
    .regex(/^[^\s/]{1,260}$/)
    .toLowerCase(),
  login,
  spaceId: z.string().nullable(), // null: the owner is in none
});
