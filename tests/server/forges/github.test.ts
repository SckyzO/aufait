import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  ForgeError,
  type Connection,
  type ForgeRepo,
} from '../../../src/server/forges/connector.ts';
import { createHttp } from '../../../src/server/forges/http.ts';
import { connectors } from '../../../src/server/forges/registry.ts';
import { startFakeForge, type FakeForge } from '../../fake-forge/server.ts';
import {
  comment,
  commit,
  DAY,
  item,
  iso,
  NOW,
  repo,
  requested,
  review,
  run,
  TOKEN,
  token,
  user,
  world,
  type World,
} from '../../fake-forge/world.ts';

const github = connectors.github!;
const ANN = user('ann');
const BOB = user('bob');

type Limits = { signal?: AbortSignal; maxMegabytes?: number };
let forge: FakeForge;
let given: World;
let connection: Connection;

/** `bare`: the end of the calls that are answered without a header. */
function connect(
  as = TOKEN,
  bare?: string,
  { signal = new AbortController().signal, maxMegabytes }: Limits = {}
): Connection {
  const budget = { take: async () => {}, giveBack: () => {}, report: () => {} };
  const http = createHttp({ fetch, budget, signal, now: () => NOW, maxMegabytes });
  const get: typeof http.get = async (url, headers) => {
    const response = await http.get(url, headers);
    const isBare = bare !== undefined && new URL(url).pathname.endsWith(bare);
    return isBare ? { ...response, headers: new Headers() } : response;
  };
  return github.connect({ baseUrl: forge.url, token: as }, { ...http, get });
}
const paths = () => forge.requests.map(({ path }) => path.replace('/api/v3', ''));
const operations = (name: string) => forge.requests.filter((r) => r.operation === name).length;

async function problem(promise: Promise<unknown>) {
  const error = await promise.then(
    () => expect.fail('it did not fail'),
    (thrown: unknown) => thrown
  );
  if (!(error instanceof ForgeError)) throw error;
  expect(`${error.message} ${error.stack}`).not.toContain(TOKEN);
  expect(error.message).not.toMatch(/127\.0\.0\.1|acme|widget/);
  return error.problem;
}

beforeEach(async () => {
  given = world();
  forge = await startFakeForge(given);
  connection = connect();
});
afterEach(() => forge.close());

describe('addresses', () => {
  async function called(baseUrl: string) {
    const urls: string[] = [];
    const http = {
      get: async (url: string) => {
        urls.push(url);
        return { body: { login: 'ann' }, headers: new Headers() };
      },
      query: async (url: string) => {
        urls.push(url);
        return { body: { data: { nodes: [null] } }, headers: new Headers() };
      },
    };
    const opened = github.connect({ baseUrl, token: TOKEN }, http);
    await opened.identify();
    await opened.checks(['PR_1']).catch(() => {});
    return urls;
  }
  test('github.com has one of its own for its API', async () => {
    expect(github.defaultUrl).toBe('https://github.com');
    expect(await called('https://github.com')).toEqual([
      'https://api.github.com/user',
      'https://api.github.com/graphql',
    ]);
  });
  test('any other one is an Enterprise Server', async () => {
    expect(await called('https://code.example/git')).toEqual([
      'https://code.example/git/api/v3/user',
      'https://code.example/git/api/graphql',
    ]);
  });
});

describe('the page that creates a token', () => {
  test('for an organisation', () => {
    const url = new URL(
      github.newTokenUrl('https://github.com', 'aufait work', { login: 'acme', kind: 'org' })!
    );
    expect(url.origin + url.pathname).toBe(
      'https://github.com/settings/personal-access-tokens/new'
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      name: 'aufait work',
      target_name: 'acme',
      expires_in: '90',
      issues: 'read',
      pull_requests: 'read',
      actions: 'read',
      statuses: 'read',
    });
  });
  test('for me, with the forty characters GitHub takes', () => {
    const query = new URL(github.newTokenUrl('https://github.com', 'x'.repeat(60), null)!)
      .searchParams;
    expect(query.get('name')).toHaveLength(40);
    expect(query.get('expires_in')).toBe('365');
    expect(query.has('target_name')).toBe(false);
  });
});

describe('identify', () => {
  test('a fine-grained token does not tell its rights', async () => {
    expect(await connection.identify()).toEqual({
      login: 'ann',
      rights: 'unverifiable',
      expiresAt: Date.UTC(2026, 11, 31),
    });
  });
  test.each([
    ['repo, read:org', 'can_write'],
    ['read:org, read:user, user:email', 'read_only'],
    ['', 'read_only'],
  ])('a classic one does: %s', async (scopes, rights) => {
    given.tokens[TOKEN] = token({ scopes, expiresAt: null });
    expect(await connection.identify()).toEqual({ login: 'ann', rights, expiresAt: null });
  });
  test('an expiry with its time zone, and one that cannot be read', async () => {
    given.tokens[TOKEN] = token({ expiresAt: '2026-06-01 02:00:00 +0200' });
    expect((await connection.identify()).expiresAt).toBe(Date.UTC(2026, 5, 1));
    given.tokens[TOKEN] = token({ expiresAt: 'soon' });
    expect(await problem(connection.identify())).toBe('forge_error');
  });
  test('an expired or unknown token is refused', async () => {
    given.tokens[TOKEN] = token({ state: 'expired' });
    expect(await problem(connection.identify())).toBe('unauthorized');
    expect(await problem(connect('other').checks(['PR_1_1']))).toBe('unauthorized');
  });
});

