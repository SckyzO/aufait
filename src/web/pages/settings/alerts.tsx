import {
  AlertBanner,
  Button,
  FormRow,
  PasswordInput,
  SectionCard,
  Select,
} from '@sckyzo/cosmos-react';
import { useIsMutating, useMutation } from '@tanstack/react-query';
import { type FormEvent, useRef, useState } from 'react';
import type { HeartbeatTry } from '../../../shared/api.ts';
import { DEFAULT_SETTINGS, type Settings, settingsSchema } from '../../../shared/settings.ts';
import { request } from '../../api.ts';
import { errorText } from '../../error-text.ts';
import { type I18n, useI18n } from '../../i18n/index.ts';

const DELAYS = [15, 30, 60, 120, 240, 480, 720, 1440, 2880, 4320, 10_080];

export const lateOptions = (current: number): number[] =>
  [...new Set([...DELAYS, current])].sort((a, b) => a - b);

/** In the largest unit that says it without a fraction. */
export function durationText(minutes: number, { t }: I18n): string {
  if (minutes % 1440 === 0) return t('alerts.days', { count: minutes / 1440 });
  if (minutes % 60 === 0) return t('alerts.hours', { count: minutes / 60 });
  return t('alerts.minutes', { count: minutes });
}

type AlertsPageProps = {
  settings: Settings['alerts'];
  onChange: (change: Partial<Settings['alerts']>) => void;
};

export function AlertsPage({ settings, onChange }: AlertsPageProps) {
  const i18n = useI18n();
  const { t } = i18n;

  return (
    <>
      <SectionCard
        as="h2"
        title={t('alerts.late.title')}
        action={
          <Button
            variant="link"
            size="sm"
            aria-label={t('settings.reset.label', { section: t('alerts.late.title') })}
            onClick={() => onChange({ lateMinutes: DEFAULT_SETTINGS.alerts.lateMinutes })}
          >
            {t('settings.reset')}
          </Button>
        }
      >
        <FormRow label={t('alerts.late')} description={t('alerts.late.help')}>
          {({ labelId, descriptionId }) => (
            <Select
              fullWidth={false}
              aria-labelledby={labelId}
              aria-describedby={descriptionId}
              value={String(settings.lateMinutes)}
              options={lateOptions(settings.lateMinutes).map((minutes) => ({
                value: String(minutes),
                label: durationText(minutes, i18n),
              }))}
              onChange={(event) => onChange({ lateMinutes: Number(event.target.value) })}
            />
          )}
        </FormRow>
      </SectionCard>
      <Heartbeat saved={settings.heartbeatUrl} onSave={(url) => onChange({ heartbeatUrl: url })} />
      <SectionCard as="h2" title={t('alerts.metrics')}>
        <p className="text-sm">{t('alerts.metrics.help')}</p>
      </SectionCard>
    </>
  );
}

/** `saved`: with what is on its way to the server. */
function Heartbeat({ saved, onSave }: { saved: string; onSave: (url: string) => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const field = useRef<HTMLInputElement>(null);
  // Null until something is typed: the saved address can arrive after the page.
  const [draft, setDraft] = useState<string | null>(null);
  const [mistake, setMistake] = useState(false);
  const [sent, setSent] = useState(false);
  const saving = useIsMutating({ mutationKey: ['settings'] }) > 0;
  const attempt = useMutation({
    gcTime: 0,
    mutationFn: () => request<HeartbeatTry>('POST', '/api/heartbeat/try', {}),
  });
  const value = draft ?? saved;
  const stored = !saving && value.trim() === saved;
  const error = mistake ? t('alerts.heartbeat.invalid') : undefined;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const url = value.trim();
    const wrong = !settingsSchema.shape.alerts.shape.heartbeatUrl.safeParse(url).success;
    setMistake(wrong);
    if (wrong) return field.current?.focus();
    setSent(true);
    onSave(url);
  };

  const result = attempt.data;
  return (
    <SectionCard as="h2" title={t('alerts.heartbeat.title')}>
      <form onSubmit={submit} noValidate className="grid gap-4">
        <PasswordInput
          ref={field}
          autoComplete="off"
          spellCheck={false}
          label={t('alerts.heartbeat')}
          description={t('alerts.heartbeat.help')}
          error={error}
          labels={{ show: t('alerts.heartbeat.show'), hide: t('alerts.heartbeat.hide') }}
          value={value}
          onChange={(event) => {
            setDraft(event.target.value);
            setMistake(false);
            setSent(false);
            attempt.reset();
          }}
        />
        {/* The focus may already be in the field, whose description is then not read again. */}
        <p role="alert" className="sr-only">
          {error}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit">{t('alerts.heartbeat.save')}</Button>
          <Button
            variant="secondary"
            disabled={!stored || saved === ''}
            loading={attempt.isPending}
            onClick={() => attempt.mutate()}
          >
            {t('alerts.heartbeat.try')}
          </Button>
          {(!stored || saved === '') && (
            <p className="text-sm text-gray-600 dark:text-gray-400">
              {t('alerts.heartbeat.try.first')}
            </p>
          )}
        </div>
        <p role="status" className="text-sm empty:hidden">
          {sent &&
            stored &&
            !result &&
            t(saved === '' ? 'alerts.heartbeat.removed' : 'alerts.heartbeat.saved')}
          {result?.ok && t('alerts.heartbeat.ok')}
        </p>
        {result && !result.ok && (
          <AlertBanner intent="danger">
            {result.status === undefined
              ? t('alerts.heartbeat.unreachable')
              : t('alerts.heartbeat.refused', { status: result.status })}
          </AlertBanner>
        )}
        {attempt.error && (
          <AlertBanner intent="danger">{errorText(attempt.error, i18n)}</AlertBanner>
        )}
      </form>
    </SectionCard>
  );
}
