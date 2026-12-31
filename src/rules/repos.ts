import type { RepoReason, RepoRow, RepoState } from '../shared/api.ts';
import type { CiState, Item, Repo } from '../shared/model.ts';
import type { Placement } from './lists.ts';
import { DAY, type RuleOptions } from './reasons.ts';

export type Placed = { item: Item; placement: Placement };

// A single quiet item is ordinary: it takes several to look at the repository.
const IDLE_ITEMS = 2;

const STATES: Record<RepoReason, RepoState> = {
  todo: 'todo',
  ci_failed: 'ci_failed',
  pr_blocked: 'watch',
  bot_failed: 'watch',
  idle: 'watch',
};

export const ciFailed = (item: Item): boolean => item.pr?.ci.state === 'failure';

/** `tickets` and `updates` are what is open and counts here: from people, then from robots. */
export function repoState(
  repo: Repo,
  tickets: Placed[],
  updates: Item[],
  opt: RuleOptions
): Pick<RepoRow, 'state' | 'reasons' | 'ciUnknown'> {
  const followsCi = repo.follow === 'full';
  const ciUnknown = !repo.readable || (followsCi && repo.defaultCi.state === 'unknown');
  // A failed reading erases nothing: what was last known as red stays red, and `ciUnknown` says so.
  const branchFailed = followsCi && repo.defaultCi.state === 'failure';
  const idle = tickets.filter(({ item }) => opt.now - item.updatedAt >= opt.watchDays * DAY).length;

  // The first reason gives the state: this order is part of the rules.
  const counts: [RepoReason, number][] = [
    ['todo', tickets.filter(({ placement }) => placement.list === 'todo').length],
    ['ci_failed', branchFailed ? 1 : 0],
    ['pr_blocked', tickets.filter(({ item }) => !item.draft && ciFailed(item)).length],
    ['bot_failed', updates.filter(ciFailed).length],
    ['idle', idle >= IDLE_ITEMS ? idle : 0],
  ];
  const reasons = counts.flatMap(([code, count]) => (count > 0 ? [{ code, count }] : []));

  const main = reasons[0];
  const quiet = tickets.length + updates.length > 0 ? 'open' : 'calm';
  return { state: main ? STATES[main.code] : quiet, reasons, ciUnknown };
}

/** A failed reading erases nothing: what was last known as red stays red, not what was green. */
export function ciOf({ follow, readable, defaultCi }: Repo): CiState {
  if (follow !== 'full') return 'unknown';
  return readable || defaultCi.state === 'failure' ? defaultCi.state : 'unknown';
}
