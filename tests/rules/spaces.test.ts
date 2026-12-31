import { expect, test } from 'vitest';
import { spaceOf } from '../../src/rules/spaces.ts';

const SPACES = [
  { id: '1', owners: [{ host: 'forge.example', login: 'Acme' }] },
  { id: '2', owners: [{ host: 'other.example', login: 'ann' }] },
];
const acme = { host: 'forge.example', login: 'acme' };

test.each<[string, string, { host: string; login: string }, string | null]>([
  ['the space of its owner', 'auto', acme, '1'],
  ['however the forge writes the login', 'auto', { ...acme, login: 'ACME' }, '1'],
  ['not that of the same login on another forge', 'auto', { ...acme, host: 'other.example' }, null],
  ['none for an owner nobody assigned', 'auto', { ...acme, login: 'ann' }, null],
  ['what I chose for it, whatever its owner', '2', acme, '2'],
  ['none, if that is what I chose', 'none', acme, null],
  ['that of its owner, if the space I chose is gone', '7', acme, '1'],
])('a repository is in %s', (_, choice, owner, expected) => {
  expect(spaceOf(choice, owner, SPACES)).toBe(expected);
});
