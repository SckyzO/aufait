import { describe, expect, test } from 'vitest';
import { IDLE, type ItemRow } from '../../src/shared/api.ts';
import type { Mark, Repo } from '../../src/shared/model.ts';
import {
  bot,
  closed,
  D,
  type ItemFields,
  mine,
  NOW,
  OPT,
  PERSONAL,
  pull,
  viewOf,
  WORK,
  world,
} from './build.ts';

const W = 7 * D;
const RED = { state: 'failure', at: NOW - D } as const;

/** A ticket of the backlog that asks nothing of anyone. */
const quiet = (age = D, more: ItemFields = {}): ItemFields => ({
  createdAt: NOW - age,
  updatedAt: NOW - age,
  myLastAt: NOW - age,
  lastHuman: { at: NOW - age, byMe: true, kind: 'message' },
  ...more,
});
const todo = (age: number): ItemFields => ({ createdAt: NOW - age, assignedAt: NOW - age });
const involved = (more: ItemFields = {}): ItemFields => quiet(D, { involvesMe: true, ...more });
const hide = (itemId: string): Mark => ({
  itemId,
  snooze: null,
  seenAt: null,
  hiddenAt: NOW,
});
const titlesOf = (rows: ItemRow[]) => rows.map(({ title }) => title);
const namesOf = (rows: { name: string }[]) => rows.map(({ name }) => name);

describe('the stock of the past weeks', () => {
  const at = (opened: number, closedAt: number | null = null): ItemFields => ({
    createdAt: NOW - opened * W - D,
    ...(closedAt !== null && closed(NOW - closedAt * W - D, { createdAt: NOW - opened * W - D })),
  });
  const counts = (items: ItemFields[], marks: Mark[] = []) =>
    viewOf(world([{}, items]), { marks, weeks: 12 })
      .stock()
      .open.map(({ weeksAgo, count }) => [weeksAgo, count])
      .filter(([, count]) => count! > 0);

  test('a ticket counts from the week it was opened to the week before it was closed', () => {
    expect(counts([at(5, 2)])).toEqual([
      [5, 1],
      [4, 1],
      [3, 1],
    ]);
    expect(counts([at(2)])).toEqual([
      [2, 1],
      [1, 1],
      [0, 1],
    ]);
  });

  test('each past week opens exactly the tickets it counts, the oldest first', () => {
    const items = [at(5, 2), at(2), at(9), at(9, 4), bot(at(5)), at(5)];
    const view = viewOf(world([{}, items]), { marks: [hide('forge.example/0#5')], weeks: 12 });
    for (const { weeksAgo, count } of view.stock().open) {
      expect(view.select(`open:${weeksAgo}`).items).toHaveLength(count);
    }
    const { items: rows } = view.select('open:3');
    expect(titlesOf(rows)).toEqual(['0/2', '0/0']);
    expect(rows.map(({ since }) => since)).toEqual([NOW - 9 * W - D, NOW - 5 * W - D]);
    // Each row says where its ticket stands today, not where it stood then.
    expect(rows.map(({ state }) => state)).toEqual(['open', 'closed']);
  });

  test('a week before the period shown lists nothing, like what was opened or closed then', () => {
    const view = viewOf(world([{}, [at(30)]]), { weeks: 4 });
    expect(view.select('open:3').items).toHaveLength(1);
    expect(view.select('open:4').items).toEqual([]);
  });

  test('goes over the whole period, oldest first', () => {
    const { open } = viewOf(world(), { weeks: 4 }).stock();
    expect(open).toEqual([3, 2, 1, 0].map((weeksAgo) => ({ weeksAgo, count: 0 })));
  });

  test('a closure without a date never adds an open ticket to the overview', () => {
    const view = viewOf(world([{}, [at(5), at(4, 0), closed(NOW, { closedAt: null })]]));
    const { charts, boxes } = view.overview();
    expect(boxes.tickets.count).toBe(1);
    expect(charts.tickets.open.at(-1)).toBe(boxes.tickets.count);
    for (const { weeksAgo, count } of view.stock().open) {
      expect(charts.tickets.open.at(-1 - 7 * weeksAgo)).toBe(count);
    }
  });

  test('a hidden ticket, a robot and a repository elsewhere never counted', () => {
    const snapshot = world(
      [{}, [at(5, 2), bot(at(5))]],
      [{ follow: 'elsewhere' }, [{ ...at(5, 2), involvesMe: true }]]
    );
    const { open } = viewOf(snapshot, { marks: [hide('forge.example/0#0')] }).stock();
    expect(open.map(({ count }) => count)).toEqual(Array(12).fill(0));
  });
});

