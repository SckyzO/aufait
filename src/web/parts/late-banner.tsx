import { AlertBanner } from '@sckyzo/cosmos-react';
import type { ViewContext } from '../../shared/api.ts';
import { useI18n } from '../i18n/index.ts';

/** One banner for each source whose figures are not to be trusted. */
export function LateBanner({ overview }: { overview: ViewContext }) {
  const { t, ago, date } = useI18n();
  return overview.sources
    .filter(({ late }) => late)
    .map(({ id, name, lastSuccessAt: at, problem }) => (
      <AlertBanner
        key={id}
        intent="danger"
        title={
          at === null
            ? t('source.late.never', { source: name })
            : t('source.late', { source: name, ago: ago(at, overview.now) })
        }
      >
        {problem && `${t(`source.problem.${problem}`)} `}
        {at === null ? t('source.late.never.body') : t('source.late.body', { date: date(at) })}
      </AlertBanner>
    ));
}
