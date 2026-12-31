/** What the steps of a cycle share. */
import { DAY } from '../../rules/reasons.ts';
import type { Snapshot } from '../../shared/model.ts';
import type { StoredRepo } from '../db/forge-data.ts';
import type { Source } from '../db/sources.ts';
import type { Stores } from '../db/stores.ts';
import { type Connection, type Connector, ForgeError } from '../forges/connector.ts';
import type { CallKind } from '../forges/http.ts';
import type { Logger } from '../log.ts';
import { currentMarks } from '../marks.ts';
import type { Vault } from '../secrets.ts';
import type { AccountBudget, Budgets } from './budget.ts';

export type CollectDeps = {
  stores: Stores;
  snapshot: () => Snapshot; // the one of the process: it keeps what it has read
  vault: Vault;
  connectors: Record<string, Connector>;
  budgets: Budgets;
  now: () => number;
  log: Logger;
  signal: AbortSignal;
};

/** What the charts show, and the week that has begun. */
export const KEPT = 27 * 7 * DAY;

/** What one cycle has read and asked, for its line in the log. */
export type Tally = { repos: number; items: Set<string>; calls: Record<CallKind, number> };

/** What the steps of a cycle share, once the repositories are known. */
export type Cycle = {
  deps: CollectDeps;
  source: Source;
  startedAt: number;
  clockOffset: number; // add to local times to compare them to events on the forge
  connection: Connection;
  budget: AccountBudget;
  listed: ReadonlySet<string>; // the repositories that the forge has just listed
  /** The repositories of an owner are all gone: the token has lost them, nobody deleted them. */
  hasLost: boolean;
  full: ReadonlySet<string>; // the repositories followed in full
  tally: Tally;
};

/** Forges do not tell logins apart by their case. */
export const fold = (login: string): string => login.toLowerCase();

/** In the transaction that learnt the event, even if the next request fails. */
export function wake({ stores, snapshot, now }: CollectDeps, items: { id: string }[]): void {
  const snoozed = new Set(
    stores.marks
      .all()
      .filter((m) => m.snooze)
      .map((m) => m.itemId)
  );
  if (items.some(({ id }) => snoozed.has(id))) currentMarks(stores, snapshot(), now());
}

/**
 * What may be asked about. Not what the forge has just left out: it would answer that it is gone.
 * Nor what I hide.
 */
export const readableRepos = ({ deps, source, listed }: Cycle): StoredRepo[] =>
  deps.stores.forge
    .repos()
    .filter(
      (repo) =>
        repo.sourceId === source.id &&
        (listed.has(repo.id) || !repo.listed) &&
        repo.choice.follow !== 'hidden'
    );

/** A transfer or an imported choice can make an answer obsolete while the forge is working. */
export function canSave({ deps, source }: Cycle, repoId: string): boolean {
  const { forge } = deps.stores;
  return forge.belongsTo(repoId, source.id) && !forge.isHidden(repoId);
}

/** What fails for one repository only makes it unreadable. The rest is the same for all of them. */
export async function orUnreadable<T>(
  cycle: Cycle,
  repo: StoredRepo,
  read: () => Promise<T>
): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof ForgeError)) throw error;
    if (error.problem !== 'no_access' && error.problem !== 'forge_error') throw error;
    const { stores, log } = cycle.deps;
    log.warn('repo_unreadable', { repo: repo.id, error });
    if (canSave(cycle, repo.id)) stores.forge.setReadable(repo.id, false);
    return null;
  }
}