describe('the grid of the stock', () => {
  const many = (n: number) => Array.from({ length: n }, () => quiet());

  test('keeps the 8 repositories with the most tickets, the biggest first', () => {
    const snapshot = world(
      ...Array.from({ length: 10 }, (_, i): [object, ItemFields[]] => [{}, many(i + 1)]),
      [{ follow: 'elsewhere' }, many(20).map((item) => ({ ...item, involvesMe: true }))],
      [{}, []]
    );
    const { grid } = viewOf(snapshot).stock();
    expect(namesOf(grid)).toEqual([9, 8, 7, 6, 5, 4, 3, 2].map((i) => `repo-${i}`));
    expect(grid[0]).toEqual({
      repoId: 'forge.example/9',
      name: 'repo-9',
      counts: { lt_1w: 10, w1_4: 0, m1_3: 0, m3_6: 0, gt_6m: 0 },
    });
  });

  test('a cell lists the tickets of one repository and one age, the oldest first', () => {
    const items = [quiet(100 * D), quiet(D), quiet(120 * D), quiet(8 * D)];
    const view = viewOf(world([{}, items], [{}, [quiet(100 * D)]]));
    const { items: rows, repos } = view.select('cell:m3_6:forge.example/0');
    expect(titlesOf(rows)).toEqual(['0/2', '0/0']);
    expect(repos).toEqual([]);
    expect(rows.map(({ since }) => since)).toEqual([NOW - 120 * D, NOW - 100 * D]);
    expect(view.select('cell:gt_6m:forge.example/0').items).toEqual([]);
    expect(view.select('cell:m3_6:nowhere/1').items).toEqual([]);
  });

  test('the asleep tickets come with the 50 oldest', () => {
    const items = Array.from({ length: 60 }, (_, i) => quiet((200 + i) * D));
    const { asleep } = viewOf(world([{}, items])).stock();
    expect(asleep.count).toBe(60);
    expect(titlesOf(asleep.first)).toEqual(Array.from({ length: 50 }, (_, i) => `0/${59 - i}`));
  });

  test('a snoozed ticket leaves the list of the asleep ones, and stays in their number', () => {
    const items = Array.from({ length: 60 }, (_, i) => quiet((200 + i) * D));
    // The two oldest: until a date, and until the next activity, which leaves no date on the row.
    const marks = [59, 58].map((i): Mark => ({
      itemId: `forge.example/0#${i}`,
      snooze: { at: NOW, until: i === 59 ? NOW + D : null },
      seenAt: null,
      hiddenAt: null,
    }));
    const view = viewOf(world([{}, items]), { marks });
    const { asleep } = view.stock();
    expect(asleep.count).toBe(60);
    expect(titlesOf(asleep.first)).toEqual(Array.from({ length: 50 }, (_, i) => `0/${57 - i}`));
    expect(view.select('asleep').items).toHaveLength(60);
  });
});

describe('the robot updates', () => {
  const update = (
    state: 'success' | 'none' | 'failure' | 'pending' | 'unknown',
    conflict = false
  ) => bot({ pr: pull({ ci: { state, at: NOW }, conflictSince: conflict ? NOW - D : null }) });

  test('are ready, failed or waiting', () => {
    const snapshot = world([
      {},
      [
        update('success'),
        update('none'),
        update('failure'),
        update('failure', true),
        update('pending'),
        update('unknown'),
        update('success', true),
      ],
    ]);
    const view = viewOf(snapshot);
    const listed = (key: 'bots_ready' | 'bots_failed' | 'bots_waiting') =>
      titlesOf(view.select(key).items).sort();
    expect(listed('bots_ready')).toEqual(['0/0', '0/1']);
    expect(listed('bots_failed')).toEqual(['0/2', '0/3']);
    expect(listed('bots_waiting')).toEqual(['0/4', '0/5', '0/6']);

    const [line] = view.bots().repos;
    expect(line).toMatchObject({ repoId: 'forge.example/0', name: 'repo-0' });
    expect([line!.ready, line!.failed, line!.waiting].map((rows) => rows.length)).toEqual([
      2, 2, 3,
    ]);
  });

  test('come one line per repository, the failures first', () => {
    const snapshot = world(
      [{}, [update('success'), update('success')]],
      [{}, [update('failure')]],
      [{}, [update('pending')]],
      [{}, [quiet()]],
      [{ follow: 'mine' }, [bot({ involvesMe: true })]]
    );
    expect(namesOf(viewOf(snapshot).bots().repos)).toEqual(['repo-1', 'repo-0', 'repo-2']);
  });
});

