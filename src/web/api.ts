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
import type { z } from 'zod';
import {
  ERROR_CODES,
  type ErrorBody,
  type ErrorCode,
  type Inbox,
  type InboxResponse,
  type OtherSessions,
  type Overview,
  type Session,
  type Subset,
  type SubsetKey,
  type ViewContext,
} from '../shared/api.ts';
import type { Mark } from '../shared/model.ts';
import type { Settings } from '../shared/settings.ts';
import type {
  ForgeKind,
  NewTokenUrl,
  OwnerMode,
  RepoChoice,
  RepoSetting,
  SourceTest,
  SourceView,
  sourceAddBody,
  sourcePatchBody,
} from '../shared/sources.ts';
import { type Filter, filterQuery } from './filter.ts';
import { applyWrite, type MarksWrite } from './marks.ts';
import { figuresEvery } from './parts/figures.ts';
import { recallSettings } from './remembered.ts';

export class ApiError extends Error {
  override name = 'ApiError';
  readonly code: ErrorCode | 'unreachable';
  /** Seconds, with `throttled`. */
  readonly retryAfter: number;
  /** Why the forge refused, with `forge_failed`, and until when if it says. */
  readonly problem: ErrorBody['problem'];
  readonly resumeAt: number | undefined;

  constructor(
    code: ErrorCode | 'unreachable',
    { retryAfter = 60, problem, resumeAt }: Omit<Partial<ErrorBody>, 'error'> = {}
  ) {
    super(code);
    this.code = code;
    this.retryAfter = retryAfter;
    this.problem = problem;
    this.resumeAt = resumeAt;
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
  const { error, ...cause } = answer as Partial<ErrorBody>;
  throw new ApiError(ERROR_CODES.find((code) => code === error) ?? 'internal', cause);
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

// Not under SESSION: a session that ends would then read this again, be refused, and so on.
const OTHER_SESSIONS = ['other-sessions'];

export const useOtherSessions = () =>
  useQuery({
    queryKey: OTHER_SESSIONS,
    queryFn: () => request<OtherSessions>('GET', '/api/session/others'),
  });

/** A write that ends sessions. Counted again even after a failure: its answer may have been lost. */
function useSessionsWrite<Input>(write: (input: Input) => Promise<void>) {
  const client = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: write,
    onSettled: async () => {
      await client.cancelQueries({ queryKey: OTHER_SESSIONS });
      await client.invalidateQueries({ queryKey: OTHER_SESSIONS });
    },
  });
}

/** `read` gives the passwords at the time of sending: TanStack Query keeps the variables. */
export const useChangePassword = () =>
  useSessionsWrite((read: () => { current: string; next: string }) =>
    request<void>('POST', '/api/session/password', read())
  );

export const useCloseOtherSessions = () =>
  useSessionsWrite<void>(() => request<void>('DELETE', '/api/session/others', {}));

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
    // What this browser remembered may be behind what was since chosen on another.
    isRead: query.isFetched,
    error: query.error,
  };
}

export type SettingsChange = { [Section in keyof Settings]?: Partial<Settings[Section]> };

export const mergeSettings = (settings: Settings, change: SettingsChange): Settings => ({
  general: { ...settings.general, ...change.general },
  appearance: { ...settings.appearance, ...change.appearance },
  overview: { ...settings.overview, ...change.overview },
  rules: { ...settings.rules, ...change.rules },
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
    onSuccess: async (saved, change) => {
      // A focus event could have started another read during the write.
      await client.cancelQueries({ queryKey: SETTINGS });
      client.setQueryData(SETTINGS, saved);
      // The server works these out with the rules, what is followed, and the delay allowed.
      if (change.repos) void client.invalidateQueries({ queryKey: REPOS });
      if (change.rules || change.repos || change.alerts) void refreshFigures(client);
    },
    onError: (failure) => {
      setError(failure);
      if (alone()) return client.invalidateQueries({ queryKey: SETTINGS });
    },
  });
  return { ...save, error };
}

export const FIGURES = ['figures'];
const REFRESH_EVERY = 60_000;

export async function refreshFigures(client: QueryClient) {
  // Invalidation alone reuses a first load in flight, even if it predates the write.
  await client.cancelQueries({ queryKey: FIGURES });
  client.removeQueries({ queryKey: FIGURES, type: 'inactive' });
  await client.invalidateQueries({ queryKey: FIGURES });
}

/** Figures that keep themselves up to date. A failure leaves the last ones in `data`. */
export function useFigures<T>(
  path: string,
  sourcesOf: (figures: T) => Overview['sources'],
  { enabled = true, keep = false } = {}
) {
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

  const every = query.data ? figuresEvery(sourcesOf(query.data)) : REFRESH_EVERY;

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
        staleTime: every / 2,
      });
    }, every);
    return () => clearInterval(timer);
  }, [client, path, enabled, every]);

  return query;
}

