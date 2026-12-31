import { QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { Router } from 'wouter';
import { DEFAULT_SETTINGS, type Settings } from '../../src/shared/settings.ts';
import type { RepoSetting, SourceView } from '../../src/shared/sources.ts';
import { applyRepoChoices, createClient, reposRefreshEvery } from '../../src/web/api.ts';
import { App } from '../../src/web/app.tsx';
import { createI18n } from '../../src/web/i18n/index.ts';
import { durationText, lateOptions } from '../../src/web/pages/settings/alerts.tsx';
import { ownerSentence, shownRepos } from '../../src/web/pages/settings/repos.tsx';

const repo = (name: string, fields: Partial<RepoSetting> = {}): RepoSetting => ({
  id: `github.com/${name}`,
  sourceId: '1',
  owner: 'acme',
  name,
  archived: false,
  fork: false,
  readable: true,
  read: true,
  follow: 'full',
  choice: { follow: 'auto', pinned: false, space: 'auto' },
  ...fields,
});
const chosen = (follow: RepoSetting['choice']['follow']) => ({
  choice: { follow, pinned: false, space: 'auto' },
});

// Intl puts no-break spaces inside numbers and before some French signs.
const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ');

describe('what a mode gives today', () => {
  type Of = Parameters<typeof ownerSentence>[1];
  const of: Of = { mode: 'all', settings: DEFAULT_SETTINGS.repos, reading: true };
  const sentence = (repos: RepoSetting[], fields: Partial<Of> = {}, lang: 'fr' | 'en' = 'en') =>
    plain(ownerSentence(repos, { ...of, ...fields }, createI18n(lang)));

  test.each([
    ['nothing known', [], 'No repository known yet.'],
    ['followed', [repo('a'), repo('b')], '2 repositories followed in full.'],
    [
      'for my items only, outside the list too',
      [repo('a', { follow: 'mine' }), repo('b', { follow: 'elsewhere' })],
      '0 repositories followed in full, 2 for your items only.',
    ],
    [
      'hidden, then left out with what they are',
      [
        repo('a', { follow: null, ...chosen('hidden') }),
        repo('b', { follow: null, archived: true }),
        repo('c', { follow: null, fork: true }),
        repo('d', { follow: null }),
      ],
      '0 repositories followed in full, 1 hidden, 3 not followed (1 archived, 1 fork).',
    ],
    [
      'being read, and unreadable',
      [repo('a', { read: false }), repo('b', { readable: false })],
      '2 repositories followed in full, 1 still being read, 1 unreadable.',
    ],
  ])('%s', (_, repos, expected) => expect(sentence(repos)).toBe(expected));

  test('in French', () => {
    const repos = [repo('a'), repo('b', { follow: null, archived: true })];
    expect(sentence(repos, {}, 'fr')).toBe('1 dépôt suivi en entier, 1 non suivi (1 archivé).');
  });

  const leftOut = [repo('a', { follow: null, archived: true, fork: true })];

  test('a repository left out is counted once, under what leaves it out', () => {
    const said = (settings: Settings['repos']) => sentence(leftOut, { settings });
    expect(said(DEFAULT_SETTINGS.repos)).toContain('1 not followed (1 archived).');
    expect(said({ ...DEFAULT_SETTINGS.repos, archived: true })).toContain('(1 fork).');
  });

  test.each(['involved', 'manual', null] as const)(
    'with the mode %s, the mode is why: no other reason is given',
    (mode) => expect(sentence(leftOut, { mode })).toContain('1 not followed.')
  );

  test('a source that does not collect does not say that it is reading', () => {
    const repos = [repo('a', { read: false })];
    expect(sentence(repos, { reading: false })).toContain('1 not read yet.');
  });

  test('what is read for my items only is never said to be still reading', () => {
    expect(sentence([repo('a', { follow: 'mine', read: false })])).not.toContain('read');
  });
});

describe('the repositories shown', () => {
  const all = [repo('widget'), repo('gadget', chosen('hidden')), repo('tool', chosen('full'))];
  const names = (name: string, exceptions: boolean, kept = new Set<string>()) =>
    shownRepos(all, { name, exceptions, kept }).map((one) => one.name);

  test.each([
    ['', false, ['widget', 'gadget', 'tool']],
    ['  GADG ', false, ['gadget']],
    ['acme/to', false, ['tool']],
    ['', true, ['gadget', 'tool']],
    ['widget', true, []],
  ])('name %j, exceptions only %s', (name, exceptions, expected) => {
    expect(names(name, exceptions)).toEqual(expected);
  });

  test('what was changed under the exceptions stays, unless its name is not sought', () => {
    const kept = new Set(['github.com/widget']);
    expect(names('', true, kept)).toEqual(['widget', 'gadget', 'tool']);
    expect(names('tool', true, kept)).toEqual(['tool']);
  });
});

test('a choice on its way is shown at once, on its repository only', () => {
  const [a, b] = [repo('a'), repo('b', chosen('mine'))];
  const shown = applyRepoChoices(
    [a!, b!],
    [
      { id: a!.id, change: { follow: 'hidden' } },
      { id: a!.id, change: { pinned: true } },
    ]
  );
  expect(shown[0]!.choice).toEqual({ follow: 'hidden', pinned: true, space: 'auto' });
  // The same object: its row is not drawn again.
  expect(shown[1]).toBe(b);
});

test.each([
  [[repo('a')], 60_000],
  [[repo('a', { follow: 'mine', read: false })], 60_000],
  [[repo('a', { read: false, readable: false })], 60_000],
  [[repo('a', { read: false })], 5_000],
])('read again more often while a repository is being read', (repos, every) => {
  expect(reposRefreshEvery(repos)).toBe(every);
});

test.each([
  [15, '15 minutes', '15 minutes'],
  [60, '1 heure', '1 hour'],
  [90, '90 minutes', '90 minutes'],
  [120, '2 heures', '2 hours'],
  [1440, '1 jour', '1 day'],
  [10_080, '7 jours', '7 days'],
])('%i minutes reads as a duration', (minutes, fr, en) => {
  expect(plain(durationText(minutes, createI18n('fr')))).toBe(fr);
  expect(durationText(minutes, createI18n('en'))).toBe(en);
});

test('a delay set elsewhere stays in the list, in its place', () => {
  expect(lateOptions(120)).toContain(10_080);
  expect(lateOptions(90).indexOf(90)).toBe(lateOptions(90).indexOf(60) + 1);
  expect(lateOptions(120)).toHaveLength(lateOptions(90).length - 1);
});

const source = (fields: Partial<SourceView> = {}): SourceView => ({
  id: '1',
  name: 'Work',
  kind: 'github',
  paused: false,
  lastSuccessAt: 0,
  unreadableRepos: 0,
  problem: null,
  progress: null,
  token: { expiresAt: null, expiry: 'unknown', approval: false, replacement: null },
  baseUrl: 'https://github.com',
  publicUrl: 'https://github.com',
  everyMinutes: 10,
  warnDays: 30,
  me: 'ann',
  rights: 'unverifiable',
  quota: null,
  owners: [{ login: 'acme', kind: 'org', mode: 'involved' }],
  newTokenUrl: null,
  ...fields,
});

function screen(path: string, repos: RepoSetting[], sources = [source()], settings = {}) {
  const client = createClient();
  const general: Settings['general'] = { ...DEFAULT_SETTINGS.general, language: 'en' };
  client.setQueryData(['session'], { state: 'open', demo: false, mode: 'password' });
  client.setQueryData(['settings'], { ...DEFAULT_SETTINGS, general, ...settings });
  client.setQueryData(['sources'], sources);
  client.setQueryData(['repos'], repos);
  const app = h(Router, { ssrPath: path, children: h(App) });
  return renderToStaticMarkup(h(QueryClientProvider, { client }, app));
}

describe('the page of the repositories', () => {
  const page = (repos: RepoSetting[], sources?: SourceView[]) =>
    screen('/settings/repos', repos, sources);

  test('a repository that cannot be read says so, and one being read too', () => {
    const html = page([repo('a', { readable: false }), repo('b', { read: false })]);
    expect(html).toContain('Unreadable');
    expect(html).toContain('Being read');
  });

  test('a source that does not collect does not promise a reading', () => {
    const html = page([repo('b', { read: false })], [source({ paused: true })]);
    expect(html).toContain('Not read yet');
    expect(html).not.toContain('Being read');
  });

  test('only a choice that departs from the owner is marked', () => {
    expect(page([repo('a')])).not.toContain('My exception');
    expect(page([repo('a', chosen('full'))])).toContain('My exception');
  });

  test('a repository of nobody followed has no mode to choose', () => {
    const html = page([repo('a', { owner: 'stranger', follow: 'elsewhere' })]);
    expect(html).toContain('stranger');
    expect(html).toContain('No source follows this owner');
    // The mode of `acme` is still offered, and not one for the stranger.
    expect(html).toContain('aria-label="acme: what to follow"');
    expect(html).not.toContain('aria-label="stranger: what to follow"');
  });
});

test('the address of the heartbeat is masked, and cannot be tried before it is saved', () => {
  const html = screen('/settings/alerts', []);
  expect(html).toContain('type="password"');
  // cosmos would call it a password.
  expect(html).toContain('Show the address');
  expect(html).not.toContain('Show password');
  expect(html).toContain('Healthchecks');
  expect(html).toContain('Uptime Kuma');
  expect(html).toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Try/);
  expect(html).toContain('METRICS_PORT');
});
