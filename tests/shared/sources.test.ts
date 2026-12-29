import { describe, expect, test } from 'vitest';
import {
  newTokenUrlQuery,
  repoChoiceBody,
  sourceAddBody,
  sourcePatchBody,
  sourceTestBody,
  sourceTokenBody,
} from '../../src/shared/sources.ts';

const ADD = {
  kind: 'github',
  name: 'Work',
  baseUrl: 'https://forge.example.com',
  publicUrl: 'https://forge.example.com',
  token: 'tok_123',
  owners: [{ login: 'acme', mode: 'involved' }],
  everyMinutes: 10,
};
const TEST = { kind: ADD.kind, baseUrl: ADD.baseUrl, token: ADD.token };

describe('an address', () => {
  test.each<[string, string]>([
    ['https://forge.example.com', 'https://forge.example.com'],
    ['http://192.0.2.7:3000', 'http://192.0.2.7:3000'],
    ['https://example.com/forge/', 'https://example.com/forge'],
    ['HTTPS://Forge.Example.com:443/', 'https://forge.example.com'],
  ])('%s is kept as %s', (given, kept) => {
    expect(sourceTestBody.parse({ ...TEST, baseUrl: given }).baseUrl).toBe(kept);
  });

  test.each([
    ['not an address', 'forge.example.com'],
    ['of another scheme', 'ftp://forge.example.com'],
    ['a script', 'javascript:alert(1)'],
    ['with a user', 'https://me@forge.example.com'],
    ['with a password', 'https://me:secret@forge.example.com'],
    ['with a query', 'https://forge.example.com/?token=secret'],
    ['with an empty query', 'https://forge.example.com/?'],
    ['with a fragment', 'https://forge.example.com/#top'],
    ['empty', ''],
  ])('%s is refused, for the forge and for the links', (_, address) => {
    expect(sourceTestBody.safeParse({ ...TEST, baseUrl: address }).success).toBe(false);
    expect(sourceAddBody.safeParse({ ...ADD, publicUrl: address }).success).toBe(false);
    expect(sourcePatchBody.safeParse({ publicUrl: address }).success).toBe(false);
  });
});

describe('a name', () => {
  test.each(['a', 'x'.repeat(60)])('of %s is accepted', (name) =>
    expect(sourceAddBody.parse({ ...ADD, name }).name).toBe(name)
  );

  test.each([
    ['empty', ''],
    ['blank', '   '],
    ['too long', 'x'.repeat(61)],
  ])('that is %s is refused', (_, name) => {
    expect(sourceAddBody.safeParse({ ...ADD, name }).success).toBe(false);
    expect(sourcePatchBody.safeParse({ name }).success).toBe(false);
  });
});

describe('a token', () => {
  test.each(['t', 'x'.repeat(500), 'github_pat_11AB-cd.ef~'])('%s is accepted', (token) =>
    expect(sourceTokenBody.parse({ token }).token).toBe(token)
  );

  test.each([
    ['empty', ''],
    ['too long', 'x'.repeat(501)],
    ['with a space', 'tok 123'],
    ['with a space around it', ' tok123'],
    ['with a line break', 'tok\n123'],
    ['with a tab', 'tok\t123'],
    ['with a control character', 'tok\u0000123'],
    ['with an invisible space', 'tok\u200b123'],
    ['with a letter no header can carry', 'tok€123'],
  ])('%s is refused wherever it is sent', (_, token) => {
    expect(sourceTokenBody.safeParse({ token }).success).toBe(false);
    expect(sourceTestBody.safeParse({ ...TEST, token }).success).toBe(false);
    expect(sourceAddBody.safeParse({ ...ADD, token }).success).toBe(false);
  });

  test('is not repeated in the refusal', () => {
    const result = sourceTokenBody.safeParse({ token: 'secret with spaces' });
    expect(JSON.stringify(result.error)).not.toContain('secret');
  });
});

