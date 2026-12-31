import { beforeEach, describe, expect, onTestFinished, test } from 'vitest';
import { type Db, openDatabase } from '../../src/server/db/database.ts';
import { repoIdOf, type StoredItem } from '../../src/server/db/forge-data.ts';
import { createStores, type Stores } from '../../src/server/db/stores.ts';
import type { ForgeRepo } from '../../src/server/forges/connector.ts';

const NOW = Date.UTC(2026, 0, 15, 12);

let db: Db;
let stores: Stores;

const addSource = (baseUrl: string) =>
  stores.sources.add({
    kind: 'forge',
    name: 'Work',
    baseUrl,
    publicUrl: baseUrl,
    everyMinutes: 10,
    warnDays: 30,
    addedAt: NOW,
    owners: [],
    sealToken: () => new Uint8Array(1),
  });

const repo = (n: number, fields: Partial<ForgeRepo> = {}): ForgeRepo => ({
  forgeId: String(n),
  owner: { login: 'acme', kind: 'org' },
  name: `widget-${n}`,
  archived: false,
  fork: false,
  createdAt: NOW,
  canAdmin: true,
  canMerge: false,
  branch: { name: 'main', head: 'aaa', ci: 'success' },
  ...fields,
});

const item = (n: number, fields: Partial<StoredItem> = {}): StoredItem => {
  const repoId = fields.repoId ?? 'h/1';
  return {
    id: `${repoId}#${n}`,
    repoId,
    ref: `ref-${n}`,
    number: n,
    type: 'issue',
    title: 'Something to look at',
    author: { login: 'ann', bot: false },
    state: 'open',
    draft: false,
    createdAt: NOW,
    updatedAt: NOW,
    closedAt: null,
    assignedAt: null,
    reviewRequest: null,
    mentionedAt: null,
    mine: false,
    acts: [{ at: NOW, by: { login: 'ann', bot: false }, kind: 'open', knownAt: NOW }],
    pr: null,
    ...fields,
  };
};
const pull = (n: number, fields: Partial<StoredItem> = {}): StoredItem =>
  item(n, {
    type: 'pr',
    pr: {
      head: 'aaa',
      ci: { state: 'pending', at: NOW },
      conflictSince: NOW,
      changesRequestedAt: null,
      approvedAt: NOW,
      reviewRequired: true,
      reviewPending: false,
    },
    ...fields,
  });

const repoIds = () => stores.forge.repos().map((r) => r.id);
const itemIds = () => stores.forge.items().map((i) => i.id);
const markIds = () => stores.marks.all().map((m) => m.itemId);
const count = (table: string) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n;

beforeEach(() => {
  db = openDatabase(':memory:');
  onTestFinished(() => db.close());
  stores = createStores(db);
  addSource('https://h');
  stores.forge.saveRepos('1', [repo(1)]);
});