export const useOverview = (filter: Filter, enabled = true) =>
  useFigures<Overview>(`/api/overview?${filterQuery(filter)}`, ({ sources }) => sources, {
    keep: true,
    enabled,
  });

/** The rows that `overview` counted. It drives the refreshes: only opening the drawer is a visit. */
export function useSubset(
  key: SubsetKey | null,
  filter: Filter,
  { now, visitRef }: Pick<ViewContext, 'now' | 'visitRef'>
) {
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
        // To wake, hide or show is my own choice: nothing that has happened since matters.
        ...(change.action === 'snooze' || change.action === 'seen'
          ? { items: part.map(({ id, eventAt }) => ({ id, eventAt })), shownAt }
          : { ids: part.map(({ id }) => id) }),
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
  const query = useFigures<InboxResponse>(path, ({ context }) => context.sources, {
    keep: true,
    enabled,
  });
  const pending = useMutationState({
    filters: { mutationKey: MARKS_CHANGE, status: 'pending' },
    select: ({ state }) => state.variables as MarksWrite,
  });
  if (!query.data) return { ...query, data: undefined, context: undefined };
  const { context, ...lists } = query.data;
  const data = pending.reduce<Inbox>(applyWrite, lists);
  return { ...query, data, context };
}

const SOURCES = ['sources'];

/** Often while something is about to change by itself: a first collection, a token in waiting. */
export const refreshEvery = (sources: SourceView[]): number =>
  sources.some(
    ({ paused, lastSuccessAt, progress, problem, token }) =>
      !paused &&
      ((problem === null && (lastSuccessAt === null || progress !== null)) ||
        problem === 'no_access' ||
        token.replacement !== null)
  )
    ? 5_000
    : REFRESH_EVERY;

export const useSources = () =>
  useQuery({
    queryKey: SOURCES,
    queryFn: () => request<SourceView[]>('GET', '/api/sources'),
    refetchInterval: (query) => refreshEvery(query.state.data ?? []),
  });

export const useForges = () =>
  useQuery({ queryKey: ['forges'], queryFn: () => request<ForgeKind[]>('GET', '/api/forges') });

/** `query` is what the forge is told about the token to create: null until there is an address. */
export const useNewTokenUrl = (kind: string, query: Record<string, string> | null) =>
  useQuery({
    queryKey: ['new-token-url', kind, query],
    queryFn: () =>
      request<NewTokenUrl>(
        'GET',
        `/api/forges/${encodeURIComponent(kind)}/new-token-url?${new URLSearchParams(query!)}`
      ),
    enabled: query !== null,
    placeholderData: keepPreviousData,
  });

/*
 * A token is never in the variables of a mutation, which TanStack Query keeps: they hold the means to
 * read it from its field, at the time of sending.
 */
type Secret<T> = Omit<T, 'token'> & { readToken: () => string };
const withToken = <T>({ readToken, ...body }: Secret<T>) => ({ ...body, token: readToken() });

export const useTestToken = () =>
  useMutation({
    gcTime: 0,
    mutationFn: (input: Secret<{ kind: string; baseUrl: string; token: string }>) =>
      request<SourceTest>('POST', '/api/sources/test', withToken(input)),
  });

/** A write to the sources: the list, and the figures that come from it, are read again. */
function useSourceWrite<Input, Result>(write: (input: Input) => Promise<Result>) {
  const client = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: write,
    onSettled: async (_, error) => {
      // A missing source may have been removed in another tab.
      if (error && !(error instanceof ApiError && error.code === 'not_found')) return;
      // A read that started before the write would undo it on screen.
      await client.cancelQueries({ queryKey: SOURCES });
      await client.invalidateQueries({ queryKey: SOURCES });
      void refreshFigures(client);
    },
  });
}

export const useAddSource = () =>
  useSourceWrite((input: Secret<z.input<typeof sourceAddBody>>) =>
    request<SourceView>('POST', '/api/sources', withToken(input))
  );

const at = (id: string, path = '') => `/api/sources/${encodeURIComponent(id)}${path}`;

export const useChangeSource = (id: string) =>
  useSourceWrite((change: z.input<typeof sourcePatchBody>) =>
    request<SourceView>('PATCH', at(id), change)
  );

export const useDeleteSource = (id: string) =>
  useSourceWrite(() => request<void>('DELETE', at(id), {}));

export const useCollectNow = (id: string) =>
  useSourceWrite(() => request<void>('POST', at(id, '/collect'), {}));

