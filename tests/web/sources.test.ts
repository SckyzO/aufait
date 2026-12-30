import { QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { Router } from 'wouter';
import { DEFAULT_SETTINGS } from '../../src/shared/settings.ts';
import type { SourceView } from '../../src/shared/sources.ts';
import { ApiError, createClient, refreshEvery, request } from '../../src/web/api.ts';
import { App } from '../../src/web/app.tsx';
import { errorText } from '../../src/web/error-text.ts';
import { createI18n, I18nContext } from '../../src/web/i18n/index.ts';
import { sourceState } from '../../src/web/pages/settings/sources.tsx';
import { TokenForm } from '../../src/web/pages/settings/token-form.tsx';

afterEach(() => vi.unstubAllGlobals());

const NOW = Date.UTC(2026, 0, 15, 12);
const RESUME = NOW + 3_600_000;

const source = (fields: Partial<SourceView> = {}): SourceView => ({
  id: '1',
  name: 'Work',
  kind: 'github',
  paused: false,
  lastSuccessAt: NOW - 60_000,
  unreadableRepos: 0,
  problem: null,
  progress: null,
  token: { expiresAt: NOW + 90 * 86_400_000, expiry: 'ok', approval: false, replacement: null },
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

test('an error of the forge keeps its cause and when to try again', async () => {
  const body = { error: 'forge_failed', problem: 'rate_limited', resumeAt: RESUME };
  vi.stubGlobal('fetch', async () => Response.json(body, { status: 422 }));
  const failure = await request('POST', '/api/sources', {}).catch((error: unknown) => error);
  expect(failure).toMatchObject({ problem: 'rate_limited', resumeAt: RESUME });
});

describe('what the forge did not let do', () => {
  const i18n = createI18n('en');
  const say = (problem: ApiError['problem'], resumeAt?: number) =>
    errorText(new ApiError('forge_failed', { problem, resumeAt }), i18n);

  test.each([
    ['unauthorized', /rejects the token.*new token/],
    ['unreachable', /is not responding.*address/],
    ['forge_error', /returns an error.*address/],
    ['rate_limited', /limiting requests.*later/],
  ] as const)('%s says what happened and what to do', (problem, text) => {
    expect(say(problem)).toMatch(text);
  });

  test('says until when, when the forge does', () => {
    expect(say('rate_limited', RESUME)).toContain(i18n.date(RESUME));
  });
});

describe('the state of a source', () => {
  const token = source().token;
  test.each<[string, Partial<SourceView>]>([
    ['ok', {}],
    ['paused', { paused: true, problem: 'unauthorized' }],
    ['replace', { problem: 'unauthorized' }],
    ['replace', { problem: 'token_unreadable' }],
    ['replace', { token: { ...token, expiry: 'expired' } }],
    ['problem', { problem: 'unreachable' }],
    ['pending', { problem: 'no_access', lastSuccessAt: null }],
    // It has read before: something was taken from it.
    ['problem', { problem: 'no_access' }],
    ['first', { lastSuccessAt: null, progress: { done: 34, total: 112 } }],
    ['waiting', { lastSuccessAt: null }],
    ['late', { lastSuccessAt: NOW - 121 * 60_000 }],
  ])('%s', (state, fields) => {
    expect(sourceState(source(fields), NOW, 120)).toBe(state);
  });
});

describe('how often the list is read again', () => {
  const soon = 5_000;
  const token = source().token;
  test.each<[number, Partial<SourceView>]>([
    [60_000, {}],
    [60_000, { paused: true, lastSuccessAt: null }],
    [60_000, { paused: true, lastSuccessAt: null, problem: 'no_access' }],
    [60_000, { paused: true, token: { ...token, replacement: { missing: 2 } } }],
    [60_000, { lastSuccessAt: null, problem: 'rate_limited' }],
    [60_000, { lastSuccessAt: null, problem: 'unauthorized' }],
    [soon, { lastSuccessAt: null }],
    [soon, { progress: { done: 1, total: 9 } }],
    [soon, { problem: 'no_access' }],
    [soon, { token: { ...token, replacement: { missing: 2 } } }],
  ])('every %i ms', (every, fields) => {
    expect(refreshEvery([source(fields)])).toBe(every);
  });
});

function screen(
  path: string,
  sources: SourceView[],
  { demo = false, search = '', failed = false, forge = 'https://github.com' } = {}
) {
  const client = createClient();
  client.setQueryData(['session'], { state: 'open', demo, mode: demo ? 'demo' : 'password' });
  client.setQueryData(['settings'], {
    ...DEFAULT_SETTINGS,
    general: { language: 'en', weeks: 12 },
  });
  client.setQueryData(['sources'], sources, { updatedAt: NOW });
  if (failed) {
    const query = client.getQueryCache().find({ queryKey: ['sources'] });
    query!.setState({ error: new ApiError('unreachable'), status: 'error' });
  }
  client.setQueryData(['forges'], [{ kind: 'github', defaultUrl: forge }]);
  const app = h(Router, { ssrPath: path, ssrSearch: search, children: h(App) });
  return renderToStaticMarkup(h(QueryClientProvider, { client }, app));
}

test.each([
  ['http://forge.example', true],
  ['HTTP://Forge.example:3000/git', true],
  ['http://localhost.forge.example', true],
  ['https://forge.example', false],
  ['http://localhost:3000', false],
  ['http://127.0.0.1', false],
  ['http://', false],
  ['', false],
])('the address %s warns that the token travels in the clear: %s', (forge, warns) => {
  const html = screen('/settings/sources', [], { forge });
  expect(html).toContain('type="password"');
  expect(html.includes('travels unencrypted')).toBe(warns);
});

test('the tabs of the settings are links that keep the space and the period', () => {
  const html = screen('/settings/sources', [source()], { search: 'space=a&weeks=26' });
  expect(html).toContain('href="/settings?space=a&amp;weeks=26"');
  expect(html).toContain('href="/settings/sources?space=a&amp;weeks=26"');
});

test('what a source does not know takes no line', () => {
  const html = screen('/settings/sources', [source({ me: null, rights: null })]);
  expect(html).toContain('Work');
  expect(html).not.toMatch(/Account|Rights|this hour|Create/);
});

test('a failed refresh cannot still say the source is up to date', () => {
  const html = screen('/settings/sources', [source()], { failed: true });
  expect(html.includes('Sources not loaded')).toBe(true);
  expect(html.includes('Up to date.')).toBe(false);
  expect(html.includes(createI18n('en').date(source().lastSuccessAt!))).toBe(true);
});

test('a source shows its account, its rights and its quota', () => {
  const quota = {
    graphql: { used: 212, limit: 1000 },
    rest: { used: 3, limit: 1000 },
    resetAt: NOW,
  };
  const html = screen('/settings/sources', [source({ quota })]);
  expect(html).toContain('ann');
  expect(html).toContain('212 points out of 1,000');
});

test('a source saved to wait for its approval is not shown as broken', () => {
  const html = screen('/settings/sources', [source({ problem: 'no_access', lastSuccessAt: null })]);
  const i18n = createI18n('en');
  expect(html).toContain(i18n.t('sources.pending.title'));
  expect(html).not.toContain(i18n.t('source.problem.no_access'));
});

test('losing one owner says nothing about the others or why access was lost', () => {
  const owners = [...source().owners, { login: 'ann', kind: 'user', mode: 'all' } as const];
  for (const lastSuccessAt of [null, NOW]) {
    const work = source({ owners, problem: 'no_access', lastSuccessAt });
    const html = screen('/settings/sources', [work]);
    expect(/reads no repository|has to approve/.test(html)).toBe(false);
  }
});

test('the source keeps its first progress when it has to wait', () => {
  for (const problem of ['rate_limited', 'no_access', 'unauthorized', 'unreachable'] as const) {
    const progress = { done: 1, total: 2 };
    const html = screen('/settings/sources', [source({ problem, lastSuccessAt: null, progress })]);
    expect(html.includes('1 repository read out of 2'), problem).toBe(true);
    if (problem === 'rate_limited') expect(html.includes('Try again later')).toBe(false);
  }
});

test('a replacement says that the old token serves until the approval', () => {
  const client = createClient();
  const form = h(TokenForm, {
    source: source({ newTokenUrl: 'https://code.example.com/tokens/new' }),
  });
  const spoken = h(I18nContext, { value: createI18n('en'), children: form });
  const html = renderToStaticMarkup(h(QueryClientProvider, { client }, spoken));
  expect(html).toContain('the old one is used in the meantime');
  expect(html).not.toContain('save the source');
});

test('a demonstration offers no form, even without any source', () => {
  const html = screen('/settings/sources', [], { demo: true });
  expect(html).toContain('Add a source');
  expect(html).not.toContain('type="password"');
});