describe('repos', () => {
  test('all of them, private ones included, with the state of their branch', async () => {
    given.repos = Array.from({ length: 205 }, (_, i) => repo(i + 1));
    given.repos[0] = repo(1, {
      owner: 'ann',
      ownerType: 'User',
      archived: true,
      fork: true,
      permission: 'READ',
      runs: [run('head-of-1', 'success')],
    });
    given.repos[1] = repo(2, { branch: null });
    given.repos.push(repo(900, { private: false, permission: null }));
    given.tokens[TOKEN] = token({ contents: true });
    const repos = await connection.repos();
    expect(repos).toHaveLength(205);
    expect(repos[0]).toEqual({
      forgeId: '1',
      owner: { login: 'ann', kind: 'user' },
      name: 'widget-1',
      archived: true,
      fork: true,
      createdAt: NOW - 400 * DAY,
      canAdmin: false,
      canMerge: false,
      branch: { name: 'main', head: 'head-of-1', ci: 'success' },
    });
    expect(repos[1]).toMatchObject({ branch: null, canAdmin: true, canMerge: true });
    expect(repos[204]).toMatchObject({ owner: { login: 'acme', kind: 'org' }, name: 'widget-205' });
    expect(paths().filter((path) => path.startsWith('/user/repos'))).toHaveLength(3);
    expect(operations('Branches')).toBe(3);
  });
  test('a token that waits for its approval reads none, without an error', async () => {
    given.repos = [repo(1)];
    given.tokens[TOKEN] = token({ state: 'pending' });
    expect(await connection.repos()).toEqual([]);
  });
  test('a page that fails gives nothing', async () => {
    given.repos = Array.from({ length: 101 }, (_, i) => repo(i + 1));
    given.fault = ({ path }) => (path.includes('page=2') ? 'down' : null);
    expect(await problem(connection.repos())).toBe('forge_error');
  });
});

describe('mine', () => {
  test('what is open whatever its age, and what changed since', async () => {
    given.repos = [repo(1)];
    const old = { createdAt: NOW - 300 * DAY, updatedAt: NOW - 200 * DAY };
    given.items = [
      item(1, 1, 'issue', { ...old, author: ANN }),
      item(1, 2, 'issue', { ...old, author: ANN, state: 'CLOSED', closedAt: old.updatedAt }),
      item(1, 3, 'issue', { state: 'CLOSED', assignees: ['ann'], updatedAt: NOW }),
      item(1, 4, 'issue'),
      item(1, 5, 'pr', { events: [comment(NOW, ANN)] }),
      item(1, 6, 'pr', { reviewers: [ANN] }),
      item(1, 7, 'pr', { reviewers: [{ __typename: 'Team' }], myTeam: true }),
      item(1, 8, 'pr', { reviewers: [ANN, null], myTeam: true }),
    ];
    const { items, teamReviews } = await connection.mine(NOW - DAY);
    expect(items.map(({ ref }) => ref).sort()).toEqual(
      ['I_1_1', 'I_1_3', 'PR_1_5', 'PR_1_6', 'PR_1_7', 'PR_1_8'].sort()
    );
    expect(items.find(({ ref }) => ref === 'I_1_1')?.updatedAt).toBe(old.updatedAt);
    expect([...teamReviews]).toEqual(['PR_1_7']);
    expect(forge.requests).toHaveLength(8);
  });

  test('more than a thousand open: read by period of creation', async () => {
    given.repos = [repo(1)];
    given.items = Array.from({ length: 2300 }, (_, i) =>
      item(1, i + 1, 'issue', { author: ANN, createdAt: NOW - 900 * DAY + i * 0.25 * DAY })
    );
    expect((await connection.mine(NOW)).items).toHaveLength(2300);
    expect(paths().some((path) => path.includes('created'))).toBe(true);
    expect(paths().some((path) => path.includes('page=11'))).toBe(false);
  });

  test('an incomplete search is a failure, not a short list', async () => {
    given.fault = () => 'incomplete';
    expect(await problem(connection.mine(NOW))).toBe('forge_error');
  });
});

describe('changed', () => {
  const ACME = { login: 'acme', kind: 'org' } as const;

  test('issues and pull requests of an owner, of all their pages', async () => {
    given.repos = [repo(1), repo(2, { owner: 'umbrella' })];
    given.items = [
      ...Array.from({ length: 150 }, (_, i) => item(1, i + 1, 'issue', { updatedAt: NOW - DAY })),
      item(1, 200, 'pr', { updatedAt: NOW - 2 * DAY }),
      item(1, 201, 'pr', { updatedAt: NOW - 3 * DAY }),
      item(2, 1, 'issue', { updatedAt: NOW }),
    ];
    const changed = await connection.changed(ACME, NOW - 2 * DAY);
    expect(changed).toHaveLength(151);
    expect(changed).toContainEqual({ ref: 'PR_1_200', updatedAt: NOW - 2 * DAY });
  });

  test('more than a thousand: read by period of change', async () => {
    given.repos = [repo(1)];
    const start = Date.now() - 100 * DAY;
    given.items = Array.from({ length: 1500 }, (_, i) =>
      item(1, i + 1, 'issue', { updatedAt: start + i * 0.06 * DAY })
    );
    expect(await connection.changed(ACME, start)).toHaveLength(1500);
    expect(paths().every((path) => !path.includes('created%3A'))).toBe(true);
  });

  test('a busy hour can be split below a day without losing the boundary second', async () => {
    given.repos = [repo(1)];
    const start = Math.floor(Date.now() / 1000) * 1000 - 3600_000;
    given.items = Array.from({ length: 1500 }, (_, i) =>
      item(1, i + 1, 'issue', { updatedAt: start + i * 2000 })
    );
    expect(await connection.changed(ACME, start)).toHaveLength(1500);
  });

  test('a repeated result after an update moves page two invalidates the search', async () => {
    given.repos = [repo(1)];
    given.items = Array.from({ length: 101 }, (_, i) =>
      item(1, i + 1, 'issue', { updatedAt: NOW - DAY - i * 1000 })
    );
    given.fault = ({ path }) => {
      if (path.includes('page=2')) given.items[100]!.updatedAt = NOW;
      return null;
    };
    expect(await problem(connection.changed(ACME, NOW - 2 * DAY))).toBe('forge_error');
  });

  test('more than a thousand within a second is a failure', async () => {
    given.repos = [repo(1)];
    given.items = Array.from({ length: 1001 }, (_, i) =>
      item(1, i + 1, 'issue', { updatedAt: NOW - DAY / 2 })
    );
    expect(await problem(connection.changed(ACME, NOW - 30 * DAY))).toBe('forge_error');
  });

  test('an owner the token does not see is a failure', async () => {
    given.repos = [repo(1)];
    given.tokens[TOKEN] = token({ state: 'pending' });
    expect(await problem(connection.changed(ACME, NOW))).toBe('forge_error');
  });
});

