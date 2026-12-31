import type { Overview, RepoRow, RepoState } from '../../shared/api.ts';
import type { I18n } from '../i18n/index.ts';

const NEXT_REPOS = 5;
const byName = new Intl.Collator('en');

/** Where to look once "Needs action" is dealt with: what fails, then what is worth watching. */
export function nextRepos(repos: RepoRow[]): RepoRow[] {
  const rank = ({ state }: RepoRow) => (state === 'ci_failed' ? 0 : 1);
  return repos
    .filter(({ state }) => state === 'ci_failed' || state === 'watch')
    .sort(
      (a, b) =>
        rank(a) - rank(b) || b.reasons.length - a.reasons.length || byName.compare(a.name, b.name)
    )
    .slice(0, NEXT_REPOS);
}

/** What was not read does not show as fine. Anything already known of a repository stays. */
export const stateOf = ({ state, ciUnknown }: RepoRow): RepoState | 'unknown' =>
  ciUnknown && state === 'calm' ? 'unknown' : state;

/** Why the repository is in its state. A CI that could not be read is never left unsaid. */
export function repoText(repo: RepoRow, { t }: I18n, watchDays: number): string {
  const lastKnown = repo.ciUnknown && repo.reasons.some(({ code }) => code === 'ci_failed');
  const texts = repo.reasons.map(({ code, count }) =>
    code === 'ci_failed' && lastKnown
      ? t('repo.ci_last_known')
      : t(`repoReason.${code}`, { count, days: watchDays })
  );
  if (texts.length === 0) {
    if (repo.open > 0) texts.push(t('repo.open', { count: repo.open }));
    else if (repo.bots > 0) texts.push(t('repo.bots', { count: repo.bots }));
    else if (repo.readable) texts.push(t('state.calm'));
  }
  if (!repo.readable) texts.unshift(t('repo.unreadable'));
  if (repo.ciUnknown && !lastKnown) texts.push(t('repo.ci_unknown'));
  return texts.join(', ');
}

/** What to add beside the label of the state: how much is open, rather than the same words again. */
export function repoDetail(repo: RepoRow, i18n: I18n, watchDays: number): string {
  const text = repoText(repo, i18n, watchDays);
  const isLabel = text === i18n.t(`state.${repo.state}`);
  if (!isLabel) return text;
  return repo.open > 0 ? i18n.t('repo.open', { count: repo.open }) : '';
}

type Sources = Overview['sources'];
type Source = Sources[number];
const active = (sources: Sources) => sources.filter(({ paused }) => !paused);

export function progressText(progress: Source['progress'], t: I18n['t']): string | null {
  return progress && progress.total > 0
    ? t('sources.state.first', { count: progress.done, total: progress.total })
    : null;
}

/** Nothing moves until it is replaced. */
export const isDeadToken = ({ problem, token }: Source): boolean =>
  problem === 'unauthorized' || problem === 'token_unreadable' || token.expiry === 'expired';

/** Saying that a list is empty is a promise: it takes sources, all of them up to date. */
export const isComplete = (sources: Sources): boolean =>
  active(sources).length > 0 &&
  // A token past its date stops the figures before its source is late.
  !active(sources).some((source) => source.late || isDeadToken(source));

export const isCalm = ({ boxes, sources }: Overview): boolean =>
  boxes.todo.count === 0 && isComplete(sources);

/** The figures are as old as the source furthest behind. Null when one was never read. */
export function syncedAt(sources: Sources): number | null {
  const dates = active(sources).map(({ lastSuccessAt }) => lastSuccessAt);
  return dates.reduce<number | null>(
    (oldest, at) => (oldest === null || at === null ? null : Math.min(oldest, at)),
    dates[0] ?? null
  );
}

export const unreadable = (sources: Sources): number =>
  sources.reduce((total, { unreadableRepos }) => total + unreadableRepos, 0);

/** The quota stops a first collection of any size: it goes on by itself, so nothing is wrong. */
const isFirstCollection = ({ lastSuccessAt, problem }: Source): boolean =>
  lastSuccessAt === null && (problem === null || problem === 'rate_limited');

/** A warning before expiry still matters while a collection is under way or lacks access. */
export function notices(sources: Sources) {
  const tokens: Source[] = [];
  const first: Source[] = [];
  const noAccess: Source[] = [];
  const late: Source[] = [];
  for (const source of active(sources)) {
    if (isDeadToken(source)) {
      tokens.push(source);
      continue;
    }
    if (source.token.expiry === 'soon') tokens.push(source);
    if (isFirstCollection(source)) first.push(source);
    else if (source.problem === 'no_access') noAccess.push(source);
    else if (source.late) late.push(source);
  }
  // The dead first, then what takes time to replace, then by date.
  const date = ({ token }: Source) => token.expiresAt ?? Number.MAX_SAFE_INTEGER;
  tokens.sort(
    (a, b) =>
      Number(isDeadToken(b)) - Number(isDeadToken(a)) ||
      Number(b.token.approval) - Number(a.token.approval) ||
      date(a) - date(b)
  );
  return { tokens, late, noAccess, first };
}

/** In milliseconds. A first collection fills the page as it goes. */
export const figuresEvery = (sources: Sources): number =>
  // Nothing moves while the quota is spent.
  active(sources).some((source) => isFirstCollection(source) && source.problem === null)
    ? 5_000
    : 60_000;
