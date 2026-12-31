import { QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/shared/settings.ts';
import {
  ApiError,
  createClient,
  followRepo,
  mergeSettings,
  request,
  type SettingsChange,
  useSaveSettings,
  writeMarks,
} from '../../src/web/api.ts';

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
    ...DEFAULT_SETTINGS,
    appearance: { ...DEFAULT_SETTINGS.appearance, theme: 'sand' },
  }));

test('a change to what is followed or to the alerts keeps the other sections', () => {
  const settings = { ...DEFAULT_SETTINGS, alerts: { lateMinutes: 30, heartbeatUrl: '' } };
  expect(mergeSettings(settings, { repos: { forks: true } })).toEqual({
    ...settings,
    repos: { ...settings.repos, forks: true },
  });
  expect(mergeSettings(settings, { rules: { nudgeDays: 7 } })).toEqual({
    ...settings,
    rules: { ...settings.rules, nudgeDays: 7 },
  });
  expect(mergeSettings(settings, { alerts: { lateMinutes: 60 } })).toEqual({
    ...settings,
    alerts: { lateMinutes: 60, heartbeatUrl: '' },
  });
});

// What the server counts from these has to be asked again.
test.each<[string, SettingsChange, boolean]>([
  ['the rules', { rules: { nudgeDays: 7 } }, true],
  ['what is followed', { repos: { forks: true } }, true],
  ['the alerts', { alerts: { lateMinutes: 60 } }, true],
  ['the looks', { appearance: { theme: 'sand' } }, false],
])('a change to %s reads the figures again, or leaves them', async (_, change, again) => {
  const client = createClient();
  let save!: ReturnType<typeof useSaveSettings>;
  function Capture() {
    save = useSaveSettings();
    return null;
  }
  renderToStaticMarkup(h(QueryClientProvider, { client }, h(Capture)));
  client.setQueryData(['figures', '/api/pages/repos'], {});
  vi.stubGlobal('fetch', async () => Response.json(DEFAULT_SETTINGS));
  await save.mutateAsync(change);
  await vi.waitFor(() => expect(client.isFetching()).toBe(0));
  // Nobody shows them: forgotten, they are asked for again when someone does.
  expect(client.getQueryData(['figures', '/api/pages/repos']) === undefined).toBe(again);
});

// The settings of another page may have changed it since the row was drawn.
test('a choice for a repository gives back the one it replaces, as it is now', async () => {
  const sent: string[] = [];
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit) => {
    sent.push(`${method} ${path} ${String(body ?? '')}`);
    return Response.json(method === 'GET' ? [{ id: 'f/1', choice: { follow: 'mine' } }] : {});
  });
  expect(await followRepo('f/1', 'hidden')).toBe('mine');
  expect(sent).toEqual(['GET /api/repos ', 'PATCH /api/repos/f%2F1 {"follow":"hidden"}']);
});

describe('writeMarks', () => {
  const ids = Array.from({ length: 1001 }, (_, i) => `r#${i}`);
  const items = ids.map((id) => ({ id, eventAt: 1 }));
  const change = { action: 'seen' } as const;
  /** Gives back a mark for each item, until the call number `failing`. */
  function server(failing = Infinity) {
    const sizes: number[] = [];
    vi.stubGlobal(
      'fetch',
      async (_: string, { body, headers }: { body: string; headers: object }) => {
        expect(headers).not.toHaveProperty('X-Background');
        const sent = JSON.parse(body) as { ids?: string[]; items?: { id: string }[] };
        const asked = sent.ids ?? sent.items!.map(({ id }) => id);
        sizes.push(asked.length);
        if (sizes.length === failing) return Response.json({ error: 'internal' }, { status: 500 });
        const previous = asked.map((itemId) => ({
          itemId,
          snooze: null,
          seenAt: null,
          hiddenAt: null,
        }));
        return Response.json({ previous });
      }
    );
    return sizes;
  }

  test('sends 500 items at a time, and gives every mark back', async () => {
    const sizes = server();
    const { previous, error } = await writeMarks({ change, items, shownAt: 2 });
    expect(sizes).toEqual([500, 500, 1]);
    expect(previous.map(({ itemId }) => itemId)).toEqual(ids);
    expect(error).toBeNull();
  });

  test('says what was on screen, except to wake', async () => {
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
      sent.push(JSON.parse(body));
      return Response.json({ previous: [] });
    });
    const shown = { items: [{ id: 'a', eventAt: 1, title: 'not to be sent' }], shownAt: 2 };
    await writeMarks({ change: { action: 'snooze', until: null }, ...shown });
    await writeMarks({ change: { action: 'wake' }, ...shown });
    expect(sent).toEqual([
      { action: 'snooze', until: null, items: [{ id: 'a', eventAt: 1 }], shownAt: 2 },
      { action: 'wake', ids: ['a'] },
    ]);
  });

  test('stops at a failure, and still gives back what can be undone', async () => {
    const sizes = server(2);
    const { previous, error } = await writeMarks({ change, items, shownAt: 2 });
    expect(sizes).toEqual([500, 500]);
    expect(previous).toHaveLength(500);
    expect(error).toMatchObject({ code: 'internal' });
  });
});