describe('items', () => {
  test('one by one, with their repository; null for what is gone', async () => {
    given.repos = [repo(1, { private: false, permission: null })];
    given.items = [
      item(1, 1, 'issue'),
      item(1, 2, 'pr', { head: 'abc', reviewDecision: 'APPROVED' }),
    ];
    const items = await connection.items(['I_1_1', 'I_1_9', 'PR_1_2', 'I_1_1']);
    expect([...items.keys()]).toEqual(['I_1_1', 'I_1_9', 'PR_1_2']);
    expect(items.get('I_1_9')).toBeNull();
    expect(items.get('I_1_1')).toMatchObject({
      ref: 'I_1_1',
      number: 1,
      type: 'issue',
      title: 'Something about 1',
      state: 'open',
      updatedAt: NOW - 10 * DAY,
      pr: null,
      repo: { forgeId: '1', name: 'widget-1', canAdmin: false, canMerge: false },
    });
    expect(items.get('PR_1_2')?.pr).toEqual({
      head: 'abc',
      ci: 'none',
      conflict: false,
      changesRequestedAt: null,
      approvedAt: null,
      reviewRequired: false,
      reviewPending: false,
    });
  });

  test('twenty-five at a time, and none for none', async () => {
    given.repos = [repo(1)];
    given.items = Array.from({ length: 60 }, (_, i) => item(1, i + 1, 'issue'));
    expect((await connection.items([])).size).toBe(0);
    expect(forge.requests).toHaveLength(0);
    expect((await connection.items(given.items.map((i) => `I_1_${i.number}`))).size).toBe(60);
    expect(operations('Items')).toBe(3);
  });

  test('all the events of a long discussion, up to my first words', async () => {
    given.repos = [repo(1)];
    const start = NOW - 10 * DAY;
    const others = Array.from({ length: 300 }, (_, i) => comment(start + (i + 2) * 1000, BOB));
    given.items = [item(1, 1, 'pr', { events: [comment(start + 1000, ANN), ...others] })];
    const read = (await connection.items(['PR_1_1'])).get('PR_1_1');
    expect(read?.acts).toHaveLength(302);
    expect(read?.acts[1]).toMatchObject({ at: start + 1000, by: { login: 'ann' } });
    expect(read?.acts.map(({ at }) => at)).toEqual(
      read?.acts.map(({ at }) => at).toSorted((a, b) => a - b)
    );
    expect(operations('OlderEvents')).toBe(3);
  });

  test('a deletion while reading older events invalidates the timeline', async () => {
    given.repos = [repo(1)];
    const events = Array.from({ length: 41 }, (_, i) => comment(NOW - DAY + i * 1000, BOB));
    given.items = [item(1, 1, 'issue', { events })];
    given.fault = ({ operation }) => {
      if (operation === 'OlderEvents') events.shift();
      return null;
    };
    expect(await problem(connection.items(['I_1_1']))).toBe('forge_error');
  });

  test('knows of my team without being told', async () => {
    given.repos = [repo(1)];
    given.items = [
      item(1, 1, 'pr', {
        reviewers: [null],
        myTeam: true,
        events: [requested(NOW - DAY, BOB, null)],
      }),
    ];
    const read = await connection.items(['PR_1_1']);
    expect(read.get('PR_1_1')?.reviewRequest).toEqual({ by: 'team', at: NOW - DAY });
  });

  test('one that is missing without a word is not said to be gone', async () => {
    const http = {
      get: () => expect.fail('nothing to get'),
      query: async () => ({ body: { data: { nodes: [null] } }, headers: new Headers() }),
    };
    const silent = github.connect({ baseUrl: forge.url, token: TOKEN }, http);
    expect(await problem(silent.checks(['PR_1_1']))).toBe('forge_error');
  });

  test('data with an error next to it is a failure', async () => {
    given.repos = [repo(1)];
    given.items = [item(1, 1, 'issue')];
    given.fault = ({ operation }) => (operation === 'Items' ? 'partial' : null);
    expect(await problem(connection.items(['I_1_1']))).toBe('forge_error');
  });
});

