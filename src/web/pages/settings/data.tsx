import {
  AlertBanner,
  Button,
  type ColumnDef,
  ConfirmationModal,
  DataTable,
  ErrorState,
  FileInput,
  LoadingState,
  SectionCard,
  Select,
} from '@sckyzo/cosmos-react';
import { Download, Eraser } from 'lucide-react';
import { useRef, useState } from 'react';
import { useSearchParams } from 'wouter';
import type { CycleRow, SourceView } from '../../../shared/sources.ts';
import { useSession, useSources } from '../../api.ts';
import {
  type Chosen,
  isInvalid,
  readFile,
  useCycles,
  useErase,
  useExport,
  useImport,
} from '../../data-api.ts';
import { errorText } from '../../error-text.ts';
import { type I18n, useI18n } from '../../i18n/index.ts';

export function DataPage() {
  const i18n = useI18n();
  const { t } = i18n;
  const demo = useSession().data?.demo ?? false;
  const sources = useSources();

  if (!sources.data) {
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
      {demo ? (
        <AlertBanner intent="info">{t('data.demo')}</AlertBanner>
      ) : (
        <>
          <FileCard />
          <EraseCard sources={sources.data} />
        </>
      )}
      {/* The sources of a demonstration are made up: there is no log to ask for. */}
      <LogCard sources={demo ? [] : sources.data} />
    </>
  );
}

/** With places where a long word of a name may be cut: the question of cosmos cuts none. */
export const breakable = (name: string): string => name.replace(/[^\s-]{12}/gu, '$&\u200b');

function FileCard() {
  const i18n = useI18n();
  const { t } = i18n;
  const field = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [unreadable, setUnreadable] = useState<'invalid' | 'large' | null>(null);
  const exporting = useExport();
  const importing = useImport();
  const [, setSearch] = useSearchParams();
  const replace = (file: Chosen) => {
    // The spaces come back under other numbers: the one in the address would name none of them.
    // Gone before the file is sent, so that no figure is asked for it afterwards.
    setSearch(
      (now) => {
        const next = new URLSearchParams(now);
        next.delete('space');
        return next;
      },
      { replace: true }
    );
    importing.mutate(file);
  };

  const choose = async ([file]: File[]) => {
    if (!file) return;
    importing.reset();
    exporting.reset();
    const read = await readFile(file);
    // Emptied, so that the same file can be chosen again.
    if (field.current) field.current.value = '';
    if (typeof read === 'string') return setUnreadable(read);
    setUnreadable(null);
    setChosen(read);
  };

  const refused = importing.error;
  const error = unreadable
    ? t(`data.import.${unreadable}`)
    : refused
      ? isInvalid(refused)
        ? t('data.import.invalid')
        : errorText(refused, i18n)
      : undefined;
  const failed = exporting.error && errorText(exporting.error, i18n);
  const done = importing.data;

  return (
    <SectionCard as="h2" title={t('data.file.title')}>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
        <div className="grid gap-1 text-sm">
          <p>{t('data.file.holds')}</p>
          <p>{t('data.file.without')}</p>
        </div>
        <Button
          className="justify-self-start"
          variant="secondary"
          icon={Download}
          loading={exporting.isPending}
          onClick={() => exporting.mutate()}
        >
          {t('data.export')}
        </Button>
        {failed && <AlertBanner intent="danger">{failed}</AlertBanner>}
        <p role="alert" className="sr-only">
          {failed}
        </p>
        <FileInput
          ref={field}
          accept=".json,application/json"
          label={t('data.import')}
          description={t('data.import.help')}
          error={error}
          onChange={(files) => void choose(files)}
        />
        {/* The focus is not in the field, whose description is then not read. */}
        <p role="alert" className="sr-only">
          {error}
        </p>
        <div role="status" className="grid gap-1 text-sm font-medium empty:hidden">
          {done && (
            <>
              <p>{t('data.import.done')}</p>
              {done.ignored > 0 && <p>{t('data.import.ignored', { count: done.ignored })}</p>}
              {done.waiting > 0 && <p>{t('data.import.waiting', { count: done.waiting })}</p>}
            </>
          )}
        </div>
      </div>
      <ConfirmationModal
        open={chosen !== null}
        title={t('data.import.ask')}
        message={t('data.import.body', { file: breakable(chosen?.name ?? '') })}
        labels={{
          stay: t('data.cancel'),
          discard: t('data.import.confirm'),
          save: t('data.export'),
        }}
        icon={null}
        saving={exporting.isPending}
        // Nothing is replaced by someone who wanted it kept first, and could not.
        onSave={() => exporting.mutate(undefined, { onError: () => setChosen(null) })}
        returnFocus={field}
        onClose={() => setChosen(null)}
        onDiscard={() => {
          if (chosen) replace(chosen);
          setChosen(null);
        }}
      />
    </SectionCard>
  );
}