describe('the page of the repositories', () => {
  const rowsOf = (...args: Parameters<typeof world>) => viewOf(world(...args)).repos().repos;

  test('a row says its source, how it is followed and what its CI is', () => {
    const rows = rowsOf(
      [{ defaultCi: RED }, []],
      [{ follow: 'mine', defaultCi: RED }, [involved()]],
      [{ readable: false, defaultCi: RED }, []],
      [{ readable: false }, []],
      [{ defaultCi: { state: 'pending', at: null } }, []]
    );
    expect(rows.map(({ sourceId, follow, ci }) => [sourceId, follow, ci])).toEqual([
      ['source', 'full', 'failure'],
      // The default branch of a repository followed for my items does not count.
      ['source', 'mine', 'unknown'],
      // What could not be read stays red, and is not shown as green.
      ['source', 'full', 'failure'],
      ['source', 'full', 'unknown'],
      ['source', 'full', 'pending'],
    ]);
  });

  test('the last activity is the latest update of a ticket of its stock', () => {
    const snapshot = world(
      [{}, [quiet(9 * D), closed(NOW - 3 * D), bot({ updatedAt: NOW }), quiet(D)]],
      [{}, [bot({ updatedAt: NOW })]],
      [{ follow: 'mine' }, [involved({ updatedAt: NOW - 5 * D }), quiet(D)]]
    );
    const marks = [hide('forge.example/0#3')];
    const { repos } = viewOf(snapshot, { marks }).repos();
    expect(repos.map(({ activeAt }) => activeAt)).toEqual([NOW - 3 * D, null, NOW - 5 * D]);
  });

  test('a repository elsewhere with a ticket that involves me is apart, and counts nowhere', () => {
    const snapshot = world(
      [{}, [quiet()]],
      [
        { follow: 'elsewhere' },
        [involved(todo(2 * D)), involved(), quiet(), bot({ involvesMe: true }), closed(NOW - D)],
      ],
      [{ follow: 'elsewhere' }, [closed(NOW - D, { involvesMe: true })]],
      [{ follow: 'elsewhere' }, [bot({ involvesMe: true })]],
      [{ follow: 'elsewhere' }, [involved()]]
    );
    const view = viewOf(snapshot, { marks: [hide('forge.example/4#0')] });
    const { repos, urgent, elsewhere } = view.repos();
    expect(namesOf(repos)).toEqual(['repo-0']);
    expect(urgent).toEqual(['forge.example/0']);
    expect(elsewhere).toMatchObject([{ name: 'repo-1', state: 'todo', open: 2, activeAt: null }]);
    expect(titlesOf(view.select('repo:forge.example/1').items)).toEqual(['1/0', '1/1']);

    const { boxes, idle, repos: onMap } = view.overview();
    expect(namesOf(onMap)).toEqual(['repo-0']);
    expect(boxes.tickets.count).toBe(1);
    expect(idle.reduce((total, { count }) => total + count, 0)).toBe(1);
    for (const bucket of IDLE) {
      expect(view.select(`cell:${bucket}:forge.example/1`).items).toEqual([]);
    }
  });

  test('the urgent ones go by state, then by the longest wait, without the calm ones', () => {
    const blocked = (since: number): ItemFields => ({
      ...mine,
      type: 'pr',
      pr: pull({ ci: { state: 'failure', at: NOW - since }, reviewPending: true }),
      // Neither is it "to do": someone else's pull request blocked by its CI.
      authorIsMe: false,
    });
    const snapshot = world(
      [{}, []],
      [{}, [quiet(2 * D)]],
      [{}, [blocked(D)]],
      [{ defaultCi: { state: 'failure', at: NOW - D } }, []],
      [{}, [todo(D)]],
      [{}, [quiet(9 * D)]],
      // An old quiet ticket does not make a new request the more urgent.
      [{}, [todo(2 * D), quiet(80 * D)]],
      [{}, [blocked(5 * D)]],
      [{ defaultCi: { state: 'failure', at: NOW - 4 * D } }, []],
      [{}, [todo(3 * D)]],
      [{}, [quiet(100 * D), quiet(95 * D)]]
    );
    const { urgent } = viewOf(snapshot).repos();
    expect(urgent.map((id) => id.split('/')[1])).toEqual(
      ['9', '6', '4'].concat(['8', '3'], ['10', '7', '2'], ['5', '1'])
    );
  });

  test('only what gives its state to a repository counts as its wait', () => {
    const update = (since: number) =>
      bot({ pr: pull({ ci: { state: 'failure', at: NOW - since } }) });
    // One quiet ticket alone is no reason to look: it takes two.
    const { urgent } = viewOf(
      world([{}, [update(D), quiet(100 * D)]], [{}, [update(2 * D)]])
    ).repos();
    expect(urgent).toEqual(['forge.example/1', 'forge.example/0']);
  });

  test('a space keeps its own repositories', () => {
    const snapshot = world(
      [{ spaceId: PERSONAL.id }, []],
      [{ spaceId: WORK.id, follow: 'elsewhere' }, [involved()]]
    );
    const page = viewOf(snapshot, { spaceId: WORK.id }).repos();
    expect(page.repos).toEqual([]);
    expect(namesOf(page.elsewhere)).toEqual(['repo-1']);
  });
});

