import { QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/shared/settings.ts';
import {
  createClient,
  useChangeMarks,
  useChangeSource,
  useSaveSettings,
} from '../../src/web/api.ts';

afterEach(() => vi.unstubAllGlobals());

// Capture the actual mutations, with their cache callbacks and serialization scopes.
function mutations() {
  const client = createClient();
  let save!: ReturnType<typeof useSaveSettings>;
  let mark!: ReturnType<typeof useChangeMarks>;
  let source!: ReturnType<typeof useChangeSource>;
  function Capture() {
    save = useSaveSettings();
    mark = useChangeMarks(() => {});
    source = useChangeSource('1');
    return null;
  }
  renderToStaticMarkup(h(QueryClientProvider, { client }, h(Capture)));
  return { client, save, mark, source };
}

test('a source deleted in another tab stays gone despite an older read', async () => {
  const { client, source } = mutations();
  const queryKey = ['sources'];
  client.setQueryData(queryKey, ['1']);
  const slow = Promise.withResolvers<string[]>();
  const read = vi.fn(async () => [] as string[]).mockReturnValueOnce(slow.promise);
  const stop = new QueryObserver(client, { queryKey, queryFn: read }).subscribe(() => {});
  expect(read).toHaveBeenCalledOnce();
  vi.stubGlobal('fetch', async () => Response.json({ error: 'not_found' }, { status: 404 }));
  await expect(source.mutateAsync({ paused: true })).rejects.toMatchObject({ code: 'not_found' });
  slow.resolve(['1']);
  await slow.promise;
  expect(read).toHaveBeenCalledTimes(2);
  expect(client.getQueryData(queryKey)).toEqual([]);
  stop();
});

test('a first read started before a mark cannot undo it on arrival', async () => {
  const { client, mark } = mutations();
  const queryKey = ['figures', '/api/inbox?space=work&weeks=12'];
  const slow = Promise.withResolvers<string[]>();
  const read = vi.fn(async () => [] as string[]).mockReturnValueOnce(slow.promise);
  const stop = new QueryObserver(client, { queryKey, queryFn: read }).subscribe(() => {});
  const previous = [{ itemId: 'a', seenAt: null, snooze: null, hiddenAt: null }];
  vi.stubGlobal('fetch', async () => Response.json({ previous }));
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const done = mark.mutateAsync({
    change: { action: 'seen' },
    items: [{ id: 'a', eventAt: 1 }],
    shownAt: 2,
  });
  await vi.waitFor(() => expect(invalidate).toHaveBeenCalled());
  slow.resolve(['a']);
  await done;
  expect(client.getQueryData(queryKey)).toEqual([]);
  stop();
});

test('a read on returning to the tab cannot overwrite a more recent save', async () => {
  const { client, save } = mutations();
  const queryKey = ['settings'];
  client.setQueryData(queryKey, DEFAULT_SETTINGS);
  const sent = Promise.withResolvers<void>();
  const patch = Promise.withResolvers<Response>();
  vi.stubGlobal('fetch', () => {
    sent.resolve();
    return patch.promise;
  });
  const change = { general: { weeks: 4 } } as const;
  const done = save.mutateAsync(change);
  await sent.promise;
  const slow = Promise.withResolvers<typeof DEFAULT_SETTINGS>();
  const returning = client.prefetchQuery({ queryKey, queryFn: () => slow.promise });
  const saved = { ...DEFAULT_SETTINGS, general: { language: 'auto', weeks: 4 } };
  patch.resolve(Response.json(saved));
  await done;
  slow.resolve(DEFAULT_SETTINGS);
  await returning;
  expect(client.getQueryData(queryKey)).toEqual(saved);
});

test('a failed save leaves the last confirmed preference even offline', async () => {
  const { client, save } = mutations();
  const queryKey = ['settings'];
  client.setQueryData(queryKey, DEFAULT_SETTINGS);
  const fail = async () => Promise.reject(new Error());
  vi.stubGlobal('fetch', fail);
  const stop = new QueryObserver(client, {
    queryKey,
    queryFn: fail,
    refetchOnMount: false,
  }).subscribe(() => {});
  await expect(save.mutateAsync({ general: { weeks: 4 } })).rejects.toThrow();
  expect(client.getQueryData(queryKey)).toEqual(DEFAULT_SETTINGS);
  stop();
});