describe('everything', () => {
  test('a transfer out between pages cannot certify a short first reading', async () => {
    given.repos = [repo(1), repo(2)];
    given.items = Array.from({ length: 51 }, (_, i) => item(1, i + 1, 'issue'));
    const [target] = await connection.repos();
    given.fault = ({ operation }, { after }) => {
      if (operation === 'RepositoryIssues' && after) given.items[0]!.repo = 2;
      return null;
    };
    expect(await problem(connection.everything(target!, NOW))).toBe('forge_error');
  });

  test('all that is open, and what was closed since', async () => {
    given.repos = [repo(1), repo(2)];
    const recent = { state: 'CLOSED', updatedAt: NOW - DAY, closedAt: NOW - DAY } as const;
    given.items = [
      ...Array.from({ length: 60 }, (_, i) => item(1, i + 1, 'issue')),
      ...Array.from({ length: 30 }, (_, i) => item(1, i + 100, 'pr')),
      ...Array.from({ length: 30 }, (_, i) => item(1, i + 200, 'pr', recent)),
      item(1, 300, 'pr', { ...recent, state: 'MERGED' }),
      item(1, 301, 'issue', recent),
      item(1, 302, 'issue', { ...recent, closedAt: NOW - 300 * DAY }),
      item(1, 303, 'issue', { ...recent, updatedAt: NOW - 300 * DAY, closedAt: NOW - 300 * DAY }),
      item(2, 1, 'issue'),
    ];
    const [target] = await connection.repos();
    const items = await connection.everything(target!, NOW - 100 * DAY);
    expect(items.map(({ number }) => number).sort((a, b) => a - b)).toEqual([
      ...Array.from({ length: 60 }, (_, i) => i + 1),
      ...Array.from({ length: 30 }, (_, i) => i + 100),
      ...Array.from({ length: 30 }, (_, i) => i + 200),
      300,
      301,
    ]);
    expect(items.every((one) => one.repo === target)).toBe(true);
    expect(items.find(({ number }) => number === 300)?.state).toBe('merged');
  });

  test('stops reading what is closed once it is too old', async () => {
    given.repos = [repo(1)];
    given.items = Array.from({ length: 400 }, (_, i) => {
      const at = NOW - i * DAY;
      return item(1, i + 1, 'issue', { state: 'CLOSED', updatedAt: at, closedAt: at });
    });
    const [target] = await connection.repos();
    expect(await connection.everything(target!, NOW - 60 * DAY)).toHaveLength(61);
    expect(operations('RepositoryIssues')).toBe(3);
  });

  test('data with an error next to it is a failure', async () => {
    given.repos = [repo(1)];
    const [target] = await connection.repos();
    given.fault = ({ operation }) => (operation === 'RepositoryIssues' ? 'partial' : null);
    expect(await problem(connection.everything(target!, NOW))).toBe('forge_error');
  });

  test('a second page that fails gives nothing', async () => {
    given.repos = [repo(1)];
    given.items = Array.from({ length: 60 }, (_, i) => item(1, i + 1, 'issue'));
    const [target] = await connection.repos();
    given.fault = (_, variables) => (variables.after ? 'down' : null);
    expect(await problem(connection.everything(target!, NOW))).toBe('forge_error');
  });

  test('a repository that is gone, or whose name went to another', async () => {
    given.repos = [repo(1)];
    const [target] = await connection.repos();
    given.repos = [repo(2, { name: 'widget-1' })];
    expect(await problem(connection.everything(target!, NOW))).toBe('no_access');
    given.repos = [];
    expect(await problem(connection.everything(target!, NOW))).toBe('no_access');
  });
});

describe('checks', () => {
  const ciOf = async () => (await connection.checks(['PR_1_1']))[0]?.ci;
  beforeEach(() => {
    given.repos = [repo(1)];
    given.items = [item(1, 1, 'pr', { head: 'abc' })];
  });
  const change = (fields: object) => Object.assign(given.repos[0]!, fields);

  test('a hundred at a time, without those that are gone', async () => {
    given.items = Array.from({ length: 150 }, (_, i) => item(1, i + 1, 'pr'));
    Object.assign(given.items[0]!, { mergeable: 'CONFLICTING' });
    Object.assign(given.items[1]!, { mergeable: 'UNKNOWN' });
    const refs = given.items.map(({ number }) => `PR_1_${number}`);
    const checks = await connection.checks([...refs, 'PR_1_999']);
    expect(checks).toHaveLength(150);
    expect(checks.slice(0, 3)).toEqual([
      { ref: 'PR_1_1', head: 'head-1-1', ci: 'none', conflict: true },
      { ref: 'PR_1_2', head: 'head-1-2', ci: 'none', conflict: null },
      { ref: 'PR_1_3', head: 'head-1-3', ci: 'none', conflict: false },
    ]);
    expect(forge.requests).toHaveLength(2);
  });

  test('a success costs no other call', async () => {
    change({ runs: [run('abc', 'success')] });
    expect(await ciOf()).toBe('success');
    expect(forge.requests).toHaveLength(1);
  });
  test('a run that failed', async () => {
    change({ runs: [run('abc', 'cancelled'), run('abc', 'failure', { workflow: 2 })] });
    expect(await ciOf()).toBe('failure');
  });
  test('a cancelled run is no failure', async () => {
    change({ runs: [run('abc', 'cancelled')] });
    expect(await ciOf()).toBe('none');
    change({ runs: [run('abc', 'cancelled'), run('abc', 'success', { workflow: 2 })] });
    expect(await ciOf()).toBe('success');
  });
  test('unless a status failed next to it', async () => {
    change({
      runs: [run('abc', 'cancelled')],
      statuses: [{ sha: 'abc', state: 'failure' }],
    });
    expect(await ciOf()).toBe('failure');
  });
  test('a failure nothing explains is the one of another application', async () => {
    change({ failedChecks: ['abc'], runs: [run('abc', 'success')] });
    expect(await ciOf()).toBe('failure');
  });
  test('so is one that cannot be looked into', async () => {
    change({ runs: [run('abc', 'cancelled')], actions: 'refused' });
    expect(await ciOf()).toBe('failure');
  });
  test('but a forge that breaks down explains nothing', async () => {
    change({ runs: [run('abc', 'cancelled')] });
    given.fault = ({ path }) => (path.includes('/actions/') ? 'down' : null);
    expect(await problem(connection.checks(['PR_1_1']))).toBe('forge_error');
  });
  test('of a repository renamed since', async () => {
    given.tokens[TOKEN] = token({ contents: true });
    change({ runs: [run('abc', 'cancelled')], formerNames: ['acme/old'] });
    const [target] = await connection.repos();
    expect(await connection.branchCi({ ...target!, name: 'old' }, null)).toEqual({
      state: 'none',
      at: null,
    });
    expect(paths().some((path) => path.startsWith('/repositories/1/actions/runs'))).toBe(true);
  });
});

