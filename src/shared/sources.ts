/** What the API of the sources and of their repositories takes and gives. */
import { z } from 'zod';
import type { Repo, SourceStatus } from './model.ts';
import { webAddress } from './settings.ts';

export type TokenRights = 'read_only' | 'can_write' | 'unverifiable';
export type ForgeKind = { kind: string; defaultUrl: string };
/** What of the hourly allowance of the forge is spent, and how much of it may be. */
export type Quota = {
  graphql: { used: number; limit: number };
  rest: { used: number; limit: number };
  resetAt: number;
};

const ownerKind = z.enum(['user', 'org']);
export type OwnerKind = z.infer<typeof ownerKind>;

const ownerMode = z.enum(['all', 'involved', 'manual']);
export type OwnerMode = z.infer<typeof ownerMode>;

const repoChoice = z.strictObject({
  follow: z.enum(['auto', 'full', 'mine', 'hidden']), // `auto`: as the mode of its owner says
  pinned: z.boolean(),
  // `auto`: that of its owner. `none`: in no space. Otherwise the id of one.
  space: z.string().regex(/^(auto|none|[1-9]\d{0,15})$/),
});
export type RepoChoice = z.infer<typeof repoChoice>;

// No query nor fragment: paths are added to it, and a secret left there would follow them.
const address = z
  .string()
  .refine((value) => webAddress(value) !== null && !/[?#]/.test(value))
  // One spelling for each forge, without a final slash: paths are appended to it.
  .transform((value) => new URL(value).href.replace(/\/+$/, ''));
const name = z.string().trim().min(1).max(60);
// Printable ASCII: what an HTTP header can carry. A pasted line break or invisible space would fail
// only once sent, in an error that could quote the token.
const token = z.string().regex(/^[!-~]{1,500}$/);
const everyMinutes = z.int().min(5).max(60);
// It is written into searches (`user:<login>`) and into addresses: nothing that could change either.
// `_` is in the logins of enterprise accounts, `.` in those of Forgejo.
export const login = z.string().regex(/^[A-Za-z0-9][\w.-]{0,99}$/);
const owners = z
  .array(z.strictObject({ login, mode: ownerMode }))
  .refine((list) => new Set(list.map((o) => o.login.toLowerCase())).size === list.length);

/** Asked for by the form of a new source, before there is one. */
export const newTokenUrlQuery = z
  .strictObject({
    baseUrl: address,
    name,
    owner: login.optional(),
    ownerKind: ownerKind.optional(),
  })
  .refine((query) => (query.owner === undefined) === (query.ownerKind === undefined));
export type NewTokenUrl = { url: string | null }; // null when the forge has no page that creates one
export const sourceTestBody = z.strictObject({
  kind: z.string().min(1), // the server knows which kinds it has
  baseUrl: address,
  token,
});
export const sourceAddBody = z.strictObject({
  ...sourceTestBody.shape,
  name,
  publicUrl: address,
  owners,
  everyMinutes,
});
// Never `baseUrl`: the stored token would be sent to the new address.
export const sourcePatchBody = z
  .strictObject({
    name,
    publicUrl: address,
    everyMinutes,
    warnDays: z.int().min(1).max(90),
    paused: z.boolean(),
    owners,
  })
  .exactPartial();
export const sourceTokenBody = z.strictObject({ token });
export const repoChoiceBody = repoChoice.exactPartial();

/** A source as the interface knows it: everything but its token. */
export type SourceView = SourceStatus & {
  baseUrl: string;
  publicUrl: string; // for the links, when the forge is reached by another address
  everyMinutes: number;
  warnDays: number;
  me: string | null; // the account of the token, once the forge has said
  rights: TokenRights | null; // null until then
  quota: Quota | null;
  owners: { login: string; kind: OwnerKind; mode: OwnerMode }[];
  newTokenUrl: string | null; // null when the forge has no page that creates one
};

export type SourceTest =
  | {
      login: string;
      rights: TokenRights;
      expiresAt: number | null;
      owners: { login: string; kind: OwnerKind; repos: number; taken: boolean }[];
    }
  | { problem: NonNullable<SourceStatus['problem']> };

/** One finished collection of a source: what it read and asked, not what is stored. */
export type CycleRow = {
  startedAt: number;
  endedAt: number;
  problem: SourceStatus['problem']; // null: it went well
  repos: number; // listed by the forge
  items: number; // stored by this collection
  graphql: number; // calls, like the next two
  rest: number;
  searches: number;
};

export type RepoSetting = {
  id: string;
  sourceId: string;
  owner: string;
  name: string;
  archived: boolean;
  fork: boolean;
  readable: boolean;
  read: boolean; // false until everything in it has been read once
  follow: Repo['follow'] | null; // what the choice and the mode give today; null: not shown
  choice: RepoChoice;
};
