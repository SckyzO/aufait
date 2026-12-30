import type { SourceStatus } from '../shared/model.ts';
import { ApiError } from './api.ts';
import type { I18n } from './i18n/index.ts';

/** What happened with a forge, then what to do about it. */
export function problemText(
  problem: NonNullable<SourceStatus['problem']>,
  { t, date }: I18n,
  resumeAt?: number
): string {
  const todo =
    problem === 'rate_limited' && resumeAt !== undefined
      ? t('sources.todo.rate_limited.until', { date: date(resumeAt) })
      : t(`sources.todo.${problem}`);
  return `${t(`source.problem.${problem}`)} ${todo}`;
}

export function errorText(error: Error, i18n: I18n): string {
  const { t, wait } = i18n;
  if (!(error instanceof ApiError)) return t('error.internal');
  if (error.problem) return problemText(error.problem, i18n, error.resumeAt);
  return t(`error.${error.code}`, { wait: wait(error.retryAfter) });
}
