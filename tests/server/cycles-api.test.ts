import { expect, test } from 'vitest';
import type { CycleRow } from '../../src/shared/sources.ts';
import { startApi } from './api-harness.ts';

const line = (startedAt: number): CycleRow => ({
  ...{ startedAt, endedAt: startedAt + 1, problem: 'rate_limited' },
  ...{ repos: 1, items: 2, graphql: 3, rest: 4, searches: 5 },
});

test('gives the lines of one source, the most recent first, 200 at most', async () => {
  const api = await startApi();
  const one = await api.add();
  const other = await api.add({ name: 'Home', owners: [{ login: 'ann', mode: 'all' }] });
  api.stores.cycles.add(other.id, line(999));
  for (let n = 0; n <= 200; n++) api.stores.cycles.add(one.id, line(n));

  const { status, body } = await api.send<CycleRow[]>('GET', `/api/cycles?source=${one.id}`);
  expect(status).toBe(200);
  expect(body).toHaveLength(200);
  expect(body[0]).toEqual(line(200));
  expect(body.at(-1)).toEqual(line(1));
  expect(api.stores.cycles.of(other.id)).toEqual([line(999)]);
});

test('failure to trim rolls back the insertion too', async () => {
  const { add, stores, db } = await startApi();
  const { id } = await add();
  for (let n = 0; n < 200; n++) stores.cycles.add(id, line(n));
  const before = stores.cycles.of(id);
  db.exec("CREATE TRIGGER fail BEFORE DELETE ON cycles BEGIN SELECT RAISE(ABORT, 'full'); END");
  expect(() => stores.cycles.add(id, line(200))).toThrow('full');
  expect(stores.cycles.of(id)).toEqual(before);
});

test.each(['?source=9', '?source=', ''])(
  'a source that is not there is not found: "%s"',
  async (query) => {
    const api = await startApi();
    await api.add();
    const { status, body } = await api.send('GET', `/api/cycles${query}`);
    expect(status).toBe(404);
    expect(body).toEqual({ error: 'not_found' });
  }
);

test('asks to be signed in, like the rest', async () => {
  const api = await startApi({ signedIn: false });
  const { status } = await api.send('GET', '/api/cycles?source=1');
  expect(status).toBe(401);
});

test('the lines of a removed source go with it', async () => {
  const api = await startApi();
  const { id } = await api.add();
  api.stores.cycles.add(id, line(0));
  await api.send('DELETE', `/api/sources/${id}`);
  expect(api.stores.cycles.of(id)).toEqual([]);
});

test('a demonstration has no line to show', async () => {
  const api = await startApi({ demo: '1' });
  const [source] = api.stores.sources.all();
  const { status, body } = await api.send('GET', `/api/cycles?source=${source!.id}`);
  expect(status).toBe(200);
  expect(body).toEqual([]);
});