test('the overview says the thresholds its texts name', () => {
  const options = { ...OPT, nudgeDays: 7, watchDays: 30, asleepDays: 60 };
  expect(viewOf(world(), { options }).overview().rules).toEqual({
    nudgeDays: 7,
    watchDays: 30,
    asleepDays: 60,
  });
});

describe('the search', () => {
  const titled = (title: string, more: ItemFields = {}): ItemFields => quiet(D, { title, ...more });
  const found = (text: string, ...args: Parameters<typeof world>) =>
    viewOf(world(...args)).search(text);
  const titles = (text: string, items: ItemFields[]) => titlesOf(found(text, [{}, items]).items);

  test.each(['', 'a', ' a ', '7', '#'])('"%s" is too short to find anything', (text) => {
    expect(found(text, [{ name: 'a7#' }, [titled('a # 7', { number: 7 })]])).toEqual({
      repos: [],
      items: [],
    });
  });

  test('takes no account of case or accents', () => {
    const items = [titled('Élan du CŒUR'), titled('something else')];
    expect(titles('ELAN', items)).toEqual(['Élan du CŒUR']);
    expect(titles('cœur', items)).toEqual(['Élan du CŒUR']);
    expect(namesOf(found('zoe', [{ name: 'Zoé-tools' }, []]).repos)).toEqual(['Zoé-tools']);
  });

  test.each([
    ['coeur', 'Un cœur'],
    ['cœur', 'Un coeur'],
    ['CŒUR', 'Un coeur'],
    ['aether', 'Le Æther'],
    ['æther', 'Le AETHER'],
  ])('"%s" finds "%s": a ligature is its two letters', (text, title) => {
    expect(titles(text, [titled(title)])).toEqual([title]);
  });

  test.each(['a+b(', '(a', '[[', '.*', '\\d+', '##'])('takes "%s" as it is written', (text) => {
    expect(titles(text, [titled(`before ${text} after`), titled('ab')])).toEqual([
      `before ${text} after`,
    ]);
  });

  test('a number finds the tickets that have it, and no other', () => {
    const items = [titled('first', { number: 12 }), titled('about 12', { number: 3 })];
    for (const text of ['12', '#12', ' #012 ']) expect(titles(text, items)).toEqual(['first']);
    expect(titles('#3', items)).toEqual(['about 12']);
  });

  test('a version range or inline code is not a ticket number', () => {
    const items = [titled('other', { number: 12 }), titled('Use `12` or ^12')];
    for (const text of ['^12', '`12`']) expect(titles(text, items)).toEqual(['Use `12` or ^12']);
  });

  test('a name and a number find one ticket', () => {
    const repos: Parameters<typeof world> = [
      [{ name: 'Widget' }, [titled('a', { number: 12 }), titled('b', { number: 1 })]],
      [{ name: 'widget-ui' }, [titled('c', { number: 12 })]],
    ];
    expect(titlesOf(found('widget#12', ...repos).items)).toEqual(['a']);
    expect(titlesOf(found('acme/WIDGET#12', ...repos).items)).toEqual(['a']);
    expect(found('widget#2', ...repos).items).toEqual([]);
  });

  test('repositories come by name, those that start with the text first, 8 at most', () => {
    const names = ['my-lab', 'lab-b', 'other', 'lab-a'];
    const repos = names.map((name): [object, ItemFields[]] => [{ name }, []]);
    expect(namesOf(found('lab', ...repos).repos)).toEqual(['lab-a', 'lab-b', 'my-lab']);
    expect(namesOf(found('acme/my', ...repos).repos)).toEqual(['my-lab']);
    const many = Array.from({ length: 10 }, (_, i): [object, ItemFields[]] => [
      { name: `lab-${i}` },
      [],
    ]);
    expect(found('lab', ...many).repos).toHaveLength(8);
  });

  test('hiding my only ticket elsewhere leaves nothing of it to find', () => {
    const snapshot = world([{ follow: 'elsewhere', name: 'Lab.js' }, [involved({ number: 12 })]]);
    const view = viewOf(snapshot, { marks: [hide('forge.example/0#0')] });
    for (const text of ['  ACME/lab.js ', 'lab.js#12', 'acme/LAB.js#012']) {
      expect(view.search(text)).toEqual({ repos: [], items: [] });
    }
    expect(viewOf(snapshot).search('acme/LAB.js#012').items).toHaveLength(1);
  });

  test('spaces inside a title and a pasted address are literal text', () => {
    const address = 'https://example.org/a+b?q=x&lang=fr#notes';
    const title = `À lire : ${address}`;
    for (const text of ['  a lire  ', address]) {
      expect(titles(text, [titled(title)])).toEqual([title]);
    }
  });

  test('tickets come open first, then the latest ones, 20 at most', () => {
    const items = [
      titled('closed lately', closed(NOW - D, { title: 'closed lately' })),
      quiet(5 * D, { title: 'open lately' }),
      quiet(9 * D, { title: 'open before lately' }),
    ];
    expect(titles('lately', items)).toEqual(['open lately', 'open before lately', 'closed lately']);
    const many = Array.from({ length: 30 }, () => titled('same'));
    expect(titles('same', many)).toHaveLength(20);
  });

  test('never gives a hidden ticket, nor what others do where only my items count', () => {
    const snapshot = world(
      [{}, [titled('update kept'), bot({ title: 'update of a robot' }), titled('update hidden')]],
      [
        { follow: 'mine' },
        [titled('update of mine', { involvesMe: true }), titled('update other')],
      ],
      [{ follow: 'elsewhere' }, [titled('update far', { involvesMe: true }), titled('update no')]]
    );
    const view = viewOf(snapshot, { marks: [hide('forge.example/0#2')] });
    expect(titlesOf(view.search('update').items).sort()).toEqual([
      'update far',
      'update kept',
      'update of a robot',
      'update of mine',
    ]);
  });

  test('stays in the space shown', () => {
    const snapshot = world(
      [{ name: 'lab-a', spaceId: PERSONAL.id }, [titled('lab notes')]],
      [{ name: 'lab-b', spaceId: WORK.id }, [titled('lab plan')]]
    );
    const { repos, items } = viewOf(snapshot, { spaceId: WORK.id }).search('lab');
    expect(namesOf(repos)).toEqual(['lab-b']);
    expect(titlesOf(items)).toEqual(['lab plan']);
  });
});

