import { QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { createClient, useChangePassword, useCloseOtherSessions } from '../../src/web/api.ts';

afterEach(() => vi.unstubAllGlobals());

function mutations() {
  const client = createClient();
  let change!: ReturnType<typeof useChangePassword>;
  let close!: ReturnType<typeof useCloseOtherSessions>;
  function Capture() {
    change = useChangePassword();
    close = useCloseOtherSessions();
    return null;
  }
  renderToStaticMarkup(h(QueryClientProvider, { client }, h(Capture)));
  return { client, change, close };
}

test.each([
  ['a success', () => new Response(null, { status: 204 })],
  ['a refusal', () => Response.json({ error: 'wrong_password' }, { status: 422 })],
])('after %s, no password is left in the memory of the queries', async (_, answer) => {
  const fetch = vi.fn(async () => answer());
  vi.stubGlobal('fetch', fetch);
  const { client, change } = mutations();
  const typed = { current: 'the current password', next: 'the next password' };
  const sending = change.mutateAsync(() => typed).catch(() => {});
  const mutation = client.getMutationCache().getAll()[0]!;
  await sending;
  expect(fetch).toHaveBeenCalledWith(
    '/api/session/password',
    expect.objectContaining({ body: JSON.stringify(typed) })
  );
  expect(JSON.stringify(mutation.state)).not.toMatch(/the (current|next) password/);
});

// The session goes on: reading its state again would be for nothing.
test('a wrong current password does not ask whether the session is over', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ error: 'wrong_password' }, { status: 422 }));
  const { client, change } = mutations();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  await expect(change.mutateAsync(() => ({ current: 'a', next: 'b' }))).rejects.toMatchObject({
    code: 'wrong_password',
  });
  expect(invalidate).not.toHaveBeenCalledWith({ queryKey: ['session'] });
});

test('closing the other sessions is sent as JSON, which the server asks of every write', async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);
  await mutations().close.mutateAsync();
  expect(fetch).toHaveBeenCalledWith('/api/session/others', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
});
