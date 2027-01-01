import { CommandPaletteTrigger, IconBox, Modal, useShortcut } from '@sckyzo/cosmos-react';
import { CircleDot, CircleHelp, FolderGit2, GitPullRequest, type LucideIcon } from 'lucide-react';
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { Link, useSearch } from 'wouter';
import type { ItemRow, RepoRow, SubsetKey, Unfound } from '../../shared/api.ts';
import { useOverview } from '../api.ts';
import { pageHref, readFilter, type Weeks } from '../filter.ts';
import { forgeName } from '../forge-name.ts';
import { createI18n, type I18n, useI18n } from '../i18n/index.ts';
import { PAGES } from '../pages/registry.ts';
import { useSearchResults, wantedText } from '../pages-api.ts';
import { StateBadge } from './repo-list.tsx';
import { placeText, SubsetDrawer } from './subset-drawer.tsx';

/** The button of the top bar, the shortcut, and the window they open. */
export function Search({ defaultWeeks }: { defaultWeeks: Weeks }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  // Not over a menu or a small window either: the key is theirs, and cosmos only holds it back
  // under the windows that take the whole page.
  const show = () => {
    const over = [...document.querySelectorAll('[role="menu"], [role="dialog"]')];
    if (!over.some((one) => one.checkVisibility({ visibilityProperty: true }))) setOpen(true);
  };
  useShortcut('ctrl+k', show);
  useShortcut('meta+k', show);
  const input = useRef<HTMLInputElement>(null);
  // Of any space: the one that is chosen must not hide what was asked for by its address.
  const filter = { space: null, weeks: readFilter(useSearch(), defaultWeeks).weeks };
  const [ticket, setTicket] = useState<SubsetKey | null>(null);
  // Read only for the drawer, and again after each change made there.
  const overview = useOverview(filter, ticket !== null);

  return (
    <>
      <CommandPaletteTrigger
        labels={{ placeholder: t('search.trigger') }}
        onClick={() => setOpen(true)}
        className="sm:max-w-md sm:mx-auto"
      />
      <Modal open={open} onClose={() => setOpen(false)} size="lg" initialFocus={input}>
        <Modal.Header title={t('search.title')} onClose={() => setOpen(false)} />
        <Panel
          input={input}
          defaultWeeks={defaultWeeks}
          close={() => setOpen(false)}
          openTicket={setTicket}
        />
      </Modal>
      {overview.data && (
        <SubsetDrawer
          subset={ticket}
          context={overview.data}
          repos={[]}
          stale={!!overview.error}
          filter={filter}
          onClose={() => setTicket(null)}
        />
      )}
    </>
  );
}

/** Neither case nor accents count. */
const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

// Whatever the language of the page, its name in the other one finds it too.
const DICTIONARIES = [createI18n('fr'), createI18n('en')];

const pagesFor = (text: string) => {
  const wanted = fold(text.trim());
  return PAGES.filter((page) => DICTIONARIES.some(({ t }) => fold(t(page.title)).includes(wanted)));
};

type Option = {
  id: string;
  href: string;
  icon: LucideIcon;
  title: string;
  detail?: string;
  /** A line under the detail. */
  note?: string;
  /** Instead of following `href`. */
  onSelect?: () => void;
  repo?: RepoRow;
  /** Leaves the dashboard. */
  external?: boolean;
};

type Group = { name: string; label: string; stale: boolean; options: Option[] };

type PanelProps = {
  input: React.RefObject<HTMLInputElement | null>;
  defaultWeeks: Weeks;
  close: () => void;
  openTicket: (ticket: SubsetKey) => void;
};

