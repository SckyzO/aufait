import { AlertBanner, AuthLayout, Button, Input, PasswordInput } from '@sckyzo/cosmos-react';
import { Layers } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { useLocation } from 'wouter';
import type { Settings } from '../../shared/settings.ts';
import { ApiError, usePreviewSettings, useSetup } from '../api.ts';
import { errorText } from '../error-text.ts';
import { useI18n } from '../i18n/index.ts';
import { LanguageSelect } from '../parts/language-select.tsx';

const MIN_PASSWORD = 12; // the server refuses a shorter one

type Problem = { field: 'code' | 'password' | null; text: string };

export function SetupPage({ language }: { language: Settings['general']['language'] }) {
  const i18n = useI18n();
  const { t } = i18n;
  const setup = useSetup();
  const [, navigate] = useLocation();
  const preview = usePreviewSettings();
  const codeField = useRef<HTMLInputElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [submitted, setSubmitted] = useState(false);

  // Worked out at each render, so that it follows the language.
  const problem = ((): Problem | null => {
    if (setup.error) {
      const reason = setup.error instanceof ApiError ? setup.error.code : 'internal';
      const text = errorText(setup.error, i18n);
      if (reason === 'unauthorized') return { field: 'code', text: t('setup.code.wrong') };
      if (reason === 'throttled') return { field: 'code', text };
      if (reason === 'invalid_input') return { field: 'password', text };
      return { field: null, text };
    }
    if (!submitted) return null;
    if (!code.trim()) return { field: 'code', text: t('setup.code.missing') };
    if (password.length < MIN_PASSWORD) {
      return { field: 'password', text: t('setup.password.short', { min: MIN_PASSWORD }) };
    }
    return null;
  })();
  const errorOf = (field: Problem['field']) =>
    problem?.field === field ? problem.text : undefined;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (setup.isPending) return;
    setup.reset();
    setSubmitted(true);
    if (!code.trim()) return codeField.current?.focus();
    if (password.length < MIN_PASSWORD) return passwordField.current?.focus();
    // Not a callback of `mutate`: this page is gone by the time the session is read again.
    void setup.mutateAsync({ code: code.trim(), password, language }).then(
      // A new instance has nothing to show until it has a source.
      () => navigate('/settings/sources', { replace: true }),
      (error: unknown) => {
        const aboutPassword = error instanceof ApiError && error.code === 'invalid_input';
        (aboutPassword ? passwordField : codeField).current?.focus();
      }
    );
  };

  return (
    <main>
      <AuthLayout logo={Layers} title="aufait">
        <form onSubmit={submit} noValidate className="grid gap-6">
          <div className="grid gap-1">
            <h1 className="text-xl font-semibold">{t('setup.title')}</h1>
            <p className="text-sm text-[var(--color-text-secondary)]">{t('setup.description')}</p>
          </div>
          {errorOf(null) && (
            <AlertBanner intent="danger" role="none">
              {errorOf(null)}
            </AlertBanner>
          )}
          <LanguageSelect
            label={t('settings.language')}
            value={language}
            onChange={(choice) => preview({ general: { language: choice } })}
          />
          <Input
            ref={codeField}
            label={t('setup.code')}
            description={t('setup.code.help')}
            name="code"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            required
            value={code}
            onChange={(event) => setCode(event.target.value)}
            error={errorOf('code')}
          />
          <PasswordInput
            ref={passwordField}
            label={t('password')}
            description={t('setup.password.help', { min: MIN_PASSWORD })}
            name="password"
            autoComplete="new-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            error={errorOf('password')}
          />
          <Button type="submit" loading={setup.isPending} className="w-full">
            {t('setup.submit')}
          </Button>
          {/* The focus may already be in the field, whose description is then not read again. */}
          <p role="alert" className="sr-only">
            {problem?.text}
          </p>
        </form>
      </AuthLayout>
    </main>
  );
}
