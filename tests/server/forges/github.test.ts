import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { ForgeError, type Connection } from '../../../src/server/forges/connector.ts';
import { createHttp } from '../../../src/server/forges/http.ts';
import { connectors } from '../../../src/server/forges/registry.ts';
import { startFakeForge, type FakeForge } from '../../fake-forge/server.ts';
import {
  comment,
  DAY,
  item,
  iso,
  NOW,
  repo,
  requested,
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

let forge: FakeForge;
let given: World;
let connection: Connection;

function connect(as = TOKEN): Connection {
  const budget = { take: async () => {}, report: () => {} };
  const { signal } = new AbortController();
  const http = createHttp({ fetch, budget, signal, now: () => NOW });
  return github.connect({ baseUrl: forge.url, token: as }, http);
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
    change({ runs: [run('abc', 'cancelled')], formerNames: ['acme/old'] });
    const [target] = await connection.repos();
    expect(await connection.branchCi({ ...target!, name: 'old' })).toEqual({
      state: 'none',
      at: null,
    });
    expect(paths().some((path) => path.startsWith('/repositories/1/actions/runs'))).toBe(true);
  });
});

describe('the default branch', () => {
  const HEAD = 'head-of-1';
  const branchCi = async (fields: object) => {
    given.repos = [repo(1, fields)];
    const [target] = await connection.repos();
    forge.requests.length = 0;
    return connection.branchCi(target!);
  };

  test('empty, or without any CI', async () => {
    expect(await branchCi({ branch: null })).toEqual({ state: 'none', at: null });
    expect(forge.requests).toHaveLength(0);
    expect(await branchCi({})).toEqual({ state: 'none', at: null });
  });
  test('green, for one call', async () => {
    expect(await branchCi({ runs: [run(HEAD, 'success')] })).toEqual({
      state: 'success',
      at: null,
    });
    expect(forge.requests).toHaveLength(1);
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
  });
});

describe('what the token may not read', () => {
  beforeEach(() => {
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