// Without the right to read the code, GraphQL refuses the branch and REST gives it: the same answers
// are expected of both.
describe.each([
  ['read in GraphQL', true],
  ['private, so read in REST', false],
])('the default branch, %s', (_, contents) => {
  const HEAD = 'head-of-1';
  beforeEach(() => {
    given.tokens[TOKEN] = token({ contents });
  });
  const branchCi = async (fields: object) => {
    given.repos = [repo(1, fields)];
    const [target] = await connection.repos();
    forge.requests.length = 0;
    const { state, at } = await connection.branchCi(target!, null);
    return { state, at };
  };

  test('empty, or without any CI', async () => {
    expect(await branchCi({ branch: null })).toEqual({ state: 'none', at: null });
    expect(forge.requests).toHaveLength(0);
    expect(await branchCi({})).toEqual({ state: 'none', at: null });
  });
  test('green, for one call or two', async () => {
    expect(await branchCi({ runs: [run(HEAD, 'success')] })).toEqual({
      state: 'success',
      at: null,
    });
    expect(forge.requests).toHaveLength(contents ? 1 : 2);
  });
  test('the last result of each workflow: red stays red on an older commit', async () => {
    const runs = [
      run(HEAD, 'success', { at: NOW }),
      run('old', 'failure', { at: NOW - 2 * DAY }),
      run(HEAD, 'cancelled', { workflow: 2, at: NOW }),
      run('old', 'failure', { workflow: 2, at: NOW - 3 * DAY }),
      run('old', 'failure', { workflow: 3, at: NOW - 5 * DAY }),
    ];
    expect(await branchCi({ runs })).toEqual({ state: 'failure', at: NOW - 3 * DAY });
  });
  test('red until the next result, even while it runs', async () => {
    const runs = [run(HEAD, null, { at: NOW }), run('old', 'failure', { at: NOW - DAY })];
    expect(await branchCi({ runs })).toEqual({ state: 'failure', at: NOW - DAY });
    expect(await branchCi({ runs: [run(HEAD, null)] })).toEqual({ state: 'pending', at: null });
  });
  test('a workflow too quiet for the first page', async () => {
    const busy = Array.from({ length: 120 }, (_, i) =>
      run(HEAD, 'success', { at: NOW - i * 1000 })
    );
    const quiet = run('old', 'failure', { workflow: 2, at: NOW - 30 * DAY });
    expect(await branchCi({ runs: [...busy, quiet] })).toEqual({
      state: 'failure',
      at: NOW - 30 * DAY,
    });
    const repaired = run('old', 'success', { workflow: 2, at: NOW - 29 * DAY });
    expect(await branchCi({ runs: [...busy, quiet, repaired] })).toMatchObject({
      state: 'success',
    });
  });

  test.each(['failure', 'timed_out'])('a quiet %s behind a page of failures', async (result) => {
    const busy = Array.from({ length: 101 }, (_, i) =>
      run(`old-${i}`, 'failure', { at: NOW - (i + 1) * 1000 })
    );
    const quiet = run('quiet', result, { workflow: 2, at: NOW - DAY });
    const runs = [run(HEAD, 'success', { at: NOW }), ...busy, quiet];
    expect(await branchCi({ runs })).toEqual({ state: 'failure', at: NOW - DAY });
  });

  test('a page of cancelled runs cannot hide the last completed repair', async () => {
    const busy = Array.from({ length: 101 }, (_, i) =>
      run(`old-${i}`, 'cancelled', { at: NOW - (i + 1) * 1000 })
    );
    const runs = [
      ...busy,
      run('fixed', 'success', { at: NOW - DAY }),
      run('broken', 'failure', { at: NOW - 2 * DAY }),
    ];
    expect(await branchCi({ runs })).toEqual({ state: 'success', at: null });
  });
  test('a deleted workflow, which nothing can turn green any more', async () => {
    const runs = [run(HEAD, 'success'), run('old', 'failure', { workflow: 2 })];
    expect(await branchCi({ runs, deletedWorkflows: [2] })).toEqual({ state: 'success', at: null });
  });
  test('the pull request of a fork, from a branch of the same name', async () => {
    const runs = [run('theirs', 'failure', { workflow: 2, event: 'pull_request' })];
    expect(await branchCi({ runs })).toEqual({ state: 'none', at: null });
  });
  test('another application than Actions', async () => {
    const failing = { statuses: [{ sha: HEAD, state: 'failure' }] };
    expect(await branchCi(failing)).toEqual({ state: 'failure', at: null });
    expect(await branchCi({ ...failing, actions: 'refused' })).toMatchObject({ state: 'failure' });
    const passing = { statuses: [{ sha: HEAD, state: 'success' }] };
    expect(await branchCi(passing)).toEqual({ state: 'success', at: null });
    expect(await branchCi({ ...passing, actions: 'refused' })).toMatchObject({ state: 'unknown' });
  });
});

