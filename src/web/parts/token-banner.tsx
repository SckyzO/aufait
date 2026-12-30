import { AlertBanner, Link } from '@sckyzo/cosmos-react';
import { useSearch } from 'wouter';
import type { Overview } from '../../shared/api.ts';
import { pageHref } from '../filter.ts';
import { useI18n } from '../i18n/index.ts';
import { isDeadToken, progressText } from './figures.ts';

type Source = Overview['sources'][number];

/** One banner for all the tokens, in the order they are given. It cannot be closed. */
export function TokenBanner({ sources }: { sources: Source[] }) {
  const { t } = useI18n();
  if (sources.length === 0) return null;
  const dead = sources.some(isDeadToken);
  return (
    <AlertBanner
      intent={dead ? 'danger' : 'warning'}
      role={dead ? 'alert' : 'status'}
      title={t('tokens.title', { count: sources.length })}
      bodyAs="div"
    >
      <ul className="grid gap-2">
        {sources.map((source) => (
          <TokenLine key={source.id} source={source} />
        ))}
      </ul>
    </AlertBanner>
  );
}

function TokenLine({ source }: { source: Source }) {
  const { t, date } = useI18n();
  const search = useSearch();
  const { id, name, problem, lastSuccessAt, token } = source;
  const { expiry, expiresAt, approval, replacement } = token;
  const dead = isDeadToken(source);
  const expires = expiresAt === null ? '' : date(expiresAt);

  const said = [
    expiry === 'expired'
      ? t('sources.expiry.expired', { date: expires })
      : problem === 'unauthorized'
        ? t('tokens.refused')
        : problem === 'token_unreadable'
          ? t('source.problem.token_unreadable')
          : t('tokens.soon', { date: expires }),
  ];
  if (dead) {
    said.push(
      t('tokens.stopped'),
      lastSuccessAt === null
        ? (progressText(source.progress, t) ?? t('tokens.stopped.never'))
        : t('source.late.body', { date: date(lastSuccessAt) })
    );
  }
  if (replacement) {
    said.push(
      // Nothing has been counted yet.
      replacement.missing === 0
        ? t('tokens.pending.unchecked')
        : t('tokens.pending', { count: replacement.missing })
    );
  } else if (approval) {
    said.push(t('tokens.approval'));
  }

  // A token is pasted in one place only: the card of its source.
  const sources = pageHref('/settings/sources', search);
  const replace = `${sources}${sources.includes('?') ? '&' : '?'}replace=${encodeURIComponent(id)}`;
  const action = replacement ? 'tokens.view' : 'sources.replace';
  return (
    <li>
      {t('act.on', { action: name, title: said.join(' ') })}{' '}
      <Link
        href={replacement ? sources : replace}
        aria-label={t('act.on', { action: t(action), title: name })}
      >
        {t(replacement ? 'tokens.view' : 'sources.replace.submit')}
      </Link>
    </li>
  );
}
