import { AlertBanner } from '@sckyzo/cosmos-react';
import { useEffect, useRef } from 'react';
import type { Overview } from '../../shared/api.ts';
import { useI18n } from '../i18n/index.ts';
import { progressText } from './figures.ts';

type Sources = Overview['sources'];

/**
 * How far each first collection is. A screen reader hears that they start and that they end, not
 * each repository.
 */
export function FirstCollection({ all, collecting }: { all: Sources; collecting: Sources }) {
  const { t } = useI18n();
  const region = useRef<HTMLParagraphElement>(null);
  const awaited = useRef<string[]>([]);
  const names = collecting.map(({ name }) => name).join(', ');

  // Written once the region is there: what a region arrives with is not announced.
  useEffect(() => {
    let said = '';
    if (names) {
      awaited.current = collecting.map(({ id }) => id);
      said = t('first.start', { sources: names });
    } else if (awaited.current.length > 0) {
      // One that stopped on a problem has not ended well: its banner says it.
      const done = awaited.current.every((id) =>
        all.some((source) => source.id === id && source.lastSuccessAt !== null)
      );
      if (done) said = t('first.done');
      else awaited.current = [];
    }
    if (region.current!.textContent !== said) region.current!.textContent = said;
  });

  return (
    <>
      <p ref={region} role="status" className="sr-only" />
      {collecting.map(({ id, name, progress, problem }) => (
        <AlertBanner key={id} intent="info" role="none" title={name}>
          {progressText(progress, t) ?? t('sources.state.first.start')}
          {problem === 'rate_limited' && ` ${t('first.waiting')}`}
        </AlertBanner>
      ))}
    </>
  );
}