/** Mounted with the window: what was typed goes away with it, and is written nowhere else. */
function Panel({ input, defaultWeeks, close, openTicket }: PanelProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const search = useSearch();
  const { space, weeks } = readFilter(search, defaultWeeks);
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const listId = useId();
  const { data, error, isPlaceholderData } = useSearchResults(text, { space: null, weeks });

  const wanted = wantedText(text);
  // Those of another question stay on screen until the answer, and cannot be chosen.
  const stale = isPlaceholderData;
  const failed = wanted !== '' && !!error && !stale;
  const pending = wanted !== '' && !failed && (stale || !data);
  const results = failed ? undefined : data;

  const pages: Option[] = pagesFor(text).map((page) => ({
    id: `${listId}-page-${page.id}`,
    href: pageHref(page.path, search),
    icon: page.icon,
    title: t(page.title),
  }));
  // Without a space: the one that is chosen may not hold it, and its drawer would not be there.
  const repoHref = ({ id }: RepoRow) => `/repos?${new URLSearchParams({ repo: id })}`;
  const groups: Group[] = [
    { name: 'pages', label: t('search.pages'), stale: false, options: pages },
    {
      name: 'repos',
      label: t('search.repos'),
      stale,
      options: (results?.repos ?? []).map((repo) => ({
        id: `${listId}-repo-${repo.id}`,
        href: repoHref(repo),
        icon: FolderGit2,
        title: repo.name,
        detail: repo.owner,
        repo,
      })),
    },
    {
      name: 'items',
      label: t('search.items'),
      stale,
      options: (results?.items ?? []).map((item) => {
        const option = itemOption(listId, item, i18n);
        const place = results?.place;
        // Asked for by its address: it opens here, with where it stands.
        return place === undefined
          ? option
          : {
              ...option,
              external: false,
              note: placeText(place, item, i18n),
              onSelect: () => openTicket(`item:${item.id}`),
            };
      }),
    },
    {
      name: 'unfound',
      label: t(results?.unfound?.name.includes('#') ? 'search.items' : 'search.repos'),
      stale,
      options: results?.unfound ? [unfoundOption(listId, results.unfound, i18n)] : [],
    },
  ].filter((group) => group.options.length > 0);

  const reachable = groups.flatMap((group) => (group.stale ? [] : group.options));
  const active = reachable.find(({ id }) => id === picked) ?? reachable[0];
  const total = groups.reduce((sum, { options }) => sum + options.length, 0);

  useEffect(() => {
    if (active) document.getElementById(active.id)?.scrollIntoView({ block: 'nearest' });
  }, [active?.id]);

  const status = failed
    ? t('search.failed')
    : pending
      ? t('search.pending')
      : total === 0
        ? t(wanted === '' && text.trim() !== '' ? 'search.short' : 'search.none')
        : null;
  // Said once the typing pauses, not at each key.
  // Why something is not there is the answer, not one result of it.
  const why = results?.unfound && unfoundOption(listId, results.unfound, i18n).title;
  const answered = why ?? t('search.count', { count: total });
  const said = useSettled(text === '' ? '' : (status ?? answered), text);

  function onKeyDown(event: KeyboardEvent) {
    // The window is open: the key is not for the search bar of the browser.
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      return;
    }
    if (event.nativeEvent.isComposing) return;
    const at = active ? reachable.indexOf(active) : -1;
    const last = reachable.length - 1;
    const to = {
      ArrowDown: at >= last ? 0 : at + 1,
      ArrowUp: at <= 0 ? last : at - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (to !== undefined) {
      event.preventDefault();
      setPicked(reachable[to]?.id ?? null);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (active) document.getElementById(active.id)?.click();
    }
  }

  return (
    <>
      <div className="shrink-0 px-5 pt-4">
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label={t('search.trigger')}
          aria-autocomplete="list"
          aria-expanded={total > 0}
          aria-controls={listId}
          aria-activedescendant={active?.id}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="go"
          maxLength={200}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setPicked(null);
          }}
          onKeyDown={onKeyDown}
          className="focus-visible:focus-indicator h-ctrl-44 w-full rounded-lg border border-gray-300 bg-white px-3 text-base text-gray-900 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100"
        />
        {space !== null && (
          <p className="mt-2 text-xs text-gray-600 dark:text-gray-400">{t('search.all_spaces')}</p>
        )}
        <p role="status" className="sr-only">
          {said}
        </p>
      </div>
      <Modal.Body className="h-96">
        <div id={listId} role="listbox" aria-label={t('search.results')}>
          {groups.map((group) => (
            <div key={group.name} role="group" aria-labelledby={`${listId}-${group.name}`}>
              <p
                id={`${listId}-${group.name}`}
                role="presentation"
                className="px-2 pt-2 pb-1 text-xs font-semibold text-gray-600 dark:text-gray-400"
              >
                {group.label}
              </p>
              {group.options.map((option) => (
                <Row
                  key={option.id}
                  option={option}
                  active={option.id === active?.id}
                  stale={group.stale}
                  onPoint={() => setPicked(option.id)}
                  close={close}
                />
              ))}
            </div>
          ))}
        </div>
        {status && (
          <p aria-hidden="true" className="px-2 py-4 text-sm text-gray-600 dark:text-gray-400">
            {status}
          </p>
        )}
      </Modal.Body>
    </>
  );
}

