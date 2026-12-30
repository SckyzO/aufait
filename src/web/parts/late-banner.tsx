import { AlertBanner, Link } from '@sckyzo/cosmos-react';
import { useSearch } from 'wouter';
import type { Overview } from '../../shared/api.ts';
import { pageHref } from '../filter.ts';
import { useI18n } from '../i18n/index.ts';
import { progressText } from './figures.ts';

type Sources = Overview['sources'];

/** One banner for each source whose figures are not to be trusted. */
export function LateBanner({ sources, now }: { sources: Sources; now: number }) {
  const { t, ago, date } = useI18n();
  return sources.map(({ id, name, lastSuccessAt: at, problem, progress }) => (
    <AlertBanner
      key={id}
      intent="danger"
      title={
        at === null
          ? t('source.late.never', { source: name })
          : t('source.late', { source: name, ago: ago(at, now) })
      }
    >
      {problem && `${t(`source.problem.${problem}`)} `}
      {at !== null
        ? t('source.late.body', { date: date(at) })
        : (progressText(progress, t) ?? t('source.late.never.body'))}
    </AlertBanner>
  ));
}

/** Access can be missing for just one owner. */
export function NoAccessBanner({ sources }: { sources: Sources }) {
  const { t, date } = useI18n();
  const search = useSearch();
  return sources.map(({ id, name, lastSuccessAt: at, progress }) => (
    <AlertBanner key={id} intent={at === null ? 'info' : 'warning'} role="status" title={name}>
      {at === null
        ? t('source.no_access.never')
        : `${t('source.no_access')} ${t('source.late.body', { date: date(at) })}`}{' '}
      {progressText(progress, t)}{' '}
      <Link href={pageHref('/settings/sources', search)}>{t('source.no_access.link')}</Link>
    </AlertBanner>
  ));
}
