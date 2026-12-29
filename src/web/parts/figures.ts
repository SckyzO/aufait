import type { Overview, RepoRow, RepoState } from '../../shared/api.ts';
import type { I18n } from '../i18n/index.ts';

const NEXT_REPOS = 5;
const byName = new Intl.Collator('en');

/** Where to look once "Needs you" is dealt with: what fails, then what is worth watching. */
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

/** An unreadable repository keeps what was last known of it. Without anything, it is not calm. */
export const stateOf = ({ state, readable }: RepoRow): RepoState | 'unknown' =>
  readable || state !== 'calm' ? state : 'unknown';

/** Why the repository is in its state. A CI that could not be read is never left unsaid. */
export function repoText(repo: RepoRow, { t }: I18n): string {
  const lastKnown = repo.ciUnknown && repo.reasons.some(({ code }) => code === 'ci_failed');
  const texts = repo.reasons.map(({ code, count }) =>
    code === 'ci_failed' && lastKnown ? t('repo.ci_last_known') : t(`repoReason.${code}`, { count })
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
export function repoDetail(repo: RepoRow, i18n: I18n): string {
  const text = repoText(repo, i18n);
  const isLabel = text === i18n.t(`state.${repo.state}`);
  return isLabel ? i18n.t('repo.open', { count: repo.open }) : text;
}

type Sources = Overview['sources'];
const active = (sources: Sources) => sources.filter(({ paused }) => !paused);

/** Saying that a list is empty is a promise: it takes sources, all of them up to date. */
export const isComplete = (sources: Sources): boolean =>
  active(sources).length > 0 && !sources.some(({ late }) => late);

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
