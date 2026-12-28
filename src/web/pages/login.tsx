import { AlertBanner, AuthLayout, Button, PasswordInput } from '@sckyzo/cosmos-react';
import { Layers } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import type { Session } from '../../shared/api.ts';
import { ApiError, useLogin } from '../api.ts';
import { errorText } from '../error-text.ts';
import { useI18n } from '../i18n/index.ts';

export function LoginPage({ mode }: { mode: Session['mode'] }) {
  const { t } = useI18n();
  return (
    <main>
      <AuthLayout logo={Layers} title="aufait">
        {mode === 'proxy' ? (
          <>
            <h1 className="mb-4 text-xl font-semibold">{t('login.proxy.title')}</h1>
            <AlertBanner intent="warning">{t('login.proxy.body')}</AlertBanner>
          </>
        ) : (
          <LoginForm />
        )}
      </AuthLayout>
    </main>
  );
}

function LoginForm() {
  const i18n = useI18n();
  const { t } = i18n;
  const login = useLogin();
  const field = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState('');
  const [missing, setMissing] = useState(false);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (login.isPending) return;
    login.reset();
    setMissing(!password);
    if (password) login.mutate(password, { onError: () => field.current?.focus() });
    else field.current?.focus();
  };

  const wrong = login.error instanceof ApiError && login.error.code === 'unauthorized';
  const error = missing
    ? t('password.missing')
    : wrong
      ? t('login.wrong')
      : login.error && errorText(login.error, i18n);

  return (
    // noValidate: the messages of the browser are in its language, not in the chosen one.
    <form onSubmit={submit} noValidate className="grid gap-6">
      <h1 className="text-xl font-semibold">{t('login.title')}</h1>
      <PasswordInput
        ref={field}
        label={t('password')}
        name="password"
        autoComplete="current-password"
        autoFocus
        required
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        error={error ?? undefined}
      />
      <Button type="submit" loading={login.isPending} className="w-full">
        {t('login.submit')}
      </Button>
      {/* The focus may already be in the field, whose description is then not read again. */}
      <p role="alert" className="sr-only">
        {error}
      </p>
    </form>
  );
}
