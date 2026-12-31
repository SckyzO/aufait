import type { Repo } from '../shared/model.ts';
import type { Settings } from '../shared/settings.ts';
import type { OwnerMode, RepoChoice } from '../shared/sources.ts';

/**
 * How a repository is followed: null when it is neither kept nor shown. `involved`: an item of it
 * involves me. My choice for the repository wins over the settings and the mode of its owner.
 */
export function followOf(
  repo: { archived: boolean; fork: boolean; createdAt: number; canAdmin: boolean },
  owner: { mode: OwnerMode } | null, // null: no source owns it
  choice: Omit<RepoChoice, 'space'>,
  settings: Settings['repos'],
  sourceAddedAt: number,
  involved: boolean
): Repo['follow'] | null {
  if (choice.follow === 'hidden') return null;
  if (choice.follow !== 'auto') return choice.follow;
  // A forge makes an archive read only: nothing there can be acted upon, whoever it involves.
  if (repo.archived && !settings.archived) return null;

  // Forks left out are never followed in full by themselves.
  const leftOut = repo.fork && !settings.forks;
  const elsewhere = involved ? 'elsewhere' : null;
  if (owner?.mode === 'all') return leftOut ? elsewhere : 'full';
  if (owner?.mode !== 'involved') return elsewhere;
  // A forge does not say who created a repository: administering it stands for that.
  const isNew = repo.canAdmin && repo.createdAt > sourceAddedAt;
  if (isNew && settings.newRepos && !leftOut) return 'full';
  return involved ? 'mine' : null;
}