describe('repositories', () => {
  test('one comes back as the forge gave it, and has not been read', () => {
    const empty = repo(2, { branch: null, archived: true, fork: true });
    stores.forge.saveRepos('1', [repo(1), empty]);
    const unread = {
      sourceId: '1',
      listed: true,
      readAt: null,
      readable: true,
      defaultCi: null,
      choice: { follow: 'auto', pinned: false, space: 'auto' },
    };
    expect(stores.forge.repos()).toEqual([
      { ...repo(1), ...unread, id: 'h/1' },
      { ...empty, ...unread, id: 'h/2' },
    ]);
  });

  test('its id has the host of the source, in lower case and with its port', () => {
    addSource('https://Forge.EXAMPLE:8443/sub');
    stores.forge.saveRepos('2', [repo(7)]);
    expect(repoIds()).toContain('forge.example:8443/7');
  });

  test('that id is the one anyone else can work out', () => {
    expect(repoIdOf('https://Forge.EXAMPLE:8443/sub', '7')).toBe('forge.example:8443/7');
  });

  test('a new list renames, adds, and removes with items and marks', () => {
    stores.forge.saveRepos('1', [repo(1), repo(2)]);
    stores.forge.saveItems([item(1), item(1, { repoId: 'h/2' })]);
    stores.marks.seen(['h/1#1', 'h/2#1'], NOW);
    stores.forge.saveRepos('1', [repo(2, { name: 'renamed' }), repo(3)]);
    expect(stores.forge.repos().map((r) => r.name)).toEqual(['renamed', 'widget-3']);
    expect(itemIds()).toEqual(['h/2#1']);
    expect(markIds()).toEqual(['h/2#1']);
  });

  test('a new list keeps what is known of a repository', () => {
    stores.forge.replaceItems('h/1', [item(1)], NOW);
    stores.forge.saveBranchCi('h/1', { state: 'success', at: NOW });
    stores.forge.setReadable('h/1', false);
    const before = stores.forge.repos();
    stores.forge.saveRepos('1', before);
    expect(stores.forge.repos()).toEqual(before);
  });

  test('one that another source lists changes hands, with its items', () => {
    addSource('https://h');
    stores.forge.saveItems([item(1)]);
    stores.marks.seen(['h/1#1'], NOW);
    stores.forge.saveRepos('2', [repo(1)]);
    stores.forge.saveRepos('1', []);
    expect(stores.forge.repos()).toMatchObject([{ id: 'h/1', sourceId: '2' }]);
    expect(itemIds()).toEqual(['h/1#1']);
    expect(markIds()).toEqual(['h/1#1']);
  });

  test('one that cannot be read says so, until it is read again', () => {
    const state = () => stores.forge.repos().map((r) => [r.readable, r.readAt]);
    stores.forge.setReadable('h/1', false);
    expect(state()).toEqual([[false, null]]);
    stores.forge.replaceItems('h/1', [], NOW);
    expect(state()).toEqual([[true, NOW]]);
    stores.forge.setReadable('h/1', false);
    stores.forge.setReadable('h/1', true);
    expect(state()).toEqual([[true, NOW]]);
  });

  test('the state of its branch says which commit it is about', () => {
    const { branch } = repo(1);
    stores.forge.saveBranchCi('h/1', { state: 'failure', at: NOW });
    stores.forge.saveRepos('1', [
      repo(1, { branch: { name: 'main', head: 'bbb', ci: 'pending' } }),
    ]);
    expect(stores.forge.repos()[0]?.defaultCi).toEqual({ state: 'failure', at: NOW, branch });
    stores.forge.saveRepos('1', [repo(1, { branch: null })]);
    stores.forge.saveBranchCi('h/1', { state: 'none', at: null });
    expect(stores.forge.repos()[0]?.defaultCi).toEqual({ state: 'none', at: null, branch: null });
  });
});

