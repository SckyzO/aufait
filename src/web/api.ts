import {
  keepPreviousData,
  MutationCache,
  QueryCache,
  QueryClient,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import {
  ERROR_CODES,
  type ErrorBody,
  type ErrorCode,
  type Inbox,
  type InboxResponse,
  type Overview,
  type Session,
  type Subset,
  type SubsetKey,
} from '../shared/api.ts';
import type { Mark } from '../shared/model.ts';
import type { Settings } from '../shared/settings.ts';
import { type Filter, filterQuery } from './filter.ts';
import { applyWrite, type MarksWrite } from './marks.ts';
import { recallSettings } from './remembered.ts';

export class ApiError extends Error {
  override name = 'ApiError';
  readonly code: ErrorCode | 'unreachable';
  /** Seconds, with `throttled`. */
  readonly retryAfter: number;

  constructor(code: ErrorCode | 'unreachable', retryAfter = 60) {
    super(code);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export async function request<T>(
  method: string,
  path: string,
  body?: object,
  { background = false } = {}
): Promise<T> {
  const headers = {
    ...(body && { 'Content-Type': 'application/json' }),
    ...(background && { 'X-Background': '1' }),
  };
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      ...((body || background) && { headers }),
      ...(body && { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError('unreachable');
  }
  if (response.status === 204) return undefined as T;
  // A reverse proxy answers these when the server behind it is stopped.
  if ([502, 503, 504].includes(response.status)) throw new ApiError('unreachable');

  let answer: unknown;
  try {
    answer = await response.json();
  } catch {
    throw new ApiError('internal');
  }
  if (response.ok) return answer as T;
  const { error, retryAfter } = answer as Partial<ErrorBody>;
  throw new ApiError(ERROR_CODES.find((code) => code === error) ?? 'internal', retryAfter);
}

const SESSION = ['session'];
const SETTINGS = ['settings'];

export function createClient(): QueryClient {
  // The session has ended: reading its state again brings the sign-in page back.
  const onError = (error: Error) => {
    if (error instanceof ApiError && error.code === 'unauthorized') {
      void client.invalidateQueries({ queryKey: SESSION });
    }
  };
  const client = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: {
        // The instance may be on this machine or this network: being offline does not matter.
        networkMode: 'always',
        retry: (failures, error) =>
          failures < 2 && error instanceof ApiError && error.code === 'unreachable',
      },
      mutations: { networkMode: 'always' },
    },
  });
  return client;
}

export const useSession = () =>
  useQuery({ queryKey: SESSION, queryFn: () => request<Session>('GET', '/api/session') });

export function useSetup() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      code: string;
      password: string;
      language: Settings['general']['language'];
    }) => request<void>('POST', '/api/setup', input),
    onSuccess: () => client.invalidateQueries({ queryKey: SESSION }),
    onError: (error) => {
      // Someone finished the setup in another tab: there is a password to sign in with.
      if (error instanceof ApiError && error.code === 'not_found') {
        return client.invalidateQueries({ queryKey: SESSION });
      }
    },
  });
}

export function useLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (password: string) => request<void>('POST', '/api/login', { password }),
    onSuccess: () => client.invalidateQueries({ queryKey: SESSION }),
  });
}

export const useLogout = () =>
  useMutation({
    mutationFn: () => request<void>('POST', '/api/logout', {}),
    // A full load, so that nothing read during the session stays in memory.
    onSuccess: () => location.reload(),
  });

/** Until the server answers, these are the settings this browser last saw. */
export function useSettings({ enabled }: { enabled: boolean }) {
  const query = useQuery({
    queryKey: SETTINGS,
    queryFn: () => request<Settings>('GET', '/api/settings'),
    enabled,
    initialData: recallSettings,
    initialDataUpdatedAt: 0,
  });
  const pending = useMutationState({
    filters: { mutationKey: SETTINGS, status: 'pending' },
    select: ({ state }) => state.variables as SettingsChange,
  });
  return {
    data: pending.reduce<Settings>(mergeSettings, query.data),
    confirmed: query.data,
    error: query.error,
  };
}

export type SettingsChange = { [Section in keyof Settings]?: Partial<Settings[Section]> };

export const mergeSettings = (settings: Settings, change: SettingsChange): Settings => ({
  general: { ...settings.general, ...change.general },
  appearance: { ...settings.appearance, ...change.appearance },
  repos: { ...settings.repos, ...change.repos },
  alerts: { ...settings.alerts, ...change.alerts },
});

/** Changes the settings of this page only: before the setup, there is nowhere to save them. */
export function usePreviewSettings() {
  const client = useQueryClient();
  return (change: SettingsChange) =>
    client.setQueryData<Settings>(SETTINGS, (now) => now && mergeSettings(now, change));
}

export function useSaveSettings() {
  const client = useQueryClient();
  const [error, setError] = useState<Error | null>(null);
  const alone = () => client.isMutating({ mutationKey: SETTINGS }) === 1;
  const save = useMutation({
    mutationKey: SETTINGS,
    scope: { id: 'settings' }, // one at a time, so that the last change wins
    mutationFn: (change: SettingsChange) => request<Settings>('PATCH', '/api/settings', change),
    onMutate: () => {
      if (alone()) setError(null);
    },
    onSuccess: async (saved) => {
      // A focus event could have started another read during the write.
      await client.cancelQueries({ queryKey: SETTINGS });
      client.setQueryData(SETTINGS, saved);
    },
    onError: (failure) => {
      setError(failure);
      if (alone()) return client.invalidateQueries({ queryKey: SETTINGS });
    },
  });
  return { ...save, error };
}

