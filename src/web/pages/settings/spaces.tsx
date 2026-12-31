import {
  AlertBanner,
  Button,
  ConfirmationModal,
  ErrorState,
  IconButton,
  Input,
  LoadingState,
  SectionCard,
  Select,
} from '@sckyzo/cosmos-react';
import { ArrowDown, ArrowUp, Plus } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Link, useSearch, useSearchParams } from 'wouter';
import { MAX_SPACES, type SpaceSetting } from '../../../shared/spaces.ts';
import { ApiError, useSources } from '../../api.ts';
import { errorText } from '../../error-text.ts';
import { pageHref } from '../../filter.ts';
import { type I18n, useI18n } from '../../i18n/index.ts';
import {
  nameProblem,
  type OwnerRow,
  ownerRows,
  useAddSpace,
  useOrderSpaces,
  useRemoveSpace,
  useRenameSpace,
  useSpaceOwners,
  useSpaces,
} from '../../spaces-api.ts';

const NAME_MAX = 30; // what the server takes

/** A space removed elsewhere is said as such: « not found, reload » would mislead. */
const failureText = (error: Error, i18n: I18n): string =>
  error instanceof ApiError && error.code === 'not_found'
    ? i18n.t('spaces.gone')
    : errorText(error, i18n);

const problemText = (problem: 'empty' | 'taken', { t }: I18n) => t(`spaces.name.${problem}`);

export function SpacesPage() {
  const i18n = useI18n();
  const { t } = i18n;
  const spaces = useSpaces();
  const list = spaces.data;
  const order = useOrderSpaces();
  const remove = useRemoveSpace();
  const [, setSearch] = useSearchParams();
  const [confirming, setConfirming] = useState<SpaceSetting | null>(null);
  // Above the rows: the one that failed may be gone once the list is read again.
  const [failure, setFailure] = useState<Error | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const moved = useRef<string | null>(null);

  // The row moves under the button that was pressed, which loses the focus on the way.
  const ids = list?.map(({ id }) => id).join();
  useEffect(() => {
    if (moved.current) document.getElementById(moved.current)?.focus();
    moved.current = null;
  }, [ids]);

  /** A space that is gone takes its row, and what had the focus in it. */
  const fail = (error: Error | null) => {
    setFailure(error);
    if (error instanceof ApiError && error.code === 'not_found') title.current?.focus();
  };

  if (!list) {
    return spaces.error ? (
      <ErrorState
        title={t('spaces.title')}
        description={errorText(spaces.error, i18n)}
        onRetry={() => void spaces.refetch()}
      />
    ) : (
      <LoadingState />
    );
  }

  function move(index: number, by: -1 | 1, button: string) {
    const next = list!.map(({ id }) => id);
    const other = index + by;
    if (other < 0 || other >= next.length || order.isPending) return;
    [next[index], next[other]] = [next[other]!, next[index]!];
    setFailure(null);
    moved.current = button;
    order.mutate(next, {
      onError: (error) => {
        // The list did not move: the focus stays where it is, now and at its next change.
        moved.current = null;
        fail(error);
      },
    });
  }

  function confirmRemoval({ id }: SpaceSetting) {
    setConfirming(null);
    setFailure(null);
    // Before the write: the figures would be asked for a space that is gone.
    setSearch(
      (now) => {
        const next = new URLSearchParams(now);
        if (next.get('space') === id) next.delete('space');
        return next;
      },
      { replace: true }
    );
    // Once it is done: the dialog gives the focus back to the button, which then goes with its row.
    void remove.mutateAsync(id).then(() => title.current?.focus(), fail);
  }

  return (
    <>
      <SectionCard as="h2" title={t('spaces.title')} titleRef={title}>
        <div className="grid gap-4">
          {list.length === 0 && <p className="text-sm">{t('spaces.none')}</p>}
          {failure && <AlertBanner intent="danger">{failureText(failure, i18n)}</AlertBanner>}
          {list.length > 0 && (
            <ol className="divide-y divide-gray-200 dark:divide-gray-700">
              {list.map((space, index) => (
                <SpaceRow
                  key={space.id}
                  space={space}
                  spaces={list}
                  onMove={(by, button) => move(index, by, button)}
                  first={index === 0}
                  last={index === list.length - 1}
                  onFailure={fail}
                  onRemove={() => setConfirming(space)}
                />
              ))}
            </ol>
          )}
          {list.length < MAX_SPACES ? (
            <NewSpace spaces={list} onFull={() => title.current?.focus()} />
          ) : (
            <p className="text-sm">{t('spaces.full')}</p>
          )}
        </div>
      </SectionCard>
      {list.length > 0 && <Owners spaces={list} />}
      <ConfirmationModal
        open={confirming !== null}
        intent="danger"
        hideSave
        title={t('spaces.delete.title', { space: confirming?.name ?? '' })}
        message={t('spaces.delete.body')}
        labels={{ stay: t('spaces.cancel'), discard: t('spaces.delete') }}
        onClose={() => setConfirming(null)}
        onDiscard={() => confirming && confirmRemoval(confirming)}
      />
    </>
  );
}

