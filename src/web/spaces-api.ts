/** What Settings > Spaces reads and writes. */
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SourceView } from '../shared/sources.ts';
import { foldName, type SpaceOwner, type SpaceSetting } from '../shared/spaces.ts';
import { ApiError, refreshFigures, REPOS, request, useSession } from './api.ts';

/** Asked before sending: the server answers a taken name and a ninth space the same way. */
export function nameProblem(
  name: string,
  spaces: SpaceSetting[],
  self?: string
): 'empty' | 'taken' | null {
  const wanted = foldName(name.trim()); // as the server trims it before it compares
  if (wanted === '') return 'empty';
  const taken = spaces.some((space) => space.id !== self && foldName(space.name) === wanted);
  return taken ? 'taken' : null;
}

const sameOwner = (a: SpaceOwner, b: SpaceOwner): boolean =>
  a.host === b.host && a.login.toLowerCase() === b.login.toLowerCase();

const hostOf = (baseUrl: string): string => new URL(baseUrl).host;

export const ownerSpace = (
  spaces: SpaceSetting[],
  baseUrl: string,
  login: string
): SpaceSetting | undefined => {
  const owner = { host: hostOf(baseUrl), login };
  return spaces.find(({ owners }) => owners.some((one) => sameOwner(one, owner)));
};

export type OwnerRow = SpaceOwner & {
  spaceId: string | null;
  /** A source reads it: without one, it leaves the list with its space. */
  sourced: boolean;
};

/** Those of the sources, and those placed whose source is gone, or they could not be taken out. */
export function ownerRows(sources: SourceView[], spaces: SpaceSetting[]): OwnerRow[] {
  const rows: OwnerRow[] = [];
  const add = (owner: SpaceOwner, sourced: boolean, spaceId: string | null) => {
    const known = rows.find((row) => sameOwner(row, owner));
    if (!known) rows.push({ ...owner, sourced, spaceId });
    else known.spaceId ??= spaceId;
  };
  for (const { baseUrl, owners } of sources) {
    for (const { login } of owners) add({ host: hostOf(baseUrl), login }, true, null);
  }
  for (const { id, owners } of spaces) for (const owner of owners) add(owner, false, id);
  return rows.sort((a, b) => a.host.localeCompare(b.host) || a.login.localeCompare(b.login));
}

const SPACES = ['spaces'];
const OWNER = ['spaces', 'owner'];

export const useSpaces = () =>
  useQuery({ queryKey: SPACES, queryFn: () => request<SpaceSetting[]>('GET', '/api/spaces') });

/**
 * A write to the spaces. Whether it passes or not, what it touches is read again: a refusal often
 * means that another tab changed the list.
 */
function useSpaceWrite<Input, Result = void>(
  write: (input: Input) => Promise<Result>,
  mutationKey?: string[]
) {
  const client = useQueryClient();
  const demo = useSession().data?.demo ?? false;
  return useMutation({
    mutationKey,
    scope: { id: 'spaces' }, // one at a time, so that the last choice wins
    // A demonstration refuses: asking would only have the browser write it in its console.
    mutationFn: (input: Input) =>
      demo ? Promise.reject<Result>(new ApiError('demo')) : write(input),
    onSettled: async () => {
      // A read that started before the write would undo it on screen.
      await client.cancelQueries({ queryKey: SPACES });
      void refreshFigures(client);
      void client.invalidateQueries({ queryKey: REPOS });
      await client.invalidateQueries({ queryKey: SPACES });
    },
  });
}

const at = (id: string) => `/api/spaces/${encodeURIComponent(id)}`;

export const useAddSpace = () =>
  useSpaceWrite((name: string) => request<SpaceSetting>('POST', '/api/spaces', { name }));

export const useRenameSpace = () =>
  useSpaceWrite(({ id, name }: { id: string; name: string }) =>
    request<SpaceSetting>('PATCH', at(id), { name })
  );

export const useRemoveSpace = () =>
  useSpaceWrite((id: string) => request<void>('DELETE', at(id), {}));

export const useOrderSpaces = () =>
  useSpaceWrite((ids: string[]) => request<void>('PUT', '/api/spaces/order', { ids }));

export type OwnerChoice = SpaceOwner & { spaceId: string | null };

/** With the choices still on their way, to show each one as soon as it is made. */
export function useSpaceOwners() {
  const write = useSpaceWrite(
    (choice: OwnerChoice) => request<void>('PUT', '/api/spaces/owner', choice),
    OWNER
  );
  const pending = useMutationState({
    filters: { mutationKey: OWNER, status: 'pending' },
    select: ({ state }) => state.variables as OwnerChoice,
  });
  const chosen = (row: OwnerRow) => pending.findLast((one) => sameOwner(one, row));
  return { ...write, chosen };
}
