import {
  AlertBanner,
  Button,
  ConfirmationModal,
  ErrorState,
  LoadingState,
  SectionCard,
} from '@sckyzo/cosmos-react';
import { Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { SourceView } from '../../../shared/sources.ts';
import {
  useChangeSource,
  useCollectNow,
  useDeleteSource,
  useNextToken,
  useSession,
  useSources,
} from '../../api.ts';
import { errorText, problemText } from '../../error-text.ts';
import { useI18n } from '../../i18n/index.ts';
import { AddSource, EditSource } from './source-form.tsx';
import { TokenForm } from './token-form.tsx';

type State = 'ok' | 'paused' | 'replace' | 'pending' | 'problem' | 'first' | 'waiting' | 'late';

/** The one thing to say first of a source. */
export function sourceState(source: SourceView, now: number, lateMinutes: number): State {
  const { paused, problem, progress, lastSuccessAt, token } = source;
  if (paused) return 'paused';
  if (problem === 'unauthorized' || problem === 'token_unreadable' || token.expiry === 'expired') {
    return 'replace';
  }
  // Saved to wait for the approval, as the form offers: nothing is wrong yet.
  if (problem === 'no_access' && lastSuccessAt === null) return 'pending';
  if (problem) return 'problem';
  if (progress) return 'first';
  if (lastSuccessAt === null) return 'waiting';
  return now - lastSuccessAt > lateMinutes * 60_000 ? 'late' : 'ok';
}

export function SourcesPage({ lateMinutes }: { lateMinutes: number }) {
  const i18n = useI18n();
  const { t } = i18n;
  const demo = useSession().data?.demo ?? false;
  const sources = useSources();
  const [adding, setAdding] = useState<boolean>();
  const [refused, setRefused] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const [asked, setAsked] = useState(false);
  const cancelled = useRef(false);
  const list = sources.data;

  // Decided once: the form must not appear or leave while something is typed in it.
  if (adding === undefined && list) setAdding(!demo && list.length === 0);

  // The button is only drawn once the form is gone.
  useEffect(() => {
    if (!adding && cancelled.current) addButton.current?.focus();
    cancelled.current = false;
  }, [adding]);

  if (!list) {
    return sources.error ? (
      <ErrorState
        title={t('problem.sources')}
        description={errorText(sources.error, i18n)}
        onRetry={() => void sources.refetch()}
      />
    ) : (
      <LoadingState />
    );
  }

  return (
    <>
      {sources.error && (
        <AlertBanner intent="danger" title={t('problem.sources')}>
          {errorText(sources.error, i18n)}
        </AlertBanner>
      )}
      {list.map((source) => (
        <SourceCard
          key={source.id}
          source={source}
          demo={demo}
          now={sources.dataUpdatedAt}
          lateMinutes={lateMinutes}
          focus={added === source.id}
          onDeleted={() => addButton.current?.focus()}
        />
      ))}
      {adding ? (
        <AddSource
          focus={asked}
          onAdded={(id) => {
            setAdding(false);
            setAdded(id);
          }}
          onCancel={
            list.length > 0
              ? () => {
                  cancelled.current = true;
                  setAdding(false);
                }
              : undefined
          }
        />
      ) : (
        <div className="grid justify-items-start gap-3">
          <Button
            ref={addButton}
            icon={Plus}
            onClick={() => {
              if (demo) return setRefused(true);
              setAsked(true);
              setAdding(true);
            }}
          >
            {t('sources.add')}
          </Button>
          {refused && <AlertBanner intent="warning">{t('error.demo')}</AlertBanner>}
        </div>
      )}
    </>
  );
}

type CardProps = {
  source: SourceView;
  demo: boolean;
  now: number;
  lateMinutes: number;
  focus: boolean;
  onDeleted: () => void;
};

function SourceCard({ source, demo, now, lateMinutes, focus, onDeleted }: CardProps) {
  const i18n = useI18n();
  const { t, date } = i18n;
  const [open, setOpen] = useState<'edit' | 'token' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [refused, setRefused] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const change = useChangeSource(source.id);
  const collect = useCollectNow(source.id);
  const remove = useDeleteSource(source.id);
  const next = useNextToken(source.id);
  const state = sourceState(source, now, lateMinutes);
  const { token, quota, problem } = source;
  const failure = change.error ?? collect.error ?? remove.error ?? next.error;

  useEffect(() => {
    if (focus) title.current?.focus();
  }, [focus]);

  // Of a problem, its own text says it all.
  const sentence =
    state === 'problem' || state === 'pending'
      ? null
      : state !== 'first'
        ? t(`sources.state.${state}`)
        : source.progress && source.progress.total > 0
          ? t('sources.state.first', source.progress)
          : t('sources.state.first.start');

  const facts: [string, string | null][] = [
    [
      t('sources.last'),
      source.lastSuccessAt === null ? t('sources.last.never') : date(source.lastSuccessAt),
    ],
    [
      t('sources.unreadable'),
      source.unreadableRepos > 0 ? i18n.number(source.unreadableRepos) : null,
    ],
    [t('sources.account'), source.me],
    [t('sources.rights'), source.rights && t(`sources.rights.${source.rights}`)],
    [
      t('sources.expiry'),
      token.expiresAt === null ? null : t('sources.expiry.on', { date: date(token.expiresAt) }),
    ],
    [
      t('sources.quota'),
      quota &&
        [t('sources.quota.graphql', quota.graphql), t('sources.quota.rest', quota.rest)].join(', '),
    ],
    [
      t('sources.owned'),
      source.owners.map(({ login, mode }) => `${login} (${t(`sources.mode.${mode}`)})`).join(', '),
    ],
  ];

  const action = (label: string) => ({
    variant: 'secondary' as const,
    size: 'sm' as const,
    'aria-label': t('act.on', { action: label, title: source.name }),
    children: label,
  });
  /** The forms that write are not offered to a demonstration: they would pretend. */
  const toggle = (form: 'edit' | 'token') => () =>
    demo ? setRefused(true) : setOpen(open === form ? null : form);

  return (
    <SectionCard as="h2" title={source.name} titleRef={title}>
      <div className="grid gap-4">
        {state === 'replace' || state === 'problem' || state === 'late' ? (
          <AlertBanner intent={state === 'late' ? 'warning' : 'danger'} role="none">
            {sentence && `${sentence} `}
            {problem && problemText(problem, i18n)}
            {token.expiry === 'expired' &&
              token.expiresAt !== null &&
              ` ${t('sources.expiry.expired', { date: date(token.expiresAt) })}`}
          </AlertBanner>
        ) : state === 'pending' ? (
          <AlertBanner intent="info" role="none" title={t('sources.pending.title')}>
            {t('sources.pending.card')}
          </AlertBanner>
        ) : (
          <p className="text-sm font-medium">{sentence}</p>
        )}
        {token.expiry === 'soon' && token.expiresAt !== null && (
          <AlertBanner intent="warning" role="none">
            {t('sources.expiry.soon', { date: date(token.expiresAt) })}
          </AlertBanner>
        )}
        {token.replacement && (
          <AlertBanner intent="info" role="none" bodyAs="div">
            <p>{t('sources.replace.pending', { count: token.replacement.missing })}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" onClick={() => next.mutate('use')}>
                {t('sources.replace.use')}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => next.mutate('drop')}>
                {t('sources.replace.drop')}
              </Button>
            </div>
          </AlertBanner>
        )}
        <dl className="grid gap-1 text-sm">
          {facts.map(
            ([term, value]) =>
              value && (
                <div key={term} className="flex flex-wrap gap-x-2">
                  <dt className="text-gray-600 dark:text-gray-400">{term}</dt>
                  <dd className="min-w-0 font-medium break-words">{value}</dd>
                </div>
              )
          )}
        </dl>
        <div className="flex flex-wrap gap-2">
          {!source.paused && (
            <Button {...action(t('sources.refresh'))} onClick={() => collect.mutate()} />
          )}
          <Button
            {...action(t(source.paused ? 'sources.resume' : 'sources.pause'))}
            onClick={() => change.mutate({ paused: !source.paused })}
          />
          <Button
            {...action(t('sources.edit'))}
            ref={editButton}
            aria-expanded={open === 'edit'}
            onClick={toggle('edit')}
          />
          <Button
            {...action(t('sources.replace'))}
            aria-expanded={open === 'token'}
            onClick={toggle('token')}
          />
          <Button {...action(t('sources.delete'))} onClick={() => setConfirming(true)} />
        </div>
        <p role="status" className="text-sm empty:hidden">
          {collect.isSuccess && t('sources.refreshed')}
        </p>
        {refused && <AlertBanner intent="warning">{t('error.demo')}</AlertBanner>}
        {failure && <AlertBanner intent="danger">{errorText(failure, i18n)}</AlertBanner>}
        {open === 'edit' && (
          <EditSource
            source={source}
            onDone={() => {
              setOpen(null);
              editButton.current?.focus();
            }}
          />
        )}
        {open === 'token' && <TokenForm source={source} />}
      </div>
      <ConfirmationModal
        open={confirming}
        intent="danger"
        hideSave
        title={t('sources.delete.title', { source: source.name })}
        message={t('sources.delete.body')}
        labels={{ stay: t('sources.cancel'), discard: t('sources.delete') }}
        onClose={() => setConfirming(false)}
        onDiscard={() => {
          setConfirming(false);
          remove.mutate(undefined, { onSuccess: onDeleted });
        }}
      />
    </SectionCard>
  );
}