type NewSpaceProps = {
  spaces: SpaceSetting[];
  /** The form goes with the last space there is room for. */
  onFull: () => void;
};

function NewSpace({ spaces, onFull }: NewSpaceProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const add = useAddSpace();
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<'empty' | 'taken' | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const error = problem ? problemText(problem, i18n) : add.error && failureText(add.error, i18n);

  function create(event: FormEvent) {
    event.preventDefault();
    if (add.isPending) return;
    const found = nameProblem(name, spaces);
    setProblem(found);
    add.reset();
    field.current?.focus();
    if (found) return;
    add.mutate(name.trim(), {
      onSuccess: () => {
        setName('');
        if (spaces.length + 1 >= MAX_SPACES) onFull();
      },
    });
  }

  return (
    // One breakpoint for both: left to wrap, the button would sit beside the field without the
    // margin that levels it.
    <form className="flex flex-col items-start gap-2 sm:flex-row" onSubmit={create}>
      <div className="w-full min-w-0 sm:max-w-sm sm:grow">
        <Input
          ref={field}
          label={t('spaces.new')}
          maxLength={NAME_MAX}
          autoComplete="off"
          value={name}
          error={error ?? undefined}
          onChange={(event) => {
            setName(event.target.value);
            setProblem(null);
            add.reset();
          }}
        />
        {/* The focus is already in the field: its description is not read again. */}
        <p role="alert" className="sr-only">
          {error}
        </p>
      </div>
      {/* Level with the field, whose label is above it. */}
      <Button type="submit" icon={Plus} className="sm:mt-6.5">
        {t('spaces.create')}
      </Button>
    </form>
  );
}

type SpaceRowProps = {
  space: SpaceSetting;
  spaces: SpaceSetting[];
  first: boolean;
  last: boolean;
  onMove: (by: -1 | 1, button: string) => void;
  onFailure: (error: Error | null) => void;
  onRemove: () => void;
};