describe('repositories out of the list', () => {
  const outside = repo(9, { owner: { login: 'stranger', kind: 'user' } });

  beforeEach(() => {
    stores.forge.saveOutside('1', [outside]);
    stores.forge.saveItems([item(1, { repoId: 'h/9' }), item(2, { repoId: 'h/9' })]);
    stores.marks.seen(['h/9#1'], NOW);
  });

  test('a new list does not touch them', () => {
    stores.forge.saveRepos('1', []);
    expect(stores.forge.repos()).toMatchObject([{ ...outside, id: 'h/9', listed: false }]);
    expect(itemIds()).toEqual(['h/9#1', 'h/9#2']);
    expect(markIds()).toEqual(['h/9#1']);
  });

  test('once listed, one keeps its items and their marks', () => {
    stores.forge.saveRepos('1', [outside]);
    expect(stores.forge.repos()).toMatchObject([{ id: 'h/9', listed: true }]);
    expect(itemIds()).toEqual(['h/9#1', 'h/9#2']);
    expect(markIds()).toEqual(['h/9#1']);
  });

  test('they can be updated, but a listed one stays as it is', () => {
    const before = stores.forge.repos()[0];
    stores.forge.saveOutside('1', [{ ...outside, name: 'renamed' }, repo(1, { name: 'other' })]);
    expect(stores.forge.repos()).toMatchObject([before, { name: 'renamed', listed: false }]);
  });

  test.each<[string, (left: StoredItem[]) => void]>([
    [
      'forgetItems',
      (left) =>
        stores.forge.forgetItems(
          itemIds().filter((id) => id.startsWith('h/9') && !left.some((i) => i.id === id))
        ),
    ],
    ['replaceItems', (left) => stores.forge.replaceItems('h/9', left, NOW)],
    [
      'purge',
      (left) => {
        const closed = [1, 2]
          .map((n) => item(n, { repoId: 'h/9', state: 'closed', closedAt: NOW - 1 }))
          .filter((old) => !left.some((i) => i.id === old.id));
        stores.forge.saveItems(closed);
        stores.forge.purge(NOW);
      },
    ],
  ])('one leaves with its last item, by %s, and its choice stays', (_, leave) => {
    stores.forge.choose('h/9', { pinned: true });
    leave([item(1, { repoId: 'h/9' })]);
    expect(repoIds()).toEqual(['h/1', 'h/9']);
    leave([]);
    expect(repoIds()).toEqual(['h/1']);
    expect(markIds()).toEqual([]);
    stores.forge.saveOutside('1', [outside]);
    expect(stores.forge.repos()[1]?.choice).toEqual({
      follow: 'auto',
      pinned: true,
      space: 'auto',
    });
  });

  test('one in which a complete reading finds nothing leaves too', () => {
    stores.forge.saveOutside('1', [repo(8)]);
    stores.forge.replaceItems('h/8', [], NOW);
    expect(repoIds()).toEqual(['h/1', 'h/9']);
  });

  test('a listed one stays without items', () => {
    stores.forge.saveItems([item(1)]);
    stores.forge.forgetItems(['h/1#1']);
    expect(repoIds()).toContain('h/1');
  });
});

