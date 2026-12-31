import {
  AlertBanner,
  Button,
  ConfirmationModal,
  ErrorState,
  LoadingState,
  PasswordInput,
  SectionCard,
} from '@sckyzo/cosmos-react';
import { type FormEvent, type RefObject, useRef, useState } from 'react';
import { PASSWORD_MIN } from '../../../shared/api.ts';
import {
  ApiError,
  useChangePassword,
  useCloseOtherSessions,
  useOtherSessions,
  useSession,
} from '../../api.ts';
import { errorText } from '../../error-text.ts';
import { useI18n } from '../../i18n/index.ts';

export function SecurityPage() {
  const { t } = useI18n();
  const mode = useSession().data?.mode;

  if (mode !== 'password') {
    return (
      <SectionCard as="h2" title={t('password')}>
        <p className="text-sm">{t(mode === 'proxy' ? 'security.proxy' : 'security.demo')}</p>
      </SectionCard>
    );
  }
  return (
    <>
      <ChangePassword />
      <OtherSessions />
    </>
  );
}

type Field = 'current' | 'next' | 'again';

/*
 * The fields keep their own values, as that of a token does: React state would write them in the
 * markup, and would keep them after the fields are emptied.
 */
function ChangePassword() {
  const i18n = useI18n();
  const { t } = i18n;
  const change = useChangePassword();
  const current = useRef<HTMLInputElement>(null);
  const next = useRef<HTMLInputElement>(null);
  const again = useRef<HTMLInputElement>(null);
  const fields: Record<Field, RefObject<HTMLInputElement | null>> = { current, next, again };
  const [mistake, setMistake] = useState<Field | null>(null);

  const read = (field: Field) => fields[field].current?.value ?? '';
  const findMistake = (): Field | null => {
    if (read('current') === '') return 'current';
    if (read('next').length < PASSWORD_MIN) return 'next';
    return read('again') === read('next') ? null : 'again';
  };

  // Worked out at each render, so that it follows the language.
  const problem = ((): { field: Field | null; text: string } | null => {
    if (mistake === 'current') return { field: mistake, text: t('password.missing') };
    if (mistake === 'next') {
      return { field: mistake, text: t('setup.password.short', { min: PASSWORD_MIN }) };
    }
    if (mistake === 'again') return { field: mistake, text: t('security.again.different') };
    if (!change.error) return null;
    return { field: fieldOf(change.error), text: errorText(change.error, i18n) };
  })();
  const field = (name: Field) => ({
    ref: fields[name],
    name,
    required: true,
    error: problem?.field === name ? problem.text : undefined,
    onChange: () => {
      setMistake(null);
      // Not while it is being sent: its answer would be lost.
      if (!change.isPending) change.reset();
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (change.isPending) return;
    change.reset();
    const found = findMistake();
    setMistake(found);
    if (found) return fields[found].current?.focus();
    change.mutate(() => ({ current: read('current'), next: read('next') }), {
      onSuccess: () => {
        for (const { current: input } of Object.values(fields)) if (input) input.value = '';
      },
      onError: (error) => {
        const wrong = fieldOf(error);
        if (wrong) fields[wrong].current?.focus();
      },
    });
  };

  return (
    <SectionCard as="h2" title={t('security.password.title')}>
      <form onSubmit={submit} noValidate className="grid gap-4">
        <p className="text-sm">{t('security.password.help')}</p>
        <PasswordInput
          {...field('current')}
          label={t('security.current')}
          autoComplete="current-password"
        />
        <PasswordInput
          {...field('next')}
          label={t('security.next')}
          description={t('setup.password.help', { min: PASSWORD_MIN })}
          autoComplete="new-password"
        />
        <PasswordInput
          {...field('again')}
          label={t('security.again')}
          autoComplete="new-password"
        />
        <Button type="submit" loading={change.isPending} className="justify-self-start">
          {t('security.submit')}
        </Button>
        {problem?.field === null && (
          <AlertBanner intent="danger" role="none">
            {problem.text}
          </AlertBanner>
        )}
        {/* The focus may already be in the field, whose description is then not read again. */}
        <p role="alert" className="sr-only">
          {problem?.text}
        </p>
        <p role="status" className="text-sm empty:hidden">
          {change.isSuccess && !problem && t('security.done')}
        </p>
      </form>
    </SectionCard>
  );
}

/** The field that an answer of the server is about, or null if it is about none. */
function fieldOf(error: Error): Field | null {
  if (!(error instanceof ApiError)) return null;
  if (error.code === 'wrong_password' || error.code === 'throttled') return 'current';
  return error.code === 'invalid_input' ? 'next' : null;
}

function OtherSessions() {
  const i18n = useI18n();
  const { t } = i18n;
  const others = useOtherSessions();
  const close = useCloseOtherSessions();
  const title = useRef<HTMLHeadingElement>(null);
  const [confirming, setConfirming] = useState(false);
  const count = others.data?.count;

  return (
    <SectionCard as="h2" title={t('security.others.title')} titleRef={title}>
      {count === undefined ? (
        others.error ? (
          <ErrorState
            title={t('problem.sessions')}
            description={errorText(others.error, i18n)}
            onRetry={() => void others.refetch()}
          />
        ) : (
          <LoadingState />
        )
      ) : (
        <div className="grid justify-items-start gap-4">
          <p className="text-sm font-medium">
            {count === 0 ? t('security.others.none') : t('security.others', { count })}
          </p>
          {count > 0 && (
            <>
              <p className="text-sm text-gray-600 dark:text-gray-400">
                {t('security.others.help')}
              </p>
              <Button
                variant="secondary"
                loading={close.isPending}
                onClick={() => setConfirming(true)}
              >
                {t('security.others.close')}
              </Button>
            </>
          )}
          <p role="status" className="text-sm empty:hidden">
            {close.isSuccess && t('security.others.closed')}
          </p>
          {(close.error ?? others.error) && (
            <AlertBanner intent="danger">
              {errorText((close.error ?? others.error)!, i18n)}
            </AlertBanner>
          )}
        </div>
      )}
      <ConfirmationModal
        open={confirming}
        intent="danger"
        hideSave
        title={t('security.others.confirm')}
        message={t('security.others.confirm.body')}
        labels={{ stay: t('sources.cancel'), discard: t('security.others.close') }}
        onClose={() => setConfirming(false)}
        onDiscard={() => {
          setConfirming(false);
          // The button that had the focus is gone once there is no other session.
          void close.mutateAsync().then(
            () => title.current?.focus(),
            () => {}
          );
        }}
      />
    </SectionCard>
  );
}
