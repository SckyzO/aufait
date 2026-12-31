import {
  AlertBanner,
  Badge,
  Button,
  ErrorState,
  FormRow,
  IconButton,
  LoadingState,
  SearchInput,
  SectionCard,
  Select,
  Toggle,
} from '@sckyzo/cosmos-react';
import { Pin } from 'lucide-react';
import { memo, useCallback, useDeferredValue, useMemo, useState } from 'react';
import { DEFAULT_SETTINGS, type Settings } from '../../../shared/settings.ts';
import type { SpaceSetting } from '../../../shared/spaces.ts';
import type { OwnerMode, RepoChoice, RepoSetting, SourceView } from '../../../shared/sources.ts';
import { useChangeRepo, useOwnerModes, useRepos, useSources } from '../../api.ts';
import { errorText } from '../../error-text.ts';
import { type I18n, useI18n } from '../../i18n/index.ts';
import { ownerSpace, useSpaces } from '../../spaces-api.ts';

type Follow = RepoChoice['follow'];
const FOLLOWS = ['auto', 'full', 'mine', 'hidden'] as const satisfies Follow[];
const MODES = ['all', 'involved', 'manual'] as const satisfies OwnerMode[];
const SWITCHES = ['forks', 'archived', 'newRepos'] as const satisfies (keyof Settings['repos'])[];

/** Forges do not tell logins apart by their case. */
const sameLogin = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

type Owned = {
  mode: OwnerMode | null;
  settings: Settings['repos'];
  /** Its source collects: what is not read yet is on its way. */
  reading: boolean;
};

/** What the server says is followed: nothing of the rules is worked out again here. */
export function ownerSentence(
  repos: RepoSetting[],
  { mode, settings, reading }: Owned,
  { t }: I18n
): string {
  if (repos.length === 0) return t('repos.sum.none');
  const hidden = repos.filter(({ choice }) => choice.follow === 'hidden');
  const out = repos.filter((repo) => repo.follow === null && repo.choice.follow !== 'hidden');
  // With another mode, the mode is why. Each one once, under the first setting that leaves it out.
  const excluded = mode === 'all' ? out : [];
  const isArchived = (repo: RepoSetting) => repo.archived && !settings.archived;
  const why = [
    ['repos.sum.archived', excluded.filter(isArchived).length],
    [
      'repos.sum.forks',
      excluded.filter((repo) => !isArchived(repo) && repo.fork && !settings.forks).length,
    ],
  ] as const;
  const left = why.flatMap(([key, count]) => (count ? [t(key, { count })] : []));
  const full = repos.filter(({ follow }) => follow === 'full');
  const parts = [
    ['repos.sum.mine', repos.filter((r) => r.follow === 'mine' || r.follow === 'elsewhere').length],
    ['repos.sum.hidden', hidden.length],
    ['repos.sum.out', out.length],
    [
      reading ? 'repos.sum.reading' : 'repos.sum.unread',
      full.filter((r) => !r.read && r.readable).length,
    ],
    ['repos.sum.unreadable', repos.filter((r) => r.follow !== null && !r.readable).length],
  ] as const;
  const said = parts.flatMap(([key, count]) => {
    if (count === 0) return [];
    const detail = key === 'repos.sum.out' && left.length > 0 ? ` (${left.join(', ')})` : '';
    return [t(key, { count }) + detail];
  });
  return `${[t('repos.sum.full', { count: full.length }), ...said].join(', ')}.`;
}

type Wanted = {
  name: string;
  exceptions: boolean;
  /** Changed since the filter was asked: a row must not leave from under the hand that changes it. */
  kept: ReadonlySet<string>;
};

export function shownRepos(
  repos: RepoSetting[],
  { name, exceptions, kept }: Wanted
): RepoSetting[] {
  const sought = name.trim().toLowerCase();
  return repos.filter(
    (repo) =>
      (!exceptions || repo.choice.follow !== 'auto' || kept.has(repo.id)) &&
      `${repo.owner}/${repo.name}`.toLowerCase().includes(sought)
  );
}

type Group = {
  source: SourceView;
  login: string;
  mode: OwnerMode | null; // null: no source follows this owner
  repos: RepoSetting[];
};

