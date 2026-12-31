import type { RepoChoice } from '../shared/sources.ts';
import type { SpaceOwner, SpaceSetting } from '../shared/spaces.ts';

/**
 * The space a repository is in, null for none: what I chose for it, or else that of its owner. A
 * choice that names a space that is gone counts for nothing.
 */
export function spaceOf(
  choice: RepoChoice['space'],
  owner: SpaceOwner,
  spaces: readonly Pick<SpaceSetting, 'id' | 'owners'>[]
): string | null {
  if (choice === 'none') return null;
  if (spaces.some(({ id }) => id === choice)) return choice;
  const login = owner.login.toLowerCase();
  const found = spaces.find(({ owners }) =>
    owners.some((one) => one.host === owner.host && one.login.toLowerCase() === login)
  );
  return found?.id ?? null;
}
