import { afterEach, describe, expect, test, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/shared/settings.ts';
import { ApiError, mergeSettings, request } from '../../src/web/api.ts';

afterEach(() => vi.unstubAllGlobals());

function answer(response: Response | Error) {
  const fetch = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('request', () => {
  test('returns the body', async () => {
    answer(Response.json({ state: 'open' }));
    expect(await request('GET', '/api/session')).toEqual({ state: 'open' });
  });

  test('returns nothing for a 204', async () => {
    answer(new Response(null, { status: 204 }));
    expect(await request('POST', '/api/logout', {})).toBeUndefined();
  });

  // The server refuses any other type: it is its protection against forged forms.
  test('writes in JSON', async () => {
    const fetch = answer(new Response(null, { status: 204 }));
    await request('POST', '/api/login', { password: 'a b' });
    expect(fetch).toHaveBeenCalledWith('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"password":"a b"}',
    });
  });

  // The server does not count these as a visit.
  test('says when nobody asked for it', async () => {
    const fetch = answer(Response.json({}));
    await request('GET', '/api/overview', undefined, { background: true });
    expect(fetch).toHaveBeenCalledWith('/api/overview', {
      method: 'GET',
      headers: { 'X-Background': '1' },
    });
  });

  const html = (status: number) => new Response('<h1>Oops</h1>', { status });
  test.each<[string, Response | Error, Partial<ApiError>]>([
    ['a code', Response.json({ error: 'not_found' }, { status: 404 }), { code: 'not_found' }],
    [
      'the wait after too many attempts',
      Response.json({ error: 'throttled', retryAfter: 60 }, { status: 429 }),
      { code: 'throttled', retryAfter: 60 },
    ],
    ['an unknown code', Response.json({ error: 'odd' }, { status: 400 }), { code: 'internal' }],
    ['a page instead of JSON', html(500), { code: 'internal' }],
    ['a page with a success status', html(200), { code: 'internal' }],
    ['a reverse proxy without its server', html(502), { code: 'unreachable' }],
    ['no answer', new TypeError('Failed to fetch'), { code: 'unreachable' }],
  ])('fails with %s', async (_, response, expected) => {
    answer(response);
    const error = await request('GET', '/api/settings').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject(expected);
  });
});

test('a change keeps the other settings', () =>
  expect(mergeSettings(DEFAULT_SETTINGS, { appearance: { theme: 'sand' } })).toEqual({
    general: DEFAULT_SETTINGS.general,
    appearance: { ...DEFAULT_SETTINGS.appearance, theme: 'sand' },
  }));
