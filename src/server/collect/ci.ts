/** The states of CI, of the open pull requests and of the default branches. */
import type { StoredRepo } from '../db/forge-data.ts';
import { canSave, type Cycle, fold, orUnreadable, readableRepos, wake } from './context.ts';
import { dueReadings } from './full.ts';
import { readAndSave, toCheck } from './items.ts';

export async function readChecks(cycle: Cycle): Promise<void> {
  const { deps, connection, startedAt } = cycle;
  const { forge } = deps.stores;
  const readable = new Set(readableRepos(cycle).map(({ id }) => id));
  const pulls = new Map(
    forge
      .items()
      .filter((item) => item.pr && item.state === 'open' && readable.has(item.repoId))
      .map((item) => [item.ref, item])
  );
  if (pulls.size === 0) return;
  const checks = await connection.checks([...pulls.keys()]);
  // A push between the search and the checks can also dismiss reviews and remove commits.
  const changed = checks.filter(({ ref, head }) => pulls.get(ref)?.pr?.head !== head);
  if (changed.length > 0) {
    const mine = new Set(changed.filter(({ ref }) => pulls.get(ref)?.mine).map(({ ref }) => ref));
    await readAndSave(
      cycle,
      changed.map(({ ref }) => ref),
      mine
    );
  }
  deps.stores.atomic(() => {
    const updates = checks.flatMap(({ ref, ...check }) => {
      const { id, pr, repoId } = pulls.get(ref)!;
      if (pr?.head !== check.head || !canSave(cycle, repoId)) return [];
      return { id, ...toCheck(pr, check, startedAt + cycle.clockOffset) };
    });
    forge.saveChecks(updates);
    wake(deps, updates);
  });
}

const isPrivate = ({ branch }: StoredRepo): boolean => branch?.head === null;
/** What those private may take of the hour. The rest is for the pull requests and full readings. */
const PRIVATE_SHARE = 1 / 2;
/** Beyond, the source would stop instead of being a little late. */
const KEPT_FREE = 1 / 10;

/**
 * Returns the repositories that failed: they are not worth another call in this cycle.
 *
 * Nothing tells that a private branch has moved. All are asked for, the oldest answer first: it is
 * free for those that have not changed, and the others are spread over the next cycles when there are
 * too many of them. Those never read come first and do not wait for the share of a cycle: the screen
 * has nothing to say of them until then.
 */
export async function readBranches(cycle: Cycle): Promise<Set<string>> {
  const { deps, connection, budget, full, startedAt } = cycle;
  const failed = new Set<string>();
  const followed = readableRepos(cycle).filter(({ id }) => full.has(id));
  const repos = [
    ...followed.filter((repo) => !isPrivate(repo)),
    ...followed
      .filter(isPrivate)
      .sort((a, b) => (a.defaultCi?.askedAt ?? 0) - (b.defaultCi?.askedAt ?? 0)),
  ];
  const { used, limit } = budget.used().rest;
  const share = (limit * PRIVATE_SHARE * cycle.source.everyMinutes) / 60;
  const mostOf = ({ defaultCi }: StoredRepo) =>
    Math.min(
      Math.max(used + share, defaultCi === null ? limit * PRIVATE_SHARE : 0),
      limit * (1 - KEPT_FREE)
    );
  // A rerun of an older commit need not change the rollup of the branch head.
  const due = new Set(dueReadings(repos, cycle.source.everyMinutes, startedAt));
  // A right is missing for all the repositories of an owner: one that is still refused is enough to
  // know it, or each of them would cost a call in each cycle.
  const refused = new Set<string>();
  for (const repo of repos) {
    if (isPrivate(repo) && budget.used().rest.used >= mostOf(repo)) continue;
    const daily = repo.readAt !== null && due.has(repo);
    const owner = fold(repo.owner.login);
    if (!repo.branch || (!daily && !isBranchDue(repo, refused.has(owner)))) continue;
    const before = repo.defaultCi;
    if (deps.stores.forge.isHidden(repo.id)) continue;
    const read = await orUnreadable(cycle, repo, () =>
      connection.branchCi(repo, daily ? null : before)
    );
    if (!canSave(cycle, repo.id)) continue;
    if (read === null) {
      failed.add(repo.id);
      continue;
    }
    if (read.state === 'unknown') refused.add(owner);
    let { at } = read;
    if (read.state === 'failure' && at === null) {
      const same =
        before?.state === 'failure' &&
        before.branch?.head === repo.branch.head &&
        before.head === read.head;
      at = (same ? before.at : null) ?? startedAt;
    }
    deps.stores.forge.saveBranchCi(repo.id, { ...read, at, askedAt: startedAt });
  }
  return failed;
}

function isBranchDue({ branch, defaultCi }: StoredRepo, isRefused: boolean): boolean {
  if (branch === null) return false;
  if (defaultCi === null) return true;
  const { branch: before, state } = defaultCi;
  if (before?.name !== branch.name || before.head !== branch.head || before.ci !== branch.ci) {
    return true;
  }
  if (state === 'unknown') return !isRefused;
  return branch.head === null || branch.ci === 'pending' || state === 'pending';
}
