import { AlertBanner, Button, Input, Link } from '@sckyzo/cosmos-react';
import { ExternalLink } from 'lucide-react';
import { type FormEvent, type Ref, useRef, useState } from 'react';
import type { SourceView } from '../../../shared/sources.ts';
import { sourceTokenBody } from '../../../shared/sources.ts';
import { useReplaceToken } from '../../api.ts';
import { errorText } from '../../error-text.ts';
import { useI18n } from '../../i18n/index.ts';

const FORGES: Record<string, string> = { github: 'GitHub' };
export const forgeName = (kind: string): string => FORGES[kind] ?? kind;

/** As the forge names them: they are what to look for in its page. */
const PERMISSIONS = ['Issues', 'Pull requests', 'Actions', 'Commit statuses'];

/** The link to the page of the forge that creates a token, and what to tick there. */
export function CreateToken(props: {
  kind: string;
  url: string | null;
  /** What an approval by the organisation changes: not the same for a new source. */
  approval: 'sources.token.approval' | 'sources.replace.approval';
}) {
  const { kind, url, approval } = props;
  const { t } = useI18n();
  if (url === null) return null;
  return (
    <div className="grid gap-2 text-sm">
      <Link href={url} className="inline-flex items-center gap-1.5 justify-self-start">
        {t('sources.token.create', { forge: forgeName(kind) })}
        <ExternalLink className="size-4" aria-hidden />
        <span className="sr-only">{t('item.new_tab')}</span>
      </Link>
      <p>{t('sources.token.rights')}</p>
      <ul className="list-disc ps-5 font-medium">
        {PERMISSIONS.map((permission) => (
          <li key={permission} lang="en">
            {permission}
          </li>
        ))}
      </ul>
      <p className="text-gray-600 dark:text-gray-400">{t(approval)}</p>
    </div>
  );
}

/** What a field holds, without what a paste brings around a token. */
export const readToken = (field: HTMLInputElement | null): string => field?.value.trim() ?? '';

/** What is wrong with what is typed, before it goes anywhere. */
export function tokenMistake(token: string) {
  if (token === '') return 'sources.token.missing';
  return sourceTokenBody.shape.token.safeParse(token).success ? null : 'sources.token.invalid';
}

type TokenFieldProps = { ref: Ref<HTMLInputElement>; error?: string; onChange: () => void };

/*
 * The field keeps its own value: React state would write it in the markup, and would keep it after
 * the field is emptied.
 */
export function TokenField({ ref, error, onChange }: TokenFieldProps) {
  const { t } = useI18n();
  return (
    <>
      <Input
        ref={ref}
        type="password"
        autoComplete="off"
        spellCheck={false}
        label={t('sources.token')}
        description={t('sources.token.help')}
        error={error}
        onChange={onChange}
      />
      {/* The focus may already be in the field, whose description is then not read again. */}
      <p role="alert" className="sr-only">
        {error}
      </p>
    </>
  );
}

export function TokenForm({ source }: { source: SourceView }) {
  const i18n = useI18n();
  const { t } = i18n;
  const field = useRef<HTMLInputElement>(null);
  const [mistake, setMistake] = useState<ReturnType<typeof tokenMistake>>(null);
  const replace = useReplaceToken(source.id);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (replace.isPending) return;
    const found = tokenMistake(readToken(field.current));
    setMistake(found);
    if (found) return field.current?.focus();
    replace.mutate(
      { readToken: () => readToken(field.current) },
      {
        onSuccess: () => {
          if (field.current) field.current.value = '';
        },
      }
    );
  };

  return (
    <form onSubmit={submit} noValidate className="grid gap-4">
      <CreateToken
        kind={source.kind}
        url={source.newTokenUrl}
        approval="sources.replace.approval"
      />
      <TokenField
        ref={field}
        error={mistake ? t(mistake) : undefined}
        onChange={() => {
          setMistake(null);
          replace.reset();
        }}
      />
      <Button type="submit" loading={replace.isPending} className="justify-self-start">
        {t('sources.replace.submit')}
      </Button>
      {replace.error && <AlertBanner intent="danger">{errorText(replace.error, i18n)}</AlertBanner>}
      {replace.data && replace.data.token.replacement === null && (
        <AlertBanner intent="success" role="status">
          {t('sources.replace.done')}
        </AlertBanner>
      )}
    </form>
  );
}