function EraseCard({ sources }: { sources: SourceView[] }) {
  const i18n = useI18n();
  const { t } = i18n;
  const [confirming, setConfirming] = useState(false);
  const erasing = useErase();
  const paused = sources.some((source) => source.paused);
  const reading = sources.some((source) => !source.paused);
  const failed = erasing.error && errorText(erasing.error, i18n);

  return (
    <SectionCard as="h2" title={t('data.erase.title')}>
      <div className="grid gap-4">
        <p className="text-sm">{t('data.erase.help')}</p>
        <Button
          className="justify-self-start"
          variant="secondary"
          icon={Eraser}
          loading={erasing.isPending}
          onClick={() => {
            erasing.reset();
            setConfirming(true);
          }}
        >
          {t('data.erase')}
        </Button>
        {failed && <AlertBanner intent="danger">{failed}</AlertBanner>}
        <p role="alert" className="sr-only">
          {failed}
        </p>
        <p role="status" className="text-sm font-medium empty:hidden">
          {erasing.isSuccess && t(reading ? 'data.erase.done' : 'data.erase.done.idle')}
        </p>
      </div>
      <ConfirmationModal
        open={confirming}
        intent="danger"
        hideSave
        title={t('data.erase.ask')}
        message={[t('data.erase.body'), paused && t('data.erase.paused')].filter(Boolean).join(' ')}
        labels={{ stay: t('data.cancel'), discard: t('data.erase') }}
        onClose={() => setConfirming(false)}
        onDiscard={() => {
          setConfirming(false);
          erasing.mutate();
        }}
      />
    </SectionCard>
  );
}

function durationText(ms: number, { t }: I18n): string {
  const whole = Math.round(ms / 1000);
  if (whole < 1) return t('data.log.instant');
  const seconds = whole % 60;
  const minutes = (whole - seconds) / 60;
  return minutes === 0
    ? t('data.log.seconds', { seconds })
    : t('data.log.minutes', { minutes, seconds });
}

function LogCard({ sources }: { sources: SourceView[] }) {
  const i18n = useI18n();
  const { t, date, number } = i18n;
  const [picked, setPicked] = useState<string>();
  const source = sources.find(({ id }) => id === picked) ?? sources[0];
  const cycles = useCycles(source?.id);
  const lines = source ? cycles.data : [];

  const columns: ColumnDef<CycleRow>[] = [
    {
      key: 'started',
      width: '18%',
      minWidth: '6rem',
      label: t('data.log.started'),
      render: ({ startedAt }) => date(startedAt),
      mobile: 'title',
    },
    {
      key: 'duration',
      width: '12%',
      minWidth: '6rem',
      label: t('data.log.duration'),
      render: ({ startedAt, endedAt }) => durationText(endedAt - startedAt, i18n),
    },
    {
      key: 'result',
      width: '24%',
      minWidth: '6rem',
      label: t('data.log.result'),
      render: ({ problem }) => (problem ? t(`source.problem.${problem}`) : t('data.log.ok')),
    },
    {
      key: 'repos',
      width: '12%',
      minWidth: '6rem',
      label: t('data.log.repos'),
      align: 'end',
      render: ({ repos }) => number(repos),
    },
    {
      key: 'items',
      width: '13%',
      minWidth: '6rem',
      label: t('data.log.items'),
      align: 'end',
      render: ({ items }) => number(items),
    },
    {
      key: 'calls',
      width: '21%',
      minWidth: '6rem',
      label: t('data.log.calls'),
      render: ({ graphql, rest, searches }) =>
        t('data.log.calls.value', { graphql, rest, searches }),
    },
  ];

  return (
    <SectionCard as="h2" title={t('data.log.title')}>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
        <p className="text-sm">{t('data.log.help')}</p>
        {sources.length > 1 && (
          <div className="justify-self-start">
            <Select
              fullWidth={false}
              label={t('data.log.source')}
              value={source?.id}
              options={sources.map(({ id, name }) => ({ value: id, label: name }))}
              onChange={(event) => setPicked(event.target.value)}
            />
          </div>
        )}
        {cycles.error && (
          <AlertBanner intent="danger" title={t('data.log.problem')}>
            {errorText(cycles.error, i18n)}
          </AlertBanner>
        )}
        {!lines ? (
          !cycles.error && <LoadingState />
        ) : lines.length === 0 ? (
          <p className="text-sm font-medium">{t('data.log.none')}</p>
        ) : (
          <DataTable
            card={false}
            density="compact"
            rows={lines}
            columns={columns}
            rowKey={({ startedAt, endedAt }) => `${startedAt}-${endedAt}`}
            aria-label={t('data.log.table')}
            pagination="auto"
            mobileLayout="cards"
          />
        )}
      </div>
    </SectionCard>
  );
}