function groups(sources: SourceView[], repos: RepoSetting[]): Group[] {
  return sources.flatMap((source) => {
    const own = repos.filter(({ sourceId }) => sourceId === source.id);
    const logins = source.owners.map(({ login }) => login);
    for (const { owner } of own) {
      if (!logins.some((login) => sameLogin(login, owner))) logins.push(owner);
    }
    return logins.map((login) => ({
      source,
      login,
      mode: source.owners.find((owner) => sameLogin(owner.login, login))?.mode ?? null,
      repos: own
        .filter((repo) => sameLogin(repo.owner, login))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }));
  });
}

const choiceField = (id: string) => `follow-${id}`;
const modeField = ({ source, login }: Group) => `mode-${source.id}-${login}`;
const spaceField = (id: string) => `space-${id}`;

type SpaceOption = { value: string; label: string };
const NO_SPACES: SpaceSetting[] = [];

/** The last change, and what puts things back. */
type Done = { text: string; field: string; undo: () => void };

type ReposPageProps = {
  settings: Settings['repos'];
  onChange: (change: Partial<Settings['repos']>) => void;
};

export function ReposPage({ settings, onChange }: ReposPageProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const repos = useRepos();
  const sources = useSources();
  // The same array from one render to the next, or every row would be drawn again.
  const spaces = useSpaces().data ?? NO_SPACES;
  const spaceOptions = useMemo<SpaceOption[]>(
    () => [
      { value: 'none', label: t('spaces.repo.no_space') },
      ...spaces.map(({ id, name }) => ({ value: id, label: name })),
    ],
    [spaces, t]
  );
  const [name, setName] = useState('');
  const [exceptions, setExceptions] = useState(false);
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const wanted = useDeferredValue(name);
  const [done, setDone] = useState<Done | null>(null);
  const [failure, setFailure] = useState<Error | null>(null);
  const failed = useCallback((error: Error) => {
    setDone(null);
    setFailure(error);
  }, []);
  const { mutate: changeRepo } = useChangeRepo(failed);
  const modes = useOwnerModes(failed);

  const follow = useCallback(
    (repo: RepoSetting, next: Follow) => {
      const full = `${repo.owner}/${repo.name}`;
      const previous = repo.choice.follow;
      const send = (value: Follow) => changeRepo({ id: repo.id, change: { follow: value } });
      setFailure(null);
      setKept((ids) => new Set(ids).add(repo.id));
      setDone({
        text:
          next === 'hidden'
            ? t('repos.done.hidden', { name: full })
            : t('repos.done', { name: full, choice: t(`repos.choice.${next}`) }),
        field: choiceField(repo.id),
        undo: () => send(previous),
      });
      send(next);
    },
    [changeRepo, t]
  );
  const place = useCallback(
    (repo: RepoSetting, next: string, label: string) => {
      const full = `${repo.owner}/${repo.name}`;
      const previous = repo.choice.space;
      const send = (space: string) => changeRepo({ id: repo.id, change: { space } });
      setFailure(null);
      setDone({
        text: t('repos.done', { name: full, choice: label }),
        field: spaceField(repo.id),
        undo: () => send(previous),
      });
      send(next);
    },
    [changeRepo, t]
  );
  const pin = useCallback(
    ({ id, choice }: RepoSetting) => {
      setFailure(null);
      changeRepo({ id, change: { pinned: !choice.pinned } });
    },
    [changeRepo]
  );

  function mode(group: Group, previous: OwnerMode, next: OwnerMode) {
    const send = (value: OwnerMode) =>
      modes.mutate({ sourceId: group.source.id, login: group.login, mode: value });
    setFailure(null);
    setDone({
      text: t('repos.done', { name: group.login, choice: t(`sources.mode.${next}`) }),
      field: modeField(group),
      undo: () => send(previous),
    });
    send(next);
  }

  if (!repos.data || !sources.data) {
    const error = repos.error ?? sources.error;
    return error ? (
      <ErrorState
        title={t('problem.repos')}
        description={errorText(error, i18n)}
        onRetry={() => {
          void repos.refetch();
          void sources.refetch();
        }}
      />
    ) : (
      <LoadingState />
    );
  }

  const filtering = wanted.trim() !== '' || exceptions;
  const shown = groups(sources.data, repos.data)
    .map((group) => ({ group, rows: shownRepos(group.repos, { name: wanted, exceptions, kept }) }))
    .filter(({ rows }) => !filtering || rows.length > 0);

  return (
    <>
      {repos.error && (
        <AlertBanner intent="danger" title={t('problem.repos')}>
          {errorText(repos.error, i18n)}
        </AlertBanner>
      )}
      <SectionCard
        as="h2"
        title={t('repos.follow')}
        action={
          <Button
            variant="link"
            size="sm"
            aria-label={t('settings.reset.label', { section: t('repos.follow') })}
            onClick={() => onChange(DEFAULT_SETTINGS.repos)}
          >
            {t('settings.reset')}
          </Button>
        }
      >
        <div className="grid gap-4">
          {SWITCHES.map((key) => (
            <FormRow key={key} label={t(`repos.${key}`)} description={t(`repos.${key}.help`)}>
              <Toggle checked={settings[key]} onChange={(value) => onChange({ [key]: value })} />
            </FormRow>
          ))}
        </div>
      </SectionCard>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <SearchInput
          aria-label={t('repos.search')}
          placeholder={t('repos.search')}
          value={name}
          onChange={setName}
          className="min-w-0 grow sm:max-w-sm"
        />
        <Toggle
          label={t('repos.exceptions')}
          checked={exceptions}
          onChange={(only) => {
            setExceptions(only);
            setKept(new Set());
          }}
        />
      </div>
      {filtering && shown.length === 0 && (
        <p role="status" className="text-sm">
          {t('repos.match.none')}
        </p>
      )}
      {shown.map(({ group, rows }) => {
        const pending = modes.pending.findLast(
          (one) => one.sourceId === group.source.id && one.login === group.login
        );
        const reading = !group.source.paused && !group.source.problem;
        const inherited =
          ownerSpace(spaces, group.source.baseUrl, group.login)?.name ?? t('spaces.repo.none');
        return (
          <SectionCard key={`${group.source.id}/${group.login}`} as="h2" title={group.login}>
            <div className="grid gap-3">
              {group.mode ? (
                // Stretched by the grid, the box would leave its arrow at the far end.
                <div className="justify-self-start">
                  <Select
                    id={modeField(group)}
                    fullWidth={false}
                    aria-label={t('sources.owner.mode', { owner: group.login })}
                    value={pending?.mode ?? group.mode}
                    options={MODES.map((value) => ({ value, label: t(`sources.mode.${value}`) }))}
                    onChange={(event) =>
                      mode(group, pending?.mode ?? group.mode!, event.target.value as OwnerMode)
                    }
                  />
                </div>
              ) : (
                <p className="text-sm">{t('repos.owner.none')}</p>
              )}
              <p className="text-sm font-medium">
                {ownerSentence(group.repos, { mode: group.mode, settings, reading }, i18n)}
              </p>
              {sources.data.length > 1 && (
                <p className="text-sm text-gray-600 dark:text-gray-400">
                  {t('repos.source', { source: group.source.name })}
                </p>
              )}
              <ul className="divide-y divide-gray-200 dark:divide-gray-700">
                {rows.map((repo) => (
                  <Row
                    key={repo.id}
                    repo={repo}
                    reading={reading}
                    spaces={spaces.length > 0 ? spaceOptions : null}
                    inherited={inherited}
                    onFollow={follow}
                    onSpace={place}
                    onPin={pin}
                  />
                ))}
              </ul>
            </div>
          </SectionCard>
        );
      })}
      <div className="sticky bottom-4 z-30 grid gap-2 empty:hidden">
        {failure && (
          <AlertBanner
            intent="danger"
            title={t('problem.change')}
            className="bg-[var(--color-bg-panel)]! shadow-lg"
            onDismiss={() => setFailure(null)}
          >
            {errorText(failure, i18n)}
          </AlertBanner>
        )}
        {/* Always there: a region that arrives with its text is not read out. */}
        <div role="status">
          {done && (
            <AlertBanner
              intent="info"
              role="none"
              className="bg-[var(--color-bg-panel)]! shadow-lg"
              onDismiss={() => setDone(null)}
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    done.undo();
                    setDone(null);
                    // The button goes with its line.
                    document.getElementById(done.field)?.focus();
                  }}
                >
                  {t('act.undo')}
                </Button>
              }
            >
              {done.text}
            </AlertBanner>
          )}
        </div>
      </div>
    </>
  );
}

