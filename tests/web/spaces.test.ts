import { describe, expect, test } from 'vitest';
import type { SourceView } from '../../src/shared/sources.ts';
import type { SpaceSetting } from '../../src/shared/spaces.ts';
import { nameProblem, ownerRows, ownerSpace } from '../../src/web/spaces-api.ts';

const space = (id: string, name: string, owners: SpaceSetting['owners'] = []): SpaceSetting => ({
  id,
  name,
  repos: 0,
  owners,
});
const source = (baseUrl: string, ...logins: string[]) =>
  ({
    baseUrl,
    owners: logins.map((login) => ({ login, kind: 'org', mode: 'involved' })),
  }) as SourceView;

describe('the name of a space', () => {
  const spaces = [space('1', 'École'), space('2', 'Work')];
  test.each([
    ['', 'empty'],
    ['   ', 'empty'],
    ['école', 'taken'],
    ['  ÉCOLE ', 'taken'],
    // The same letters, with the accent apart.
    ['E\u0301cole', 'taken'],
    ['work', 'taken'],
    ['Home', null],
  ])('%j: %s', (name, problem) => {
    expect(nameProblem(name, spaces)).toBe(problem);
  });

  test('a space may change the case of its own name', () => {
    expect(nameProblem('WORK', spaces, '2')).toBeNull();
    expect(nameProblem('école', spaces, '2')).toBe('taken');
  });
});

describe('the owners to put in a space', () => {
  const sources = [source('https://github.com', 'globex', 'Acme')];
  const spaces = [
    space('1', 'Home', [{ host: 'github.com', login: 'acme' }]),
    space('2', 'Work', [{ host: 'forge.example:3000', login: 'initech' }]),
  ];

  test('those of the sources, and those placed whose source is gone', () => {
    expect(ownerRows(sources, spaces)).toEqual([
      { host: 'forge.example:3000', login: 'initech', spaceId: '2', sourced: false },
      { host: 'github.com', login: 'Acme', spaceId: '1', sourced: true },
      { host: 'github.com', login: 'globex', spaceId: null, sourced: true },
    ]);
  });

  test('a demonstration has two sources of one forge: each owner once', () => {
    const twice = [...sources, source('https://github.com', 'acme')];
    expect(ownerRows(twice, []).map(({ login }) => login)).toEqual(['Acme', 'globex']);
  });

  test('the space of an owner, whatever the case of its login, on its forge only', () => {
    expect(ownerSpace(spaces, 'https://github.com', 'ACME')?.name).toBe('Home');
    expect(ownerSpace(spaces, 'https://forge.example:3000', 'acme')).toBeUndefined();
    expect(ownerSpace(spaces, 'https://github.com', 'globex')).toBeUndefined();
  });
});
