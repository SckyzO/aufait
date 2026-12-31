/** From what is stored to what the rules read. It knows no forge. */
import { lastActs } from '../../rules/acts.ts';
import { followOf } from '../../rules/follow.ts';
import { spaceOf } from '../../rules/spaces.ts';
import { expiryOf } from '../../rules/tokens.ts';
import type { HumanAct, Item, Repo, Snapshot, SourceStatus } from '../../shared/model.ts';
import type { StoredItem, StoredRepo } from '../db/forge-data.ts';
import { hostOf, type Source } from '../db/sources.ts';
import type { Stores } from '../db/stores.ts';

/** Forges do not tell logins apart by their case. */
const sameLogin = (a: string, b: string | null): boolean => a.toLowerCase() === b?.toLowerCase();

// Closing is also how a maintainer clears what they never read.
const TAKING_PART: ReadonlySet<HumanAct['kind']> = new Set(['open', 'message', 'review', 'commit']);

/** `me`: the account of the source, null as long as the forge has not said. */
export function involvesMe(item: StoredItem, me: string | null): boolean {
  return (
    item.mine ||
    sameLogin(item.author.login, me) ||
    item.assignedAt !== null ||
    item.mentionedAt !== null ||
    item.reviewRequest !== null ||
    item.acts.some(({ by, kind }) => TAKING_PART.has(kind) && sameLogin(by.login, me))
  );
}

/** What is elsewhere is shown for my items, and is not followed. */
const isFollowed = ({ follow }: Pick<Repo, 'follow'>): boolean => follow !== 'elsewhere';

function toItem(item: StoredItem, repoUrl: string, me: string | null, botNames: string[]): Item {
  const { author, pr } = item;
  return {
    id: item.id,
    repoId: item.repoId,
    number: item.number,
    type: item.type,
    title: item.title,
    // Pull requests too: a forge sends on from there to their own page.
    url: `${repoUrl}/issues/${item.number}`,
    author: author.login,
    authorIsMe: sameLogin(author.login, me),
    authorIsBot: author.bot,
    involvesMe: involvesMe(item, me),
    state: item.state,
    draft: item.draft,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    closedAt: item.closedAt,
    assignedAt: item.assignedAt,
    reviewRequest: item.reviewRequest,
    mentionedAt: item.mentionedAt,
    ...lastActs(item.acts, me ?? '', botNames),
    pr: pr && {
      ci: pr.ci,
      conflictSince: pr.conflictSince,
      changesRequestedAt: pr.changesRequestedAt,
      approvedAt: pr.approvedAt,
      reviewRequired: pr.reviewRequired,
      reviewPending: pr.reviewPending,
    },
  };
}

function defaultCi({ branch, branchUnavailable, defaultCi: ci }: StoredRepo): Repo['defaultCi'] {
  if (branchUnavailable) return { state: 'unknown', at: null };
  if (branch === null) return { state: 'none', at: null };
  if (
    !ci ||
    ci.branch?.name !== branch.name ||
    ci.branch.head !== branch.head ||
    ci.branch.ci !== branch.ci
  ) {
    return { state: 'unknown', at: null };
  }
  return { state: ci.state, at: ci.at };
}

/** What the status of a source needs from each of its repositories in the snapshot. */
type Shown = Pick<Repo, 'follow' | 'readable'> & Pick<StoredRepo, 'readAt'>;

function statusOf(source: Source, repos: Shown[], now: number): SourceStatus {
  const full = repos.filter(({ follow }) => follow === 'full');
  return {
    id: source.id,
    name: source.name,
    kind: source.kind,
    paused: source.paused,
    lastSuccessAt: source.lastSuccessAt,
    unreadableRepos: repos.filter((repo) => isFollowed(repo) && !repo.readable).length,
    problem: source.problem,
    progress:
      source.lastSuccessAt === null
        ? { done: full.filter(({ readAt }) => readAt !== null).length, total: full.length }
        : null,
    token: {
      expiresAt: source.expiresAt,
      expiry: expiryOf(source.expiresAt, source.warnDays, now),
      approval: source.owners.some(({ kind }) => kind === 'org'),
      replacement: source.nextToken && { missing: source.nextMissing ?? 0 },
    },
  };
}

export function createSnapshot(stores: Stores, now: () => number): () => Snapshot {
  // Reading and parsing the items is what takes time. The rest is made again at each call: sources
  // and settings change without a new version, and the expiry of a token with the clock alone.
  let kept: { version: number; repos: StoredRepo[]; items: Map<string, StoredItem[]> } | null =
    null;

  function stored() {
    const version = stores.forge.version();
    if (kept?.version !== version) {
      const items = Map.groupBy(stores.forge.items(), (item) => item.repoId);
      kept = { version, repos: stores.forge.repos(), items };
    }
    return kept;
  }

  return () => {
    const { repos, items } = stored();
    const sources = new Map(
      stores.sources
        .all()
        .map((source) => [
          source.id,
          { source, host: hostOf(source.baseUrl), shown: [] as Shown[] },
        ])
    );
    const { repos: settings, rules } = stores.settings.get();
    const spaces = stores.spaces.all();
    const snapshot: Snapshot = {
      repos: [],
      items: [],
      spaces: spaces.map(({ id, name }) => ({ id, name })),
      sources: [],
    };

    for (const found of repos) {
      // Removing a source removes its repositories, and is a new version.
      const { source, host, shown } = sources.get(found.sourceId)!;
      const own = items.get(found.id) ?? [];
      const owner = source.owners.find(({ login }) => sameLogin(login, found.owner.login));
      const involved = own.some((item) => involvesMe(item, source.me));
      const follow = followOf(
        found,
        owner ?? null,
        found.choice,
        settings,
        source.addedAt,
        involved
      );
      if (follow === null) continue;

      const url = `${source.publicUrl}/${found.owner.login}/${found.name}`;
      snapshot.repos.push({
        id: found.id,
        sourceId: found.sourceId,
        owner: found.owner.login,
        name: found.name,
        url,
        follow,
        spaceId: spaceOf(found.choice.space, { host, login: found.owner.login }, spaces),
        pinned: found.choice.pinned,
        canAdmin: found.canAdmin,
        canMerge: found.canMerge,
        readable: found.readable,
        defaultCi: defaultCi(found),
      });
      shown.push({ follow, readable: found.readable, readAt: found.readAt });
      for (const item of own) snapshot.items.push(toItem(item, url, source.me, rules.botNames));
    }

    const at = now();
    snapshot.sources = [...sources.values()].map(({ source, shown }) =>
      statusOf(source, shown, at)
    );
    return snapshot;
  };
}

/** Followed repositories that the token in place reads and that `listed` lacks. */
export function missingRepos(
  stores: Stores,
  snapshot: Snapshot,
  sourceId: string,
  listed: ReadonlySet<string>
): number {
  // Only what the forge listed for it: a public project where I once wrote is in the list of no
  // token, and counting it would keep the old one in place for ever.
  const read = new Set(
    stores.forge
      .repos()
      .filter((repo) => repo.sourceId === sourceId && repo.listed)
      .map(({ id }) => id)
  );
  return snapshot.repos.filter(
    (repo) => read.has(repo.id) && isFollowed(repo) && repo.readable && !listed.has(repo.id)
  ).length;
}