describe('items', () => {
  test('one comes back as it was saved, and the last one saved wins', () => {
    const first = pull(1, { mine: true, reviewRequest: { by: 'team', at: NOW } });
    const second = item(2, { state: 'closed', closedAt: NOW });
    stores.forge.saveItems([first, second]);
    expect(stores.forge.items()).toEqual([first, second]);
    const changed = pull(1, { title: 'Another title', updatedAt: NOW + 1, state: 'merged' });
    stores.forge.saveItems([changed]);
    expect(stores.forge.items()).toEqual([changed, second]);
  });

  test('a complete reading removes what is gone, with its mark', () => {
    stores.forge.replaceItems('h/1', [item(1), item(2)], 10);
    stores.marks.seen(['h/1#1', 'h/1#2'], 11);
    stores.forge.replaceItems('h/1', [item(2)], 20);
    expect(stores.forge.items().map((i) => i.id)).toEqual(['h/1#2']);
    expect(stores.marks.all().map((m) => m.itemId)).toEqual(['h/1#2']);
  });

  test('a complete reading leaves the other repositories alone', () => {
    stores.forge.saveRepos('1', [repo(1), repo(2)]);
    stores.forge.saveItems([item(1, { repoId: 'h/2' })]);
    stores.forge.replaceItems('h/1', [], NOW);
    expect(itemIds()).toEqual(['h/2#1']);
  });

  // It reads a repository, and does not know what the search for my items gives.
  test('a complete reading does not change which ones are mine', () => {
    stores.forge.saveItems([item(1, { mine: true }), item(2)]);
    const read = [item(1, { title: 'New' }), item(2, { mine: true }), item(3, { mine: true })];
    stores.forge.replaceItems('h/1', read, NOW);
    const items = stores.forge.items();
    expect(items.map((i) => [i.title === 'New', i.mine])).toEqual([
      [true, true],
      [false, false],
      [false, false],
    ]);
  });

  test('setMine changes those it names', () => {
    stores.forge.saveItems([item(1), item(2), item(3, { mine: true })]);
    stores.forge.setMine(['h/1#1', 'h/1#2'], true);
    stores.forge.setMine(['h/1#2'], false);
    expect(stores.forge.items().map((i) => i.mine)).toEqual([true, false, true]);
  });

  test('checks only change the commit, its state and the conflict', () => {
    const [first, second] = [pull(1), pull(2)];
    stores.forge.saveItems([first, second]);
    const check = {
      head: 'bbb',
      ci: { state: 'failure', at: NOW + 1 },
      conflictSince: null,
    } as const;
    stores.forge.saveChecks([{ id: 'h/1#1', ...check }]);
    expect(stores.forge.items()).toEqual([{ ...first, pr: { ...first.pr, ...check } }, second]);
  });

  test('forgetItems removes them, with their marks', () => {
    stores.forge.saveItems([item(1), item(2)]);
    stores.marks.seen(['h/1#1', 'h/1#2'], NOW);
    stores.forge.forgetItems(['h/1#1']);
    expect(itemIds()).toEqual(['h/1#2']);
    expect(markIds()).toEqual(['h/1#2']);
  });

  test('purge removes what was closed before, with its marks', () => {
    const closed = { state: 'closed', closedAt: NOW - 1 } as const;
    stores.forge.saveItems([
      item(1, closed),
      item(2, { ...closed, state: 'merged' }),
      item(3, { ...closed, closedAt: NOW }),
      item(4, { ...closed, state: 'open' }), // opened again
      item(5, { ...closed, closedAt: null, updatedAt: NOW - 1 }), // the forge did not say when
      item(6, { updatedAt: NOW - 1 }),
    ]);
    stores.marks.seen(['h/1#1', 'h/1#3'], NOW);
    stores.forge.purge(NOW);
    expect(itemIds()).toEqual(['h/1#3', 'h/1#4', 'h/1#6']);
    expect(markIds()).toEqual(['h/1#3']);
  });

  // The trigger stands for whatever may fail halfway: a full disk, for example.
  test('a complete reading is all or nothing', () => {
    stores.forge.replaceItems('h/1', [item(1)], NOW);
    stores.marks.seen(['h/1#1'], NOW);
    const before = [stores.forge.repos(), stores.forge.items(), stores.marks.all()];
    db.exec(`CREATE TRIGGER fail BEFORE INSERT ON items WHEN NEW.id = 'h/1#3'
             BEGIN SELECT RAISE(ABORT, 'halfway'); END`);
    expect(() => stores.forge.replaceItems('h/1', [item(2), item(3)], NOW + 1)).toThrow('halfway');
    expect([stores.forge.repos(), stores.forge.items(), stores.marks.all()]).toEqual(before);
  });
});

describe('choices', () => {
  const readAt = () => stores.forge.repos()[0]!.readAt;

  test('what is shown again is read in full again, and keeps what it had', () => {
    stores.forge.replaceItems('h/1', [item(1)], NOW);
    stores.forge.choose('h/1', { follow: 'hidden' });
    expect(readAt()).toBe(NOW);
    stores.forge.choose('h/1', { follow: 'auto' });
    expect(readAt()).toBeNull();
    expect(itemIds()).toEqual(['h/1#1']);
  });

  test('a choice that shows nothing again forgets no reading', () => {
    stores.forge.replaceItems('h/1', [], NOW);
    stores.forge.choose('h/1', { pinned: true });
    stores.forge.choose('h/1', { space: 'none' });
    stores.forge.choose('h/1', { follow: 'mine' });
    stores.forge.choose('h/1', { follow: 'hidden' });
    stores.forge.choose('h/1', { pinned: false });
    stores.forge.replaceChoices(stores.forge.choices());
    expect(readAt()).toBe(NOW);
  });

  test.each([
    ['says nothing of it', []],
    ['follows it', [{ id: 'h/1', follow: 'full' as const, pinned: false, space: 'auto' }]],
  ])('imported choices show a hidden one again when the file %s', (_, choices) => {
    stores.forge.replaceItems('h/1', [], NOW);
    stores.forge.choose('h/1', { follow: 'hidden' });
    stores.forge.replaceChoices(choices);
    expect(readAt()).toBeNull();
  });

  test('my choice for a repository outlives the repository', () => {
    stores.forge.choose('h/1', { follow: 'hidden' });
    stores.forge.saveRepos('1', []);
    stores.forge.saveRepos('1', [repo(1)]);
    expect(stores.forge.repos()[0]?.choice.follow).toBe('hidden');
  });

  test('one changes what it names, and can be taken back', () => {
    const choice = () => stores.forge.repos()[0]?.choice;
    stores.forge.choose('h/1', { pinned: true });
    stores.forge.choose('h/1', { follow: 'mine' });
    expect(choice()).toEqual({ follow: 'mine', pinned: true, space: 'auto' });
    stores.forge.choose('h/1', { follow: 'auto', pinned: false });
    expect(choice()).toEqual({ follow: 'auto', pinned: false, space: 'auto' });
  });

  test('the space outlives a change of the rest, and the rest one of the space', () => {
    const choice = () => stores.forge.repos()[0]?.choice;
    stores.forge.choose('h/1', { space: '3' });
    stores.forge.choose('h/1', { follow: 'mine' });
    stores.forge.choose('h/1', { pinned: true });
    expect(choice()).toEqual({ follow: 'mine', pinned: true, space: '3' });
    stores.forge.choose('h/1', { space: 'none' });
    expect(choice()).toEqual({ follow: 'mine', pinned: true, space: 'none' });
  });
});