describe('the repository of a subset', () => {
  const snapshot = world(
    [{}, [quiet()]],
    [{ follow: 'elsewhere' }, [involved()]],
    // A search finds these, though no page lists them.
    [{ follow: 'elsewhere' }, []],
    [{ follow: 'mine' }, []],
    [{ spaceId: WORK.id }, [quiet()]]
  );
  const id = (n: number) => `forge.example/${n}`;

  test('is the line of the page, for a repository and for a cell, elsewhere too', () => {
    const view = viewOf(snapshot);
    const { repos, elsewhere } = view.repos();
    for (const row of [repos[0]!, elsewhere[0]!]) {
      expect(view.select(`repo:${row.id}`).repo).toEqual(row);
      expect(view.select(`cell:lt_1w:${row.id}`).repo).toEqual(row);
    }
  });

  test.each([2, 3])('is given for repo-%i, which no page lists', (n) => {
    const view = viewOf(snapshot);
    expect(view.select(`repo:${id(n)}`).repo).toMatchObject({ id: id(n), name: `repo-${n}` });
  });

  test('is none for a repository that is unknown, or of another space', () => {
    const view = viewOf(snapshot, { spaceId: WORK.id });
    for (const repo of ['nowhere/1', id(0)]) {
      expect(view.select(`repo:${repo}`).repo).toBeNull();
      expect(view.select(`cell:lt_1w:${repo}`).repo).toBeNull();
    }
  });

  test('is none for the other subsets', () => {
    const view = viewOf(snapshot);
    for (const key of ['tickets', 'idle:lt_1w', 'bots_ready', 'opened:0'] as const) {
      expect(view.select(key).repo).toBeNull();
    }
  });
});