describe('the default branch of a private repository', () => {
  const HEAD = 'head-of-1';
  let target: ForgeRepo;
  beforeEach(async () => {
    given.repos = [repo(1, { branch: { name: 'release/1.0', head: HEAD } })];
    given.repos[0]!.runs = [run(HEAD, 'success', { branch: 'release/1.0' })];
    [target] = (await connection.repos()) as [ForgeRepo];
    forge.requests.length = 0;
  });
  const answers = () => forge.requests.map(({ status }) => status);

  test('has the name that the list gives, and says that its commit is not known', () => {
    expect(target.branch).toEqual({ name: 'release/1.0', head: null, ci: 'unknown' });
    expect(target.branchUnavailable).toBeUndefined();
  });

  test('its last commit is told with its state', async () => {
    expect(await connection.branchCi(target, null)).toMatchObject({ state: 'success', head: HEAD });
  });

  test('what GitHub still refuses is unknown, and never none', async () => {
    const project = given.repos[0]!;
    project.commits = 'refused';
    expect((await connection.branchCi(target, null)).state).toBe('unknown');
    project.actions = 'refused';
    expect((await connection.branchCi(target, null)).state).toBe('unknown');
    project.commits = 'readable';
    project.runs = [];
    expect((await connection.branchCi(target, null)).state).toBe('unknown');
    // A failure that is read is one, whatever the rest says.
    Object.assign(project, { actions: 'readable', commits: 'refused' });
    project.runs = [run(HEAD, 'failure', { branch: 'release/1.0' })];
    expect((await connection.branchCi(target, null)).state).toBe('failure');
  });

  test('is read again for nothing as long as it has not changed', async () => {
    const before = await connection.branchCi(target, null);
    forge.requests.length = 0;
    expect(await connection.branchCi(target, before)).toEqual(before);
    expect(answers()).toEqual([304, 304]);
  });

  test.each(['/runs', '/status'])('is read whole without a tag for %s', async (end) => {
    connection = connect(TOKEN, end);
    const before = await connection.branchCi(target, null);
    given.repos[0]!.statuses = [{ sha: HEAD, state: 'failure' }];
    expect((await connection.branchCi(target, before)).state).toBe('failure');
    given.repos[0]!.statuses = [];
    given.repos[0]!.runs[0]!.conclusion = 'failure';
    expect(await connection.branchCi(target, before)).toMatchObject({ at: NOW - DAY });
  });

  test('a status, a run or a push is a change', async () => {
    const project = given.repos[0]!;
    let before = await connection.branchCi(target, null);
    const next = async () => (before = await connection.branchCi(target, before));
    project.statuses = [{ sha: HEAD, state: 'pending' }];
    expect(await next()).toMatchObject({ state: 'pending' });
    project.statuses = [];
    project.runs.push(run('old', 'failure', { branch: 'release/1.0', workflow: 2 }));
    expect(await next()).toMatchObject({ state: 'failure', at: NOW - DAY });
    forge.requests.length = 0;
    expect(await next()).toMatchObject({ state: 'failure', at: NOW - DAY });
    expect(answers()).toEqual([304]); // no status can make it any better
    project.runs.pop();
    project.branch!.head = 'next';
    expect(await next()).toMatchObject({ state: 'success', head: 'next' });
  });
});