function itemOption(listId: string, item: ItemRow, { t }: I18n): Option {
  return {
    id: `${listId}-item-${item.id}`,
    href: item.url,
    icon: item.type === 'pr' ? GitPullRequest : CircleDot,
    title: item.title,
    detail: [
      `${t(`item.${item.type}`)} ${item.repo} #${item.number}`,
      ...(item.state === 'open' ? [] : [t(`item.${item.state}`)]),
    ].join(' · '),
    external: true,
  };
}

function unfoundOption(listId: string, unfound: Unfound, { t }: I18n): Option {
  return {
    id: `${listId}-unfound`,
    href: unfound.url,
    icon: CircleHelp,
    title: t(`search.unfound.${unfound.why}`),
    detail: unfound.name,
    note: t('search.open_on', { forge: forgeName(unfound.kind) }),
    external: true,
  };
}

type RowProps = {
  option: Option;
  active: boolean;
  stale: boolean;
  onPoint: () => void;
  close: () => void;
};

/** A link, so that a click, a middle click and Enter all do what a link does. */
function Row({ option, active, stale, onPoint, close }: RowProps) {
  const { t } = useI18n();
  const { id, href, icon, title, detail, note, repo, external, onSelect } = option;
  const props = {
    id,
    role: 'option',
    tabIndex: -1,
    'aria-selected': active,
    'aria-disabled': stale || undefined,
    onMouseMove: stale ? undefined : onPoint,
    className: `flex items-center gap-3 rounded-lg px-2 py-2 ${
      active ? 'bg-gray-100 dark:bg-white/10' : ''
    } ${stale ? 'pointer-events-none opacity-50' : ''}`,
  };
  const inside = (
    <>
      <IconBox icon={icon} size="sm" />
      <span className="min-w-0 flex-1">
        {/* Written by anyone: it may be very long, and without a space to break at. */}
        <bdi className="line-clamp-2 text-sm wrap-anywhere">{title}</bdi>
        {detail && (
          <span className="block truncate text-xs text-gray-600 dark:text-gray-400">{detail}</span>
        )}
        {note && <span className="block text-xs wrap-anywhere">{note}</span>}
      </span>
      {repo && <StateBadge repo={repo} size="sm" />}
      {external && <span className="sr-only"> {t('item.new_tab')}</span>}
    </>
  );
  if (onSelect) {
    const select = () => {
      close();
      onSelect();
    };
    return (
      <button
        {...props}
        type="button"
        onClick={select}
        className={`${props.className} w-full text-start`}
      >
        {inside}
      </button>
    );
  }
  return external ? (
    <a {...props} href={href} target="_blank" rel="noopener noreferrer" onClick={close}>
      {inside}
    </a>
  ) : (
    <Link {...props} href={href} onClick={close}>
      {inside}
    </Link>
  );
}

const PAUSE = 700;

/** `message`, once neither it nor `typed` has changed for a moment. */
function useSettled(message: string, typed: string): string {
  const [said, setSaid] = useState('');
  useEffect(() => {
    setSaid('');
    const timer = setTimeout(setSaid, PAUSE, message);
    return () => clearTimeout(timer);
  }, [message, typed]);
  return said;
}
