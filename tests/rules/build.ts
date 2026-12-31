import type { RuleOptions } from '../../src/rules/reasons.ts';
import { buildView } from '../../src/rules/view.ts';
import type { SubsetKey } from '../../src/shared/api.ts';
import type {
  HumanAct,
  Item,
  PullState,
  Repo,
  Snapshot,
  SourceStatus,
} from '../../src/shared/model.ts';
import { DEFAULT_SETTINGS } from '../../src/shared/settings.ts';

export const D = 86_400_000;
export const NOW = Date.UTC(2026, 0, 15, 12);
export const OPT: RuleOptions = { ...DEFAULT_SETTINGS.rules, now: NOW };

type Act = Omit<HumanAct, 'knownAt'> & { knownAt?: number };
/** What a case says about an item. An activity is known as soon as it happens, unless it says so. */
export type ItemFields = Partial<Omit<Item, 'lastHuman'>> & { lastHuman?: Act | null };

/** An issue a stranger opened yesterday, in a repository I follow in full and administer. */
export function mk(item: ItemFields = {}, repo: Partial<Repo> = {}): [Item, Repo] {
  const createdAt = item.createdAt ?? NOW - D;
  const { lastHuman = { at: createdAt, byMe: false, kind: 'open' }, ...fields } = item;
  return [
    {
      id: 'forge.example/1#1',
      repoId: 'forge.example/1',
      number: 1,
      type: 'issue',
      title: 'Something to look at',
      url: 'https://forge.example/acme/widget/1',
      author: 'stranger',
      authorIsMe: false,
      authorIsBot: false,
      involvesMe: false,
      state: 'open',
      draft: false,
      createdAt,
      updatedAt: createdAt,
      closedAt: null,
      assignedAt: null,
      reviewRequest: null,
      mentionedAt: null,
      myLastAt: null,
      lastHuman: lastHuman && { knownAt: lastHuman.at, ...lastHuman },
      pr: null,
      ...fields,
    },
    {
      id: 'forge.example/1',
      sourceId: 'source',
      owner: 'acme',
      name: 'widget',
      url: 'https://forge.example/acme/widget',
      follow: 'full',
      spaceId: null,
      pinned: false,
      canAdmin: true,
      canMerge: true,
      readable: true,
      defaultCi: { state: 'success', at: NOW - D },
      ...repo,
    },
  ];
}

/** Green, without conflict or review. */
export const pull = (p: Partial<PullState> = {}): PullState => ({
  ci: { state: 'success', at: NOW - D },
  conflictSince: null,
  changesRequestedAt: null,
  approvedAt: null,
  reviewRequired: false,
  reviewPending: false,
  ...p,
});

export const mine: ItemFields = {
  authorIsMe: true,
  myLastAt: NOW - 5 * D,
  lastHuman: { at: NOW - 5 * D, byMe: true, kind: 'open' },
};

export const other = (days: number, kind: HumanAct['kind'] = 'message'): ItemFields => ({
  lastHuman: { at: NOW - days * D, byMe: false, kind },
});

export type Input = Parameters<typeof buildView>[0];

export const SOURCE: SourceStatus = {
  id: 'source',
  name: 'Forge',
  kind: 'forgejo',
  paused: false,
  lastSuccessAt: NOW,
  unreadableRepos: 0,
  problem: null,
  progress: null,
  token: { expiresAt: null, expiry: 'unknown', approval: false, replacement: null },
};
export const PERSONAL = { id: 's1', name: 'Personal' };
export const WORK = { id: 's2', name: 'Work' };

/** Each repository with its items, whose ids follow from their place. */
export function world(...repos: [Partial<Repo>, ItemFields[]][]): Snapshot {
  const built = repos.map(([fields, items], r) => {
    const id = `forge.example/${r}`;
    const [, repo] = mk({}, { id, name: `repo-${r}`, ...fields });
    const own = items.map(
      (item, i) => mk({ id: `${id}#${i}`, repoId: id, number: i, title: `${r}/${i}`, ...item })[0]
    );
    return { repo, items: own };
  });
  return {
    repos: built.map(({ repo }) => repo),
    items: built.flatMap(({ items }) => items),
    spaces: [PERSONAL, WORK],
    sources: [SOURCE],
  };
}

export const viewOf = (snapshot: Snapshot, more: Partial<Input> = {}) =>
  buildView({
    snapshot,
    marks: [],
    visitRef: NOW - 2 * D,
    options: OPT,
    spaceId: null,
    weeks: 12,
    lateMinutes: DEFAULT_SETTINGS.alerts.lateMinutes,
    demo: false,
    ...more,
  });
export type View = ReturnType<typeof viewOf>;

export const titles = (view: View, key: SubsetKey) =>
  view.select(key).items.map(({ title }) => title);

export const bot = (more: ItemFields = {}): ItemFields => ({
  type: 'pr',
  authorIsBot: true,
  pr: pull(),
  ...more,
});
export const closed = (at: number, more: ItemFields = {}): ItemFields => ({
  state: 'closed',
  createdAt: NOW - 200 * D,
  closedAt: at,
  updatedAt: at,
  ...more,
});