describe('what the token may not read', () => {
  beforeEach(() => {
    given.tokens[TOKEN] = token({ contents: true });
    given.repos = [repo(1), repo(2)];
    given.items = [item(1, 1, 'pr'), item(1, 2, 'pr'), item(1, 3, 'issue')];
  });
  const REFS = ['PR_1_1', 'PR_1_2', 'I_1_3', 'I_1_9'];

  test('who is asked for a review: a team it cannot see', async () => {
    const asked = [requested(NOW - DAY, BOB, null)];
    Object.assign(given.items[0]!, { reviewers: [null], myTeam: true, events: asked });
    given.items[0]!.refused = ['reviewers'];
    const pull = (await connection.items(REFS)).get('PR_1_1');
    expect(pull?.reviewRequest).toEqual({ by: 'team', at: NOW - DAY });
    expect(pull?.pr?.reviewPending).toBe(true);
    const [target] = await connection.repos();
    expect(await connection.everything(target!, NOW)).toHaveLength(3);
  });

  test('a CI: unknown, which is not none', async () => {
    given.items[0]!.refused = ['rollup'];
    given.repos[0]!.refused = ['rollup'];
    const items = await connection.items(REFS);
    expect(items.get('PR_1_1')?.pr?.ci).toBe('unknown');
    expect(items.get('PR_1_2')?.pr?.ci).toBe('none');
    expect(items.get('PR_1_2')?.repo.branch).toMatchObject({ name: 'main', ci: 'unknown' });
    expect((await connection.checks(REFS.slice(0, 2))).map(({ ci }) => ci)).toEqual([
      'unknown',
      'none',
    ]);
    const repos = await connection.repos();
    expect(repos.map(({ branch }) => branch?.ci)).toEqual(['unknown', 'none']);
    const read = await connection.everything(repos[0]!, NOW);
    expect(read.find(({ number }) => number === 1)?.pr?.ci).toBe('unknown');
  });

  test('an item: absent, when null would say that it is gone', async () => {
    given.items[0]!.refused = ['item'];
    const items = await connection.items(REFS);
    expect([...items.keys()]).toEqual(['PR_1_2', 'I_1_3', 'I_1_9']);
    expect(items.get('I_1_9')).toBeNull();
    expect((await connection.checks(REFS.slice(0, 2))).map(({ ref }) => ref)).toEqual(['PR_1_2']);
  });

  test('the beginning of a discussion: the item too', async () => {
    given.items[0]!.events = Array.from({ length: 50 }, () => comment(NOW - DAY, BOB));
    given.items[0]!.refused = ['older events'];
    expect([...(await connection.items(REFS)).keys()]).toEqual(['PR_1_2', 'I_1_3', 'I_1_9']);
    const [target] = await connection.repos();
    expect(await problem(connection.everything(target!, NOW))).toBe('no_access');
  });

  test('a repository: kept, without its branch', async () => {
    given.repos[0]!.refused = ['repository'];
    const repos = await connection.repos();
    expect(repos.map(({ forgeId, branch }) => [forgeId, branch?.name])).toEqual([
      ['1', undefined],
      ['2', 'main'],
    ]);
  });

  test('the branch of a private repository: the item stays, and says that it is unknown', async () => {
    given.tokens[TOKEN] = token();
    given.repos.push(repo(3, { branch: null }));
    given.items.push(item(3, 1, 'issue'));
    const items = await connection.items([...REFS, 'I_3_1']);
    expect([...items.keys()]).toEqual([...REFS, 'I_3_1']);
    expect(items.get('I_1_3')?.repo).toMatchObject({ branch: null, branchUnavailable: true });
    const empty = items.get('I_3_1')?.repo;
    expect(empty?.branch).toBeNull();
    expect(empty?.branchUnavailable).toBeUndefined();
  });

  test('the commits of a private pull request: all the rest of its discussion stays', async () => {
    given.tokens[TOKEN] = token();
    const at = NOW - 5 * DAY;
    const events = Array.from({ length: 120 }, (_, i) =>
      i % 2 ? comment(at + i * 1000, BOB) : commit(at + i * 1000, 'bob')
    );
    given.items[0]!.state = 'MERGED';
    given.items[0]!.closedAt = NOW;
    given.items[0]!.events = events;
    const said = Array.from({ length: 60 }, () => 'message');
    const kinds = (acts?: { kind: string }[]) => acts?.map(({ kind }) => kind);
    const read = (await connection.items(REFS)).get('PR_1_1');
    expect(operations('OlderEvents')).toBe(1);
    expect(kinds(read?.acts)).toEqual(['open', ...said]);
    const [target] = await connection.repos();
    const all = await connection.everything(target!, NOW - DAY);
    expect(all).toHaveLength(3);
    expect(kinds(all.find(({ number }) => number === 1)?.acts)).toEqual(['open', ...said]);
  });

  describe('the commits of a private pull request that is open', () => {
    const at = NOW - DAY;
    const commits = () =>
      paths().filter((path) => path.startsWith('/repos/acme/widget-1/pulls/1/commits'));
    const said = (acts?: { by: { login: string }; kind: string }[]) =>
      acts?.map(({ by, kind }) => `${by.login} ${kind}`);
    beforeEach(() => {
      given.tokens[TOKEN] = token();
      Object.assign(given.items[0]!, { author: ANN, updatedAt: NOW });
      given.items[0]!.events = [
        commit(at, 'ann'),
        review(at + 1000, BOB, 'CHANGES_REQUESTED'),
        commit(at + 2000, 'bob'),
        commit(at + 3000, null),
      ];
    });
    const ALL = ['ann open', 'ann commit', 'bob review', 'bob commit', 'ann commit'];

    test('are read apart, one of an unknown address being of who opened it', async () => {
      const read = (await connection.items(REFS)).get('PR_1_1');
      expect(said(read?.acts)).toEqual(ALL);
      expect(read?.pr?.changesRequestedAt).toBe(at + 1000);
      expect(commits()).toHaveLength(1);
      const [target] = await connection.repos();
      const all = await connection.everything(target!, NOW);
      expect(said(all.find(({ number }) => number === 1)?.acts)).toEqual(ALL);
    });

    test('one whose date is none hides neither the others nor the other items', async () => {
      given.items[0]!.events.push(commit('10000-01-01T00:00:00Z', 'bob'));
      const read = await connection.items(REFS);
      expect([...read.keys()]).toEqual(REFS);
      expect(said(read.get('PR_1_1')?.acts)).toEqual(['ann open', 'bob commit', ...ALL.slice(1)]);
    });

    test('all their pages', async () => {
      given.items[0]!.events = Array.from({ length: 120 }, (_, i) => commit(at + i * 1000, 'bob'));
      expect((await connection.items(REFS)).get('PR_1_1')?.acts).toHaveLength(121);
      expect(commits()).toHaveLength(2);
    });

    test('are not worth a call once it is closed, nor when there is none', async () => {
      given.items[0]!.events = [review(at, BOB, 'APPROVED')];
      await connection.items(REFS);
      given.items[0]!.events = [commit(at, 'ann')];
      given.items[0]!.state = 'CLOSED';
      await connection.items(REFS);
      expect(commits()).toEqual([]);
    });

    test('refused there too, they are the only thing missing', async () => {
      given.repos[0]!.commits = 'refused';
      const read = (await connection.items(REFS)).get('PR_1_1');
      expect(said(read?.acts)).toEqual(['ann open', 'bob review']);
    });
  });

  test('something in a repository that is read in full: the repository', async () => {
    const [target] = await connection.repos();
    given.items[2]!.refused = ['item'];
    expect(await problem(connection.everything(target!, NOW))).toBe('no_access');
  });

  test('something it does not name: a failure', async () => {
    given.fault = () => 'forbidden';
    expect(await problem(connection.items(REFS.slice(0, 3)))).toBe('forge_error');
    expect(await problem(connection.checks(REFS.slice(0, 2)))).toBe('forge_error');
  });
});