export const useReplaceToken = (id: string) =>
  useSourceWrite((input: Secret<{ token: string }>) =>
    request<SourceView>('PUT', at(id, '/token'), withToken(input))
  );

/** What becomes of a token that waits for an approval. */
export const useNextToken = (id: string) =>
  useSourceWrite((fate: 'use' | 'drop') =>
    fate === 'use'
      ? request<SourceView>('POST', at(id, '/token/next/use'), {})
      : request<SourceView>('DELETE', at(id, '/token/next'), {})
  );

export const REPOS = ['repos'];

/** Often while a repository that is followed in full has not been read yet. */
export const reposRefreshEvery = (repos: RepoSetting[]): number =>
  repos.some(({ follow, read, readable }) => follow === 'full' && !read && readable)
    ? 5_000
    : REFRESH_EVERY;

export type RepoChange = { id: string; change: Partial<RepoChoice> };

export const applyRepoChoices = (repos: RepoSetting[], pending: RepoChange[]): RepoSetting[] =>
  repos.map((repo) =>
    pending
      .filter(({ id }) => id === repo.id)
      .reduce((one, { change }) => ({ ...one, choice: { ...one.choice, ...change } }), repo)
  );

/** With the choices still on their way: what a failure takes away, the old one comes back. */
export function useRepos() {
  const query = useQuery({
    queryKey: REPOS,
    queryFn: () => request<RepoSetting[]>('GET', '/api/repos'),
    refetchInterval: (query) => reposRefreshEvery(query.state.data ?? []),
  });
  const pending = useMutationState({
    filters: { mutationKey: REPOS, status: 'pending' },
    select: ({ state }) => state.variables as RepoChange,
  });
  return { ...query, data: query.data && applyRepoChoices(query.data, pending) };
}

export function useChangeRepo(onError: (error: Error) => void) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: REPOS,
    scope: { id: 'repos' }, // one at a time, so that the last choice wins
    mutationFn: ({ id, change }: RepoChange) =>
      request<RepoSetting>('PATCH', `/api/repos/${encodeURIComponent(id)}`, change),
    onSuccess: async (saved) => {
      await client.cancelQueries({ queryKey: REPOS });
      client.setQueryData<RepoSetting[]>(REPOS, (all) =>
        all?.map((repo) => (repo.id === saved.id ? saved : repo))
      );
      // The read that a change of mode had asked for was just cancelled.
      void client.invalidateQueries({ queryKey: REPOS });
      void refreshFigures(client);
    },
    onError,
  });
}

export type ModeChange = { sourceId: string; login: string; mode: OwnerMode };
const MODES = ['modes'];

export function useOwnerModes(onError: (error: Error) => void) {
  const client = useQueryClient();
  const pending = useMutationState({
    filters: { mutationKey: MODES, status: 'pending' },
    select: ({ state }) => state.variables as ModeChange,
  });
  const { mutate } = useMutation({
    mutationKey: MODES,
    // The server takes all the owners of a source at once: a second change must start from the first.
    scope: { id: 'modes' },
    mutationFn: ({ sourceId, login, mode }: ModeChange) => {
      const source = client.getQueryData<SourceView[]>(SOURCES)!.find(({ id }) => id === sourceId)!;
      const owners = source.owners.map((owner) => ({
        login: owner.login,
        mode: owner.login === login ? mode : owner.mode,
      }));
      return request<SourceView>('PATCH', at(sourceId), { owners });
    },
    onSuccess: async (saved) => {
      await client.cancelQueries({ queryKey: SOURCES });
      client.setQueryData<SourceView[]>(SOURCES, (all) =>
        all?.map((source) => (source.id === saved.id ? saved : source))
      );
      await client.invalidateQueries({ queryKey: REPOS });
      void refreshFigures(client);
    },
    onError,
  });
  return { pending, mutate };
}

/**
 * A choice made away from the settings. Gives back the one it replaces, to undo: read just before,
 * as the settings of another page may have changed it.
 */
export async function followRepo(
  id: string,
  follow: RepoChoice['follow']
): Promise<RepoChoice['follow']> {
  const repos = await request<RepoSetting[]>('GET', '/api/repos');
  const previous = repos.find((repo) => repo.id === id)?.choice.follow ?? 'auto';
  await request('PATCH', `/api/repos/${encodeURIComponent(id)}`, { follow });
  return previous;
}

export function useFollowRepo() {
  const client = useQueryClient();
  return useMutation({
    scope: { id: 'repos' }, // one at a time with the choices of the settings
    mutationFn: ({ id, follow }: { id: string; follow: RepoChoice['follow'] }) =>
      followRepo(id, follow),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: REPOS });
      return refreshFigures(client);
    },
  });
}