const FIGURES = ['figures'];
const REFRESH_EVERY = 60_000;

async function refreshFigures(client: QueryClient) {
  // Invalidation alone reuses a first load in flight, even if it predates the write.
  await client.cancelQueries({ queryKey: FIGURES });
  client.removeQueries({ queryKey: FIGURES, type: 'inactive' });
  await client.invalidateQueries({ queryKey: FIGURES });
}

/** Figures that keep themselves up to date. A failure leaves the last ones in `data`. */
function useFigures<T>(path: string, { enabled = true, keep = false } = {}) {
  const client = useQueryClient();
  const queryKey = [...FIGURES, path];
  const query = useQuery<T>({
    queryKey,
    queryFn: () => request<T>('GET', path),
    enabled,
    placeholderData: keep ? keepPreviousData : undefined,
    // Coming back to the tab is a visit, unlike the timer below.
    refetchOnWindowFocus: 'always',
  });

  // Not `refetchInterval`: it would send the very same request, and a tab left open would make the
  // visit last for ever, so that "New" never starts again.
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => {
      if (document.hidden) return;
      void client.prefetchQuery({
        queryKey: [...FIGURES, path],
        queryFn: () => request<T>('GET', path, undefined, { background: true }),
        // The navigation and the page may show the same figures, each with its timer.
        staleTime: REFRESH_EVERY / 2,
      });
    }, REFRESH_EVERY);
    return () => clearInterval(timer);
  }, [client, path, enabled]);

  return query;
}

export const useOverview = (filter: Filter, enabled = true) =>
  useFigures<Overview>(`/api/overview?${filterQuery(filter)}`, { keep: true, enabled });

/** The rows that `overview` counted. It drives the refreshes: only opening the drawer is a visit. */
export function useSubset(key: SubsetKey | null, filter: Filter, { now, visitRef }: Overview) {
  const last = useRef<SubsetKey | null>(null);
  const subset = `/api/subset/${encodeURIComponent(key ?? '')}?${filterQuery(filter)}`;
  const path = `${subset}&now=${now}${visitRef === null ? '' : `&visit=${visitRef}`}`;
  const result = useQuery<Subset>({
    queryKey: ['subset', subset, path],
    queryFn: () => request<Subset>('GET', path, undefined, { background: last.current === key }),
    enabled: key !== null,
    // A refresh must not take away the row that I read, or that has the focus.
    placeholderData: (rows, query) => (query?.queryKey[1] === subset ? rows : undefined),
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
  useEffect(() => {
    last.current = key;
  }, [key]);
  return result;
}

const MARKS_CHANGE = ['marks', 'change'];
const MARKS_SCOPE = { id: 'marks' }; // one at a time: a change and its undoing must not cross
const MAX_ITEMS = 500; // what the server takes in one request

function* parts<T>(all: readonly T[]): Generator<T[]> {
  for (let i = 0; i < all.length; i += MAX_ITEMS) yield all.slice(i, i + MAX_ITEMS);
}

/** `previous` undoes what was done, even when an error stopped the rest. */
export type MarksResult = { previous: Mark[]; error: Error | null };

export async function writeMarks({ change, items, shownAt }: MarksWrite): Promise<MarksResult> {
  const previous: Mark[] = [];
  try {
    for (const part of parts(items)) {
      const answer = await request<{ previous: Mark[] }>('POST', '/api/marks', {
        ...change,
        // To wake is to undo my own choice: nothing that has happened since matters.
        ...(change.action === 'wake'
          ? { ids: part.map(({ id }) => id) }
          : { items: part.map(({ id, eventAt }) => ({ id, eventAt })), shownAt }),
      });
      previous.push(...answer.previous);
    }
  } catch (error) {
    return { previous, error: error as Error };
  }
  return { previous, error: null };
}

export function useChangeMarks(onDone: (result: MarksResult, write: MarksWrite) => void) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: MARKS_CHANGE,
    scope: MARKS_SCOPE,
    mutationFn: writeMarks,
    onSuccess: (result, write) => {
      onDone(result, write);
      // Awaited: the change stays pending, so on screen, until the new figures are there.
      return refreshFigures(client);
    },
  });
}

type UndoJob = { previous: () => Mark[]; confirmed: (marks: Mark[]) => void };

export function useUndoMarks() {
  const client = useQueryClient();
  return useMutation({
    scope: MARKS_SCOPE,
    mutationFn: async ({ previous, confirmed }: UndoJob) => {
      // Earlier jobs in the queue may have restored some of these items already.
      for (const marks of parts(previous())) {
        await request<void>('PUT', '/api/marks', { marks });
        confirmed(marks);
      }
    },
    onSettled: () => refreshFigures(client),
  });
}

/** The lists and their reference date arrive together, including after a change of visit. */
export function useInbox(filter: Filter, enabled: boolean) {
  const path = `/api/inbox?${filterQuery(filter)}`;
  const query = useFigures<InboxResponse>(path, { keep: true, enabled });
  const pending = useMutationState({
    filters: { mutationKey: MARKS_CHANGE, status: 'pending' },
    select: ({ state }) => state.variables as MarksWrite,
  });
  if (!query.data) return { ...query, data: undefined, context: undefined };
  const { context, ...lists } = query.data;
  const data = pending.reduce<Inbox>(applyWrite, lists);
  return { ...query, data, context };
}
