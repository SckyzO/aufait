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
import { useEffect } from 'react';
import {
  ERROR_CODES,
  type ErrorBody,
  type ErrorCode,
  type Inbox,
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
export const useSettings = ({ enabled }: { enabled: boolean }) =>
  useQuery({
    queryKey: SETTINGS,
    queryFn: () => request<Settings>('GET', '/api/settings'),
    enabled,
    initialData: recallSettings,
    initialDataUpdatedAt: 0,
  });

export type SettingsChange = { [Section in keyof Settings]?: Partial<Settings[Section]> };

export const mergeSettings = (settings: Settings, change: SettingsChange): Settings => ({
  general: { ...settings.general, ...change.general },
  appearance: { ...settings.appearance, ...change.appearance },
});

/** Changes the settings of this page only: before the setup, there is nowhere to save them. */
export function usePreviewSettings() {
  const client = useQueryClient();
  return (change: SettingsChange) =>
    client.setQueryData<Settings>(SETTINGS, (now) => now && mergeSettings(now, change));
}

export function useSaveSettings() {
  const client = useQueryClient();
  const preview = usePreviewSettings();
  // An earlier answer must not undo, for a moment, a change made since.
  const isLast = () => client.isMutating({ mutationKey: SETTINGS }) === 1;
  return useMutation({
    mutationKey: SETTINGS,
    scope: { id: 'settings' }, // one at a time, so that the last change wins
    mutationFn: (change: SettingsChange) => request<Settings>('PATCH', '/api/settings', change),
    onMutate: async (change) => {
      await client.cancelQueries({ queryKey: SETTINGS });
      preview(change);
    },
    onSuccess: (saved) => {
      if (isLast()) client.setQueryData(SETTINGS, saved);
    },
    onError: () => {
      if (isLast()) return client.invalidateQueries({ queryKey: SETTINGS });
    },
  });
}

const FIGURES = ['figures'];
const REFRESH_EVERY = 60_000;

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

export const useOverview = (filter: Filter) =>
  useFigures<Overview>(`/api/overview?${filterQuery(filter)}`, { keep: true });

/** `key` is null while nothing is open. */
export const useSubset = (key: SubsetKey | null, filter: Filter) =>
  useFigures<Subset>(`/api/subset/${encodeURIComponent(key ?? '')}?${filterQuery(filter)}`, {
    enabled: key !== null,
  });

const MARKS_CHANGE = ['marks', 'change'];
const MARKS_SCOPE = { id: 'marks' }; // one at a time: a change and its undoing must not cross
const MAX_ITEMS = 500; // what the server takes in one request

function* parts<T>(all: readonly T[]): Generator<T[]> {
  for (let i = 0; i < all.length; i += MAX_ITEMS) yield all.slice(i, i + MAX_ITEMS);
}

/** `previous` undoes what was done, even when an error stopped the rest. */
export type MarksResult = { previous: Mark[]; error: Error | null };

export async function writeMarks({ change, ids }: MarksWrite): Promise<MarksResult> {
  const previous: Mark[] = [];
  try {
    for (const part of parts(ids)) {
      const answer = await request<{ previous: Mark[] }>('POST', '/api/marks', {
        ...change,
        ids: part,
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
      return client.invalidateQueries({ queryKey: FIGURES });
    },
  });
}

export function useUndoMarks() {
  const client = useQueryClient();
  return useMutation({
    scope: MARKS_SCOPE,
    mutationFn: async (previous: Mark[]) => {
      for (const marks of parts(previous)) await request<void>('PUT', '/api/marks', { marks });
    },
    onSettled: () => client.invalidateQueries({ queryKey: FIGURES }),
  });
}

/** The lists, with the changes that the server has not confirmed yet. `now` dates those. */
export function useInbox(filter: Filter, now: number) {
  const query = useFigures<Inbox>(`/api/inbox?${filterQuery(filter)}`, { keep: true });
  const pending = useMutationState({
    filters: { mutationKey: MARKS_CHANGE, status: 'pending' },
    select: ({ state }) => state.variables as MarksWrite,
  });
  const data =
    query.data && pending.reduce((inbox, write) => applyWrite(inbox, write, now), query.data);
  return { ...query, data };
}