type RowProps = {
  repo: RepoSetting;
  /** Its source collects: what is not read yet is on its way. */
  reading: boolean;
  /** What a space can be, apart from the owner's. Null while there is no space. */
  spaces: SpaceOption[] | null;
  /** The space of its owner, by name. */
  inherited: string;
  onFollow: (repo: RepoSetting, follow: Follow) => void;
  onSpace: (repo: RepoSetting, space: string, label: string) => void;
  onPin: (repo: RepoSetting) => void;
};

// A few hundred of them: only the one that changes is drawn again.
const Row = memo(function Row(props: RowProps) {
  const { repo, reading, spaces, inherited, onFollow, onSpace, onPin } = props;
  const { t } = useI18n();
  const full = `${repo.owner}/${repo.name}`;
  const state =
    repo.choice.follow === 'hidden'
      ? 'hidden'
      : repo.follow === null
        ? 'none'
        : repo.follow === 'full'
          ? 'full'
          : 'mine';
  const badges = [
    repo.choice.follow !== 'auto' && (['exception', 'info'] as const),
    repo.archived && (['archived', 'neutral'] as const),
    repo.fork && (['fork', 'neutral'] as const),
    !repo.readable && (['unreadable', 'danger'] as const),
    repo.readable &&
      !repo.read &&
      repo.follow === 'full' &&
      ([reading ? 'reading' : 'unread', 'warning'] as const),
  ];
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2">
      <div className="min-w-0 grow basis-52">
        <p className="font-medium break-words">{repo.name}</p>
        <p className="flex flex-wrap items-center gap-1.5 text-sm text-gray-600 dark:text-gray-400">
          {t(`repos.state.${state}`)}
          {badges.map(
            (badge) =>
              badge && (
                <Badge key={badge[0]} size="sm" intent={badge[1]}>
                  {t(`repos.badge.${badge[0]}`)}
                </Badge>
              )
          )}
        </p>
      </div>
      {/* Together, or the pin wraps alone under a choice short enough to stay up. */}
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Select
            id={choiceField(repo.id)}
            size="sm"
            fullWidth={false}
            aria-label={t('repos.choice.label', { repo: full })}
            value={repo.choice.follow}
            options={FOLLOWS.map((value) => ({ value, label: t(`repos.choice.${value}`) }))}
            onChange={(event) => onFollow(repo, event.target.value as Follow)}
          />
          {spaces && <SpaceSelect {...{ repo, spaces, inherited, onSpace }} />}
        </div>
        <IconButton
          aria-label={t('repos.pin', { repo: full })}
          aria-pressed={repo.choice.pinned}
          variant={repo.choice.pinned ? 'outline' : 'ghost'}
          onClick={() => onPin(repo)}
        >
          <Pin className={repo.choice.pinned ? 'size-4 fill-current' : 'size-4'} aria-hidden />
        </IconButton>
      </div>
    </li>
  );
});

type SpaceSelectProps = Pick<RowProps, 'repo' | 'inherited' | 'onSpace'> & {
  spaces: SpaceOption[];
};

function SpaceSelect({ repo, spaces, inherited, onSpace }: SpaceSelectProps) {
  const { t } = useI18n();
  // Beside the choice of what to follow, with no label to say that this one is about spaces.
  const auto = t('spaces.repo.auto', { space: inherited });
  const options = [{ value: 'auto', label: auto }, ...spaces];
  return (
    <Select
      id={spaceField(repo.id)}
      size="sm"
      fullWidth={false}
      // A space may have a long name, and a phone little room.
      className="max-w-full min-w-0"
      aria-label={t('spaces.repo', { repo: `${repo.owner}/${repo.name}` })}
      value={repo.choice.space}
      options={options}
      onChange={({ target }) =>
        onSpace(repo, target.value, options.find(({ value }) => value === target.value)!.label)
      }
    />
  );
}
