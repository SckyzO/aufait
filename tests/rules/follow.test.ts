import { describe, expect, test } from 'vitest';
import { followOf } from '../../src/rules/follow.ts';
import type { Repo } from '../../src/shared/model.ts';
import type { OwnerMode, RepoChoice } from '../../src/shared/sources.ts';

const ADDED = 1000;
const BY_DEFAULT = { forks: false, archived: false, newRepos: true };
const NO_NEW = { ...BY_DEFAULT, newRepos: false };

type Fields = { archived?: boolean; fork?: boolean; createdAt?: number; canAdmin?: boolean };
type Row = [
  name: string,
  mode: OwnerMode | null, // null: no source owns it
  repo: Fields,
  choice: RepoChoice['follow'],
  involved: boolean,
  expected: Repo['follow'] | null,
  settings?: typeof BY_DEFAULT,
];

const NORMAL: Fields = {};
const ARCHIVED: Fields = { archived: true };
const FORK: Fields = { fork: true };
const NEW: Fields = { createdAt: ADDED + 1 };
const OLD: Fields = { createdAt: ADDED - 1 };

const rows: Row[] = [
  ['no owner, involved', null, NORMAL, 'auto', true, 'elsewhere'],
  ['no owner, not involved', null, NORMAL, 'auto', false, null],
  ['no owner, forced full', null, NORMAL, 'full', false, 'full'],
  ['hidden', 'all', NORMAL, 'hidden', true, null],
  ['forced to my items', 'all', NORMAL, 'mine', true, 'mine'],
  ['forced to my items, none', 'all', NORMAL, 'mine', false, 'mine'],
  ['all', 'all', NORMAL, 'auto', false, 'full'],
  ['all, archived, involved', 'all', ARCHIVED, 'auto', true, 'elsewhere'],
  ['all, archived, not involved', 'all', ARCHIVED, 'auto', false, null],
  ['all, fork, involved', 'all', FORK, 'auto', true, 'elsewhere'],
  ['all, fork, not involved', 'all', FORK, 'auto', false, null],
  [
    'all, archived, wanted',
    'all',
    ARCHIVED,
    'auto',
    false,
    'full',
    { ...BY_DEFAULT, archived: true },
  ],
  ['all, fork, wanted', 'all', FORK, 'auto', false, 'full', { ...BY_DEFAULT, forks: true }],
  [
    'all, archived fork, only forks wanted',
    'all',
    { ...ARCHIVED, ...FORK },
    'auto',
    false,
    null,
    { ...BY_DEFAULT, forks: true },
  ],
  ['all, archived, forced full', 'all', ARCHIVED, 'full', false, 'full'],
  ['all, fork, forced to my items', 'all', FORK, 'mine', false, 'mine'],
  ['involved, new and mine to run', 'involved', NEW, 'auto', false, 'full'],
  ['involved, old, involved', 'involved', OLD, 'auto', true, 'mine'],
  ['involved, old, not involved', 'involved', OLD, 'auto', false, null],
  [
    'involved, created as the source was added',
    'involved',
    { createdAt: ADDED },
    'auto',
    false,
    null,
  ],
  ['involved, new, left to me, involved', 'involved', NEW, 'auto', true, 'mine', NO_NEW],
  ['involved, new, left to me, not involved', 'involved', NEW, 'auto', false, null, NO_NEW],
  ['all, new repositories left to me', 'all', NEW, 'auto', false, 'full', NO_NEW],
  ['involved, new, not mine to run', 'involved', { ...NEW, canAdmin: false }, 'auto', false, null],
  ['involved, new fork', 'involved', { ...NEW, ...FORK }, 'auto', false, null],
  ['involved, new fork, involved', 'involved', { ...NEW, ...FORK }, 'auto', true, 'mine'],
  [
    'involved, new fork, wanted',
    'involved',
    { ...NEW, ...FORK },
    'auto',
    false,
    'full',
    { ...BY_DEFAULT, forks: true },
  ],
  ['involved, new, archived since', 'involved', { ...NEW, ...ARCHIVED }, 'auto', false, null],
  ['by hand, involved', 'manual', NORMAL, 'auto', true, 'elsewhere'],
  ['by hand, not involved', 'manual', NORMAL, 'auto', false, null],
  ['by hand, ticked', 'manual', NORMAL, 'full', false, 'full'],
];

describe('followOf', () => {
  test.each(rows)('%s', (_, mode, fields, choice, involved, expected, settings = BY_DEFAULT) => {
    const repo = { archived: false, fork: false, createdAt: ADDED - 1, canAdmin: true, ...fields };
    const owner = mode === null ? null : { mode };
    expect(
      followOf(repo, owner, { follow: choice, pinned: false }, settings, ADDED, involved)
    ).toBe(expected);
  });
});
