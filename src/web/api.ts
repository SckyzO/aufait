import {
  MutationCache,
  QueryCache,
  QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { ERROR_CODES, type ErrorBody, type ErrorCode, type Session } from '../shared/api.ts';
import type { Settings } from '../shared/settings.ts';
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

export async function request<T>(method: string, path: string, body?: object): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      ...(body && {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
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