function SpaceRow({ space, spaces, first, last, onMove, onFailure, onRemove }: SpaceRowProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const search = useSearch();
  const rename = useRenameSpace();
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<'empty' | 'taken' | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const closed = useRef(false);
  const count = t('spaces.repos', { count: space.repos });
  const at = new URLSearchParams(search);
  at.set('space', space.id);

  // The button is only drawn once the form is gone.
  useEffect(() => {
    if (draft === null && closed.current) opener.current?.focus();
    closed.current = false;
  }, [draft]);

  const close = () => {
    closed.current = true;
    setDraft(null);
    setProblem(null);
  };

  function save(event: FormEvent) {
    event.preventDefault();
    if (rename.isPending) return;
    const name = draft!.trim();
    if (name === space.name) return close();
    const found = nameProblem(name, spaces, space.id);
    setProblem(found);
    onFailure(null);
    // On the mutation, not on this call: the row goes if the space is gone.
    if (!found) void rename.mutateAsync({ id: space.id, name }).then(close, onFailure);
  }

  const action = (label: string) => ({
    size: 'sm' as const,
    variant: 'secondary' as const,
    'aria-label': t('act.on', { action: label, title: space.name }),
    children: label,
  });
  const arrow = (by: -1 | 1, atEnd: boolean) => {
    const id = `space-${by < 0 ? 'up' : 'down'}-${space.id}`;
    return (
      <IconButton
        id={id}
        variant="outline"
        aria-label={t(by < 0 ? 'spaces.up' : 'spaces.down', { space: space.name })}
        // Not `disabled`: the focus would leave the button that reached the end.
        aria-disabled={atEnd}
        className="aria-disabled:opacity-40"
        onClick={() => onMove(by, id)}
      >
        {by < 0 ? (
          <ArrowUp className="size-4" aria-hidden />
        ) : (
          <ArrowDown className="size-4" aria-hidden />
        )}
      </IconButton>
    );
  };
  const error = problem ? problemText(problem, i18n) : undefined;

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2">
      {draft === null ? (
        <>
          <div className="min-w-0 grow basis-40">
            <p className="font-medium wrap-anywhere">
              <bdi>{space.name}</bdi>
            </p>
            <Link
              href={pageHref('/repos', at.toString())}
              aria-label={t('spaces.repos.label', { repos: count, space: space.name })}
              data-count={space.repos}
              className="text-sm underline"
            >
              {count}
            </Link>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {arrow(-1, first)}
            {arrow(1, last)}
            <Button
              {...action(t('spaces.rename'))}
              ref={opener}
              onClick={() => setDraft(space.name)}
            />
            <Button {...action(t('spaces.delete'))} onClick={onRemove} />
          </div>
        </>
      ) : (
        <form
          className="flex grow flex-wrap items-start gap-2"
          onSubmit={save}
          onKeyDown={(event) => event.key === 'Escape' && close()}
        >
          <div className="min-w-0 grow basis-52 sm:max-w-sm">
            <Input
              autoFocus
              aria-label={t('spaces.rename.field', { space: space.name })}
              maxLength={NAME_MAX}
              autoComplete="off"
              value={draft}
              error={error}
              onChange={(event) => {
                setDraft(event.target.value);
                setProblem(null);
              }}
            />
            <p role="alert" className="sr-only">
              {error}
            </p>
          </div>
          <Button type="submit">{t('spaces.save')}</Button>
          <Button variant="secondary" onClick={close}>
            {t('spaces.cancel')}
          </Button>
        </form>
      )}
    </li>
  );
}

function Owners({ spaces }: { spaces: SpaceSetting[] }) {
  const i18n = useI18n();
  const { t } = i18n;
  const sources = useSources();
  const owners = useSpaceOwners();
  const title = useRef<HTMLHeadingElement>(null);
  const [failed, setFailed] = useState<{ key: string; error: Error } | null>(null);
  const rows = sources.data && ownerRows(sources.data, spaces);
  const severalHosts = new Set(rows?.map(({ host }) => host)).size > 1;

  function choose(row: OwnerRow, key: string, spaceId: string | null) {
    setFailed(null);
    // Its source is gone: the row leaves with its space.
    if (!row.sourced && spaceId === null) title.current?.focus();
    void owners
      .mutateAsync({ host: row.host, login: row.login, spaceId })
      .catch((error: Error) => setFailed({ key, error }));
  }

  return (
    <SectionCard as="h2" title={t('spaces.owners')} titleRef={title}>
      <div className="grid gap-3">
        <p className="text-sm">{t('spaces.owners.help')}</p>
        {sources.error && (
          <AlertBanner intent="danger" title={t('problem.sources')}>
            {errorText(sources.error, i18n)}
          </AlertBanner>
        )}
        {!rows && !sources.error && <LoadingState />}
        <ul className="divide-y divide-gray-200 dark:divide-gray-700">
          {rows?.map((row) => {
            const key = `${row.host}/${row.login}`;
            const pending = owners.chosen(row);
            const owner = severalHosts ? key : row.login;
            return (
              <li key={key} className="grid gap-2 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 font-medium wrap-anywhere">{owner}</span>
                  <Select
                    size="sm"
                    fullWidth={false}
                    aria-label={t('spaces.owner', { owner })}
                    value={(pending ? pending.spaceId : row.spaceId) ?? ''}
                    options={[
                      { value: '', label: t('park.space.none') },
                      ...spaces.map(({ id, name }) => ({ value: id, label: name })),
                    ]}
                    onChange={(event) => choose(row, key, event.target.value || null)}
                  />
                </div>
                {failed?.key === key && (
                  <AlertBanner intent="danger">{failureText(failed.error, i18n)}</AlertBanner>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </SectionCard>
  );
}