describe('a query that GitHub cannot answer whole', () => {
  const numbers = (count: number) => Array.from({ length: count }, (_, i) => i + 1);
  const issues = (count: number) => numbers(count).map((number) => item(1, number, 'issue'));
  const refs = (count: number) => numbers(count).map((number) => `I_1_${number}`);
  /** A limit of a tenth of a megabyte, instead of thirty-two. */
  const narrow = () => connect(TOKEN, undefined, { maxMegabytes: 0.1 });
  const heavy = (kilobytes: number) => 'x'.repeat(kilobytes * 1024);
  /** The variables of each query of this name. */
  function asked(name: string) {
    const calls: Record<string, unknown>[] = [];
    given.fault = ({ operation }, variables) => {
      if (operation === name) calls.push(variables);
      return null;
    };
    return calls;
  }
  beforeEach(() => {
    given.repos = [repo(1)];
  });

  test('in the middle of a list: read in halves, and nothing is lost', async () => {
    given.items = issues(60);
    for (const at of [30, 31]) given.items[at]!.title = heavy(60);
    const calls = asked('Items');
    const read = await narrow().items(refs(60));
    expect([...read.keys()]).toEqual(refs(60));
    expect([...read.values()].every((one) => one !== null)).toBe(true);
    const sizes = calls.map(({ ids }) => (ids as string[]).length);
    // The two heavy ones are apart once the list is read six by six, and it stays so.
    expect(sizes).toEqual([25, 25, 12, 6, 6, 6, 6, 6, 5]);
  });

  test('in a page of a repository: the same page, at the same place, half as large', async () => {
    given.items = issues(120);
    for (const at of [61, 62]) given.items[at]!.title = heavy(60);
    const [target] = await connection.repos();
    const calls = asked('RepositoryIssues');
    const read = await narrow().everything(target!, NOW);
    expect(read.map(({ number }) => number)).toEqual(numbers(120));
    expect(calls.map(({ first, after }) => [first, after ?? null])).toEqual([
      [50, null],
      [50, '50'],
      [25, '50'],
      [12, '50'],
      [12, '62'],
      [12, '74'],
      [12, '86'],
      [12, '98'],
      [12, '110'],
      [50, null], // what is closed, which is read apart
    ]);
  });

  test('in the old events of a long discussion', async () => {
    const at = NOW - 5 * DAY;
    const events = [
      ...numbers(30).map((i) => review(at + i * 1000, BOB, 'COMMENTED', { body: heavy(10) })),
      ...numbers(40).map((i) => comment(at + (30 + i) * 1000, BOB)),
    ];
    given.items = [item(1, 1, 'pr', { events })];
    const calls = asked('OlderEvents');
    const read = (await narrow().items(['PR_1_1'])).get('PR_1_1');
    expect(read?.acts.map((act) => act.at).slice(1)).toEqual(numbers(70).map((i) => at + i * 1000));
    expect(calls.map(({ last }) => last)).toEqual([100, 50, 25, 12, 6, 6, 6, 6, 6]);
  });

  test.each(['down', 'gatewayTimeout', 'resourceLimit', 'gaveUp'] as const)(
    'once, then all is well: %s',
    async (fault) => {
      given.items = issues(30);
      let left = 1;
      given.fault = ({ operation }) => (operation === 'Items' && left-- > 0 ? fault : null);
      const read = await connection.items(refs(30));
      expect([...read.keys()]).toEqual(refs(30));
      // 25 that fail, then 12, 12 and 6.
      expect(operations('Items')).toBe(4);
    }
  );

  test('one alone that is still too heavy is a failure, which names the reading', async () => {
    given.items = issues(3);
    given.items[1]!.title = heavy(120);
    const reading = narrow().items(refs(3));
    await expect(reading).rejects.toThrow('Items: the answer is larger than 0.1 MB');
    expect(await problem(reading)).toBe('forge_error');
  });

  // What a real breakdown costs: a handful of calls, then the source says that it failed.
  test.each<[string, string, number, () => Promise<unknown>]>([
    ['a hundred states', 'Checks', 7, () => connection.checks(refs(150))],
    ['twenty-five items', 'Items', 5, () => connection.items(refs(150))],
    ['a single one', 'Items', 1, () => connection.items(refs(1))],
  ])('a breakdown costs few calls: %s', async (_, operation, calls, read) => {
    given.fault = (request) => (request.operation === operation ? 'down' : null);
    expect(await problem(read())).toBe('forge_error');
    expect(operations(operation)).toBe(calls);
  });

  test.each<[string, number]>([
    ['RepositoryIssues', 6],
    ['RepositoryPullRequests', 5],
  ])('a breakdown of %s costs %i calls', async (operation, calls) => {
    const [target] = await connection.repos();
    given.fault = (request) => (request.operation === operation ? 'down' : null);
    expect(await problem(connection.everything(target!, NOW))).toBe('forge_error');
    expect(operations(operation)).toBe(calls);
  });

  test('a breakdown of the old events costs seven calls', async () => {
    given.items = [
      item(1, 1, 'issue', { events: numbers(50).map((i) => comment(NOW - DAY + i, BOB)) }),
    ];
    given.fault = ({ operation }) => (operation === 'OlderEvents' ? 'down' : null);
    expect(await problem(connection.items(['I_1_1']))).toBe('forge_error');
    expect(operations('OlderEvents')).toBe(7);
  });

  test('a stop is heeded between two attempts', async () => {
    const stop = new AbortController();
    const stopped = new Error('stopped');
    given.items = issues(30);
    let attempts = 0;
    given.fault = ({ operation }) => {
      if (operation !== 'Items') return null;
      if (++attempts === 2) stop.abort(stopped);
      return 'down';
    };
    const stoppable = connect(TOKEN, undefined, { signal: stop.signal });
    await expect(stoppable.items(refs(30))).rejects.toBe(stopped);
    expect(operations('Items')).toBe(2);
  });

  test('when all goes well, a first reading asks no more than before', async () => {
    given.tokens[TOKEN] = token({ contents: true });
    given.items = [...issues(120), ...numbers(60).map((i) => item(1, 200 + i, 'pr'))];
    const [target] = await connection.repos();
    await connection.everything(target!, NOW);
    await connection.items(refs(120));
    await connection.checks(numbers(60).map((i) => `PR_1_${200 + i}`));
    const count = (name: string) => [name, operations(name)];
    expect(
      ['Branches', 'RepositoryIssues', 'RepositoryPullRequests', 'Items', 'Checks'].map(count)
    ).toEqual([
      ['Branches', 1],
      ['RepositoryIssues', 4], // three pages of fifty, and one for what is closed
      ['RepositoryPullRequests', 4],
      ['Items', 5],
      ['Checks', 1],
    ]);
  });
});

test('GitHub names things the same way in all its answers', async () => {
  given.repos = [repo(1)];
  given.items = [item(1, 1, 'issue', { author: ANN })];
  const { items } = await connection.mine(NOW);
  const [target] = await connection.repos();
  const [read] = await connection.everything(target!, NOW);
  expect(read?.ref).toBe('I_1_1');
  expect(items.map(({ ref }) => ref)).toEqual(['I_1_1']);
});

test('dates are asked for as GitHub reads them', async () => {
  given.repos = [repo(1)];
  await connection.changed({ login: 'acme', kind: 'org' }, NOW + 123);
  const q = new URL(paths()[0]!, 'http://x').searchParams.get('q');
  expect(q).toBe(`is:issue org:acme updated:>=${iso(NOW)}`);
});
