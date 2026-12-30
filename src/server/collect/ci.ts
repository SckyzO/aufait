/** The states of CI, of the open pull requests and of the default branches. */
import type { StoredRepo } from '../db/forge-data.ts';
import { type Cycle, fold, orUnreadable, readableRepos, wake } from './context.ts';
import { dueReadings } from './full.ts';
import { saveItems, toCheck } from './items.ts';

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
    const read = await connection.items(changed.map(({ ref }) => ref));
    const mine = new Set(changed.filter(({ ref }) => pulls.get(ref)?.mine).map(({ ref }) => ref));
    await saveItems(cycle, read, mine);
  }
  deps.stores.atomic(() => {
    const updates = checks.flatMap(({ ref, ...check }) => {
      const { id, pr, repoId } = pulls.get(ref)!;
      if (pr?.head !== check.head || !forge.belongsTo(repoId, cycle.source.id)) return [];
      return { id, ...toCheck(pr, check, startedAt + cycle.clockOffset) };
    });
    forge.saveChecks(updates);
    wake(deps, updates);
  });
}

/** Returns the repositories that failed: they are not worth another call in this cycle. */
export async function readBranches(cycle: Cycle): Promise<Set<string>> {
  const { deps, connection, full, startedAt } = cycle;
  const failed = new Set<string>();
  const repos = readableRepos(cycle).filter(({ id }) => full.has(id));
  // A rerun of an older commit need not change the rollup of the branch head.
  const due = new Set(dueReadings(repos, cycle.source.everyMinutes, startedAt));
  // A right is missing for all the repositories of an owner: one that is still refused is enough to
  // know it, or each of them would cost a call in each cycle.
  const refused = new Set<string>();
  for (const repo of repos) {
    const daily = repo.readAt !== null && due.has(repo);
    const owner = fold(repo.owner.login);
    if (!repo.branch || (!daily && !isBranchDue(repo, refused.has(owner)))) continue;
    const read = await orUnreadable(cycle, repo, () => connection.branchCi(repo));
    if (!deps.stores.forge.belongsTo(repo.id, cycle.source.id)) continue;
    if (read === null) {
      failed.add(repo.id);
      continue;
    }
    if (read.state === 'unknown') refused.add(owner);
    let { at } = read;
    if (read.state === 'failure' && at === null) {
      const before = repo.defaultCi;
      const same = before?.state === 'failure' && before.branch?.head === repo.branch?.head;
      at = (same ? before.at : null) ?? startedAt;
    }
    deps.stores.forge.saveBranchCi(repo.id, { state: read.state, at });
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
  return branch.ci === 'pending' || state === 'pending';
}
