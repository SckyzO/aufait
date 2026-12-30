import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import * as queries from '../../../src/server/forges/github/queries.ts';
import { createHttp } from '../../../src/server/forges/http.ts';
import { connectors } from '../../../src/server/forges/registry.ts';
import { startFakeForge } from '../../fake-forge/server.ts';
import { item, NOW, repo, run, TOKEN, user, world } from '../../fake-forge/world.ts';

const FORGES = new URL('../../../src/server/forges/', import.meta.url);

test('only one file calls the network', () => {
  const files = readdirSync(FORGES, { recursive: true, encoding: 'utf8' });
  const callers = files
    .filter((file) => file.endsWith('.ts'))
    .filter((file) =>
      /\bfetch\b|\bnode:(https?|http2|net|tls)\b|WebSocket/.test(
        readFileSync(new URL(file, FORGES), 'utf8')
      )
    );
  expect(callers).toEqual(['http.ts']);
});

test('every document is a query', () => {
  const documents = Object.values(queries).filter((value) => typeof value === 'string');
  expect(documents.length).toBeGreaterThan(4);
  for (const document of documents) {
    expect(document).toMatch(/^query \w+\(/);
    expect(document).not.toMatch(/mutation|subscription/i);
  }
});

test('nothing but readings reaches the forge', async () => {
  const forge = await startFakeForge(
    world({
      repos: [repo(1, { runs: [run('head-of-1', 'cancelled'), run('abc', 'cancelled')] })],
      items: [item(1, 1, 'issue'), item(1, 2, 'pr', { head: 'abc', author: user('ann') })],
    })
  );
  const http = createHttp({
    fetch,
    budget: { take: async () => {}, giveBack: () => {}, report: () => {} },
    signal: new AbortController().signal,
    now: () => NOW,
  });
  const connection = connectors.github!.connect({ baseUrl: forge.url, token: TOKEN }, http);
  await connection.identify();
  const [target] = await connection.repos();
  await connection.mine(0);
  await connection.changed(target!.owner, 0);
  await connection.items(['I_1_1']);
  await connection.everything(target!, 0);
  await connection.checks(['PR_1_2']);
  await connection.branchCi(target!, null);
  await forge.close();

  const kinds = forge.requests.map(({ method, path }) =>
    method === 'GET' ? 'GET' : `${method} ${path}`
  );
  expect([...new Set(kinds)].sort()).toEqual(['GET', 'POST /api/graphql']);
});
