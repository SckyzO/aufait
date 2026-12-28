import { RULE_DEFAULTS, type RuleOptions } from '../../src/rules/reasons.ts';
import type { HumanAct, Item, PullState, Repo } from '../../src/shared/model.ts';

export const D = 86_400_000;
export const NOW = Date.UTC(2026, 0, 15, 12);
export const OPT: RuleOptions = { ...RULE_DEFAULTS, now: NOW };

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