// It is written into searches and addresses.
describe('the login of an owner', () => {
  const QUERY = { baseUrl: ADD.baseUrl, name: ADD.name, ownerKind: 'org' };
  const added = (login: string) => ({ ...ADD, owners: [{ login, mode: 'all' }] });

  test.each(['a', '7even', 'acme-labs', 'jdoe_acme', 'acme.tools', 'x'.repeat(100)])(
    '%s is accepted',
    (login) => {
      expect(sourceAddBody.safeParse(added(login)).success).toBe(true);
      expect(newTokenUrlQuery.safeParse({ ...QUERY, owner: login }).success).toBe(true);
    }
  );

  test.each(['', 'a b', 'a/b', 'a:b', 'a"b', 'a?b', '-a', '.a', '_a', 'x'.repeat(101)])(
    '"%s" is refused',
    (login) => {
      expect(sourceAddBody.safeParse(added(login)).success).toBe(false);
      expect(sourcePatchBody.safeParse({ owners: added(login).owners }).success).toBe(false);
      expect(newTokenUrlQuery.safeParse({ ...QUERY, owner: login }).success).toBe(false);
    }
  );
});

describe('a new source', () => {
  test('is accepted', () => expect(sourceAddBody.parse(ADD)).toEqual(ADD));

  test.each<[string, object]>([
    ['without a kind', { kind: '' }],
    ['with a field it does not have', { warnDays: 3 }],
    ['read every 4 minutes', { everyMinutes: 4 }],
    ['read every 61 minutes', { everyMinutes: 61 }],
    ['read every 7.5 minutes', { everyMinutes: 7.5 }],
    ['with an unknown mode', { owners: [{ login: 'acme', mode: 'some' }] }],
    [
      'with the same owner twice',
      {
        owners: [
          { login: 'acme', mode: 'all' },
          { login: 'Acme', mode: 'manual' },
        ],
      },
    ],
  ])('%s is refused', (_, change) => {
    expect(sourceAddBody.safeParse({ ...ADD, ...change }).success).toBe(false);
  });

  test('a test of its token takes nothing else', () => {
    expect(sourceTestBody.parse(TEST)).toEqual(TEST);
    expect(sourceTestBody.safeParse(ADD).success).toBe(false);
  });
});

describe('a change to a source', () => {
  test.each<object>([
    {},
    { paused: true },
    { everyMinutes: 60, warnDays: 1 },
    { warnDays: 90, owners: [{ login: 'acme', mode: 'all' }] },
  ])('%o is accepted', (change) => expect(sourcePatchBody.parse(change)).toEqual(change));

  // Its token would leave with the next reading.
  test('of the address of the forge is refused', () =>
    expect(sourcePatchBody.safeParse({ baseUrl: 'https://other.example.com' }).success).toBe(
      false
    ));

  test.each<object>([
    { token: 'tok_123' },
    { kind: 'forgejo' },
    { warnDays: 0 },
    { warnDays: 91 },
    { paused: 'yes' },
  ])('%o is refused', (change) => expect(sourcePatchBody.safeParse(change).success).toBe(false));
});

describe('the request for the page that creates a token', () => {
  const QUERY = { baseUrl: ADD.baseUrl, name: ADD.name };

  test.each<object>([{}, { owner: 'acme', ownerKind: 'org' }])('with %o more is accepted', (more) =>
    expect(newTokenUrlQuery.parse({ ...QUERY, ...more })).toEqual({ ...QUERY, ...more })
  );

  test.each<[string, object]>([
    ['without an address', { baseUrl: undefined }],
    ['with a secret in the address', { baseUrl: 'https://forge.example.com/?token=secret' }],
    ['with a name that is too long', { name: 'x'.repeat(61) }],
    ['with an owner and no kind', { owner: 'acme' }],
    ['with a kind and no owner', { ownerKind: 'org' }],
    ['with an unknown kind', { owner: 'acme', ownerKind: 'team' }],
    ['with a token', { token: 'tok_123' }],
  ])('%s is refused', (_, change) => {
    expect(newTokenUrlQuery.safeParse({ ...QUERY, ...change }).success).toBe(false);
  });
});

describe('a choice for a repository', () => {
  test.each<object>([{}, { follow: 'hidden' }, { follow: 'auto', pinned: true }])(
    '%o is accepted',
    (choice) => expect(repoChoiceBody.parse(choice)).toEqual(choice)
  );

  test.each<object>([{ follow: 'elsewhere' }, { pinned: 'yes' }, { space: 'work' }])(
    '%o is refused',
    (choice) => expect(repoChoiceBody.safeParse(choice).success).toBe(false)
  );
});
