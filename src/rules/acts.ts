import type { ForgeAct, HumanAct, Item, StoredAct } from '../shared/model.ts';

/** Forges do not tell logins apart by their case. */
const fold = (login: string): string => login.toLowerCase();

/**
 * The last act of each author, oldest first. One for each, and not only the last of all, so that a
 * robot named in the settings later uncovers the person before it.
 *
 * `read` is a complete reading of the item. `learntAt` is null for the first one: what was there
 * before I looked is no news.
 */
export function mergeActs(
  stored: StoredAct[],
  read: ForgeAct[],
  learntAt: number | null
): StoredAct[] {
  const last = new Map<string, ForgeAct>();
  for (const act of read) {
    const login = fold(act.by.login);
    if (act.at < (last.get(login)?.at ?? 0)) continue;
    last.delete(login); // back to the end: among equal dates, the last one said stays last
    last.set(login, act);
  }
  const known = new Map(stored.map((act) => [fold(act.by.login), act]));
  return [...last]
    .map(([login, act]) => {
      const before = known.get(login);
      // An older act than the one kept means that one was deleted: this one was there with it.
      const seen =
        before && (act.at < before.at || (act.at === before.at && act.kind === before.kind));
      return { ...act, knownAt: seen ? before.knownAt : (learntAt ?? act.at) };
    })
    .sort((a, b) => a.at - b.at);
}

export function lastActs(
  acts: StoredAct[],
  me: string,
  botNames: string[]
): Pick<Item, 'myLastAt' | 'lastHuman'> {
  const robots = new Set(botNames.map(fold));
  const myLogin = fold(me);
  let myLastAt: number | null = null;
  let lastHuman: HumanAct | null = null;
  for (const { at, knownAt, by, kind } of acts) {
    const login = fold(by.login);
    if (by.bot || robots.has(login)) continue;
    const byMe = login === myLogin;
    if (byMe && (myLastAt === null || at > myLastAt)) myLastAt = at;
    if (lastHuman === null || at >= lastHuman.at) lastHuman = { at, knownAt, byMe, kind };
  }
  return { myLastAt, lastHuman };
}