test('removing a source removes all it brought', () => {
  stores.sources.update('1', { owners: [{ login: 'acme', kind: 'org', mode: 'all' }] });
  stores.forge.saveOutside('1', [repo(9)]);
  stores.forge.saveItems([item(1), item(1, { repoId: 'h/9' })]);
  stores.marks.seen(['h/1#1', 'h/9#1'], NOW);
  stores.forge.choose('h/1', { pinned: true });
  stores.sources.remove('1');
  for (const table of ['sources', 'owners', 'repos', 'items', 'marks']) {
    expect(count(table), table).toBe(0);
  }
  expect(count('repo_choices')).toBe(1);
});

test('the database refuses what belongs to nothing', () => {
  expect(() => stores.forge.saveItems([item(1, { repoId: 'h/404' })])).toThrow(/FOREIGN KEY/);
  expect(() =>
    db.prepare("INSERT INTO repos (id, source_id, listed, data) VALUES ('h/2', 404, 1, '{}')").run()
  ).toThrow(/FOREIGN KEY/);
  expect(() =>
    db
      .prepare(
        "INSERT INTO owners (host, login, source_id, kind, mode) VALUES ('h', 'bob', 404, 'user', 'all')"
      )
      .run()
  ).toThrow(/FOREIGN KEY/);
});

describe('version', () => {
  test.each<[string, () => void]>([
    ['saveRepos', () => stores.forge.saveRepos('1', [repo(1)])],
    ['saveOutside', () => stores.forge.saveOutside('1', [repo(2)])],
    ['setReadable', () => stores.forge.setReadable('h/1', false)],
    ['replaceItems', () => stores.forge.replaceItems('h/1', [], NOW)],
    ['saveItems', () => stores.forge.saveItems([item(1)])],
    ['setMine', () => stores.forge.setMine(['h/1#1'], true)],
    ['saveChecks', () => stores.forge.saveChecks([])],
    ['saveBranchCi', () => stores.forge.saveBranchCi('h/1', { state: 'none', at: null })],
    ['forgetItems', () => stores.forge.forgetItems([])],
    ['choose', () => stores.forge.choose('h/1', { pinned: true })],
    ['purge', () => stores.forge.purge(NOW)],
    ['removing a source', () => stores.sources.remove('1')],
  ])('grows with %s', (_, write) => {
    const before = stores.forge.version();
    write();
    expect(stores.forge.version()).toBeGreaterThan(before);
  });

  test('reading leaves it', () => {
    const before = stores.forge.version();
    stores.forge.repos();
    stores.forge.items();
    stores.sources.all();
    expect(stores.forge.version()).toBe(before);
  });
});