describe('a pasted address', () => {
  const HOST = 'https://forge.example';
  const FORGE = { url: HOST, kind: 'forgejo', leftOut: [] as { path: string; hidden: boolean }[] };
  const at = (name: string, more: Partial<Repo> = {}): Partial<Repo> => ({
    name,
    url: `${HOST}/acme/${name}`,
    ...more,
  });
  const snapshot = world(
    [at('Widget'), [quiet(D, { number: 12, title: 'an issue' })]],
    [at('gadget'), [quiet(D, { number: 12, title: 'a pull request', type: 'pr', pr: pull() })]]
  );
  const search = (text: string, forges = [FORGE], more: Parameters<typeof viewOf>[1] = {}) =>
    viewOf(snapshot, more).search(text, forges);

  test.each([
    'https://forge.example/acme/Widget/issues/12',
    'http://forge.example/acme/Widget/issues/12',
    'forge.example/acme/Widget/issues/12',
    '  HTTPS://Forge.Example/ACME/widget/issues/12 ',
    'https://forge.example/acme/widget/pull/12',
    'https://forge.example/acme/widget/pulls/12',
    'https://forge.example/acme/widget/issues/012',
    'https://forge.example/acme/widget/pull/12/files',
    'https://forge.example/acme/widget/pull/12/commits/0a1b2c',
    'https://forge.example/acme/widget/issues/12?notification=x',
    'https://forge.example/acme/widget/issues/12#issuecomment-345',
    'https://forge.example/acme/widget/issues/12/',
  ])('"%s" finds that ticket, and nothing else', (text) => {
    const { repos, items, unfound } = search(text);
    expect(titlesOf(items)).toEqual(['an issue']);
    expect(repos).toEqual([]);
    expect(unfound).toBeUndefined();
  });

  test.each([
    'https://forge.example/acme/widget',
    'forge.example/ACME/WIDGET/',
    'https://forge.example/acme/widget/actions/runs/4',
    'https://forge.example/acme/widget/issues',
    'https://forge.example/acme/widget/tree/main#readme',
  ])('"%s" finds that repository', (text) => {
    const { repos, items } = search(text);
    expect(namesOf(repos)).toEqual(['Widget']);
    expect(items).toEqual([]);
  });

  test('the same owner and name on two forges stay apart', () => {
    const OTHER = 'https://other.example/git';
    const both = world(
      [at('widget'), [quiet(D, { number: 1, title: 'here' })]],
      [{ name: 'widget', url: `${OTHER}/acme/widget` }, [quiet(D, { number: 1, title: 'there' })]]
    );
    const forges = [FORGE, { url: OTHER, kind: 'forgejo', leftOut: [] }];
    const found = (text: string) => titlesOf(viewOf(both).search(text, forges).items);
    expect(found('forge.example/acme/widget/issues/1')).toEqual(['here']);
    expect(found('other.example/git/acme/widget/issues/1')).toEqual(['there']);
  });

  test.each([
    'https://elsewhere.example/acme/widget/issues/12',
    'https://forge.example.evil.example/acme/widget/issues/12',
    'https://forge.example/acme',
    'forge.example/acme/../issues/12',
    'see forge.example/acme/widget/issues/12',
    'ftp://forge.example/acme/widget/issues/12',
  ])('"%s" is not one: words of a title, as before', (text) => {
    const titled = world([at('widget'), [quiet(D, { number: 3, title: `about ${text}` })]]);
    const found = viewOf(titled).search(text, [FORGE]);
    expect(titlesOf(found.items)).toEqual([`about ${text}`]);
    expect(found.unfound).toBeUndefined();
  });

  const place = (fields: ItemFields, marks: Mark[] = []) => {
    const one = world([at('widget'), [{ ...fields, number: 5 }]]);
    const found = viewOf(one, { marks }).search('forge.example/acme/widget/issues/5', [FORGE]);
    expect(found.items).toHaveLength(1);
    return found.place;
  };
  const snoozed: Mark = {
    itemId: 'forge.example/0#0',
    snooze: { at: NOW, until: NOW + D },
    seenAt: null,
    hiddenAt: null,
  };

  test('says where the ticket stands', () => {
    expect(place(todo(D))).toBe('todo');
    expect(place(quiet(9 * D))).toBe('waiting');
    expect(place({ createdAt: NOW - D })).toBe('new');
    expect(place(todo(D), [snoozed])).toBe('snoozed');
    expect(place(todo(D), [hide('forge.example/0#0')])).toBe('hidden');
    expect(place({ lastHuman: null })).toBeNull();
    expect(place(closed(NOW - 9 * D), [hide('forge.example/0#0')])).toBe('hidden');
  });

  test('says that a robot opened a ticket, unless I hid it', () => {
    expect(place(bot())).toBe('bots');
    expect(place(bot(), [snoozed])).toBe('bots');
    expect(place(bot(), [hide('forge.example/0#0')])).toBe('hidden');
  });

  test('takes the address to clone for that of the repository', () => {
    for (const text of [
      'forge.example/acme/widget.git',
      'https://forge.example/acme/widget.GIT/',
    ]) {
      expect(namesOf(search(text).repos), text).toEqual(['Widget']);
    }
    expect(search('forge.example/acme/Nowhere.git').unfound).toMatchObject({
      name: 'acme/Nowhere',
      url: `${HOST}/acme/Nowhere`,
    });
  });

  test('finds a hidden ticket, which words and numbers still do not', () => {
    const marks = [hide('forge.example/0#0')];
    const url = 'forge.example/acme/widget/issues/12';
    expect(titlesOf(search(url, [FORGE], { marks }).items)).toEqual(['an issue']);
    for (const text of ['an issue', 'widget#12']) {
      expect(search(text, [FORGE], { marks }).items).toEqual([]);
    }
  });

  test('gives the row as its list has it', () => {
    const one = world([at('widget'), [{ ...todo(3 * D), number: 5 }]]);
    const view = viewOf(one);
    const [row] = view.search('forge.example/acme/widget/issues/5', [FORGE]).items;
    expect(row).toEqual(view.inbox().todo[0]);
  });

  test('says why a ticket is not there, with an address made again from its pieces', () => {
    const forge = {
      ...FORGE,
      leftOut: [
        { path: 'acme/Secret', hidden: true },
        { path: 'acme/attic', hidden: false },
      ],
    };
    const known = world([at('Widget'), []], [at('shut', { readable: false }), []]);
    const why = (text: string) => viewOf(known).search(text, [forge]);
    const pasted = (path: string) => `FORGE.example/acme/${path}/pull/7/files?x=1#y`;
    const cases = [
      ['secret', 'hidden_repo', 'Secret'],
      ['attic', 'unfollowed_repo', 'attic'],
      ['nowhere', 'unknown_repo', 'nowhere'],
      ['widget', 'unknown_ticket', 'Widget'],
      ['shut', 'unreadable_repo', 'shut'],
    ] as const;
    for (const [path, reason, name] of cases) {
      expect(why(pasted(path)), path).toEqual({
        repos: [],
        items: [],
        unfound: {
          why: reason,
          kind: 'forgejo',
          name: `acme/${name}#7`,
          url: `${HOST}/acme/${name}/issues/7`,
        },
      });
    }
    expect(why('forge.example/acme/secret').unfound).toEqual({
      why: 'hidden_repo',
      kind: 'forgejo',
      name: 'acme/Secret',
      url: `${HOST}/acme/Secret`,
    });
  });

  test('`item:` opens that one ticket, hidden or not, with its place', () => {
    const marks = [hide('forge.example/0#0')];
    const view = viewOf(snapshot, { marks });
    const shown = view.select('item:forge.example/0#0');
    expect(titlesOf(shown.items)).toEqual(['an issue']);
    expect(shown).toMatchObject({ place: 'hidden', repos: [], bots: [], repo: null });
    expect(view.select('item:forge.example/1#0').place).toBe('waiting');
    expect(view.select('item:forge.example/9#0').items).toEqual([]);
  });
});
