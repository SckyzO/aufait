import { AlertBanner, Button, IconButton } from '@sckyzo/cosmos-react';
import { X } from 'lucide-react';
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import type { ItemRow } from '../../shared/api.ts';
import type { Mark } from '../../shared/model.ts';
import type { RepoChoice } from '../../shared/sources.ts';
import { useChangeMarks, useFollowRepo, useUndoMarks } from '../api.ts';
import { errorText } from '../error-text.ts';
import { type I18n, useI18n } from '../i18n/index.ts';
import { type MarksChange, withoutItems } from '../marks.ts';

const SHOWN_FOR = 12_000;

/** `follow`: the choice before the repository was hidden. */
type HiddenRepo = { id: string; name: string; follow: RepoChoice['follow'] };
type Undo = { id: number; pending: boolean } & (
  { change: MarksChange; previous: Mark[]; repo?: never } | { repo: HiddenRepo; previous?: never }
);
type Problem = { id: number; title: 'problem.change' | 'problem.undo'; error: Error };
export type ChangeMarks = (change: MarksChange, items: ItemRow[], shownAt: number) => void;
/** A repository, as a ticket of it names it. */
type RepoOfItem = Pick<ItemRow, 'repoId' | 'repo'>;
type Changes = { marks: ChangeMarks; hideRepo: (of: RepoOfItem) => void };

const ChangeContext = createContext<Changes | null>(null);

function useChanges(): Changes {
  const changes = useContext(ChangeContext);
  if (!changes) throw new Error('a change needs a MarksProvider above it');
  return changes;
}

export const useMarksChange = (): ChangeMarks => useChanges().marks;
export const useHideRepo = (): Changes['hideRepo'] => useChanges().hideRepo;

function doneText(undo: Undo, { t, moment }: I18n): string {
  if (undo.repo) return t('done.hide_repo', { name: undo.repo.name });
  const { change, previous } = undo;
  const count = previous.length;
  if (change.action !== 'snooze') return t(`done.${change.action}`, { count });
  return change.until === null
    ? t('done.snooze.activity', { count })
    : t('done.snooze', { count, date: moment(change.until) });
}

/**
 * Above the pages: what can be undone stays so on the next one. Written here because the Toaster of
 * cosmos 0.21.0 adds a <style> to the page, which its content policy refuses.
 */
export function MarksProvider({ children }: { children: ReactNode }) {
  const i18n = useI18n();
  const { t } = i18n;
  const nextId = useRef(0);
  // The next queued write can start before React renders the preceding answer.
  const history = useRef<Undo[]>([]);
  const [undos, show] = useState<Undo[]>([]);
  function update(all: Undo[]) {
    history.current = all;
    show(all.filter((one) => !one.pending));
  }
  const [problems, setProblems] = useState<Problem[]>([]);
  const [held, setHeld] = useState(false);
  const region = useRef<HTMLDivElement>(null);

  const report = (title: Problem['title'], error: Error) => {
    const id = nextId.current++;
    setProblems((all) => [...all, { id, title, error }]);
  };
  const change = useChangeMarks(({ previous, error }, write) => {
    if (previous.length > 0) {
      const id = nextId.current++;
      update([...history.current, { id, change: write.change, previous, pending: false }]);
    }
    if (error) report('problem.change', error);
  });
  const undoing = useUndoMarks();
  const following = useFollowRepo();

  function hideRepo({ repoId, repo }: RepoOfItem) {
    following.mutateAsync({ id: repoId, follow: 'hidden' }).then(
      (follow) => {
        const id = nextId.current++;
        const hidden = { id: repoId, name: repo, follow };
        update([...history.current, { id, repo: hidden, pending: false }]);
      },
      (error: Error) => report('problem.change', error)
    );
  }

  function undo({ id, repo }: Undo) {
    const find = () => history.current.find((one) => one.id === id);
    if (find()?.pending !== false) return;
    const pending = (value: boolean) =>
      update(history.current.map((one) => (one.id === id ? { ...one, pending: value } : one)));
    pending(true);
    const undone = repo
      ? following
          .mutateAsync(repo)
          .then(() => update(history.current.filter((one) => one.id !== id)))
      : undoing.mutateAsync({
          previous: () => find()?.previous ?? [],
          confirmed: (marks) => update(withoutItems(history.current, id, marks)),
        });
    undone.catch((error: Error) => {
      report('problem.undo', error);
      pending(false);
    });
  }
  const close = (id: number) =>
    update(history.current.filter((one) => one.id !== id || one.pending));

  // The button that had the focus is gone with its line.
  const keepFocus = () => region.current?.focus({ preventScroll: true });

  // The lists can be long: from any of their rows, the last change is one shortcut away.
  const last = undos.at(-1);
  useEffect(() => {
    if (!last) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const isUndo = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey;
      if (!isUndo || event.key.toLowerCase() !== 'z' || event.repeat) return;
      if ((event.target as Element).closest('input:not([type="checkbox"]), textarea')) return;
      event.preventDefault();
      undo(last);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  });

  return (
    <ChangeContext
      value={{
        marks: (marksChange, items, shownAt) =>
          change.mutate({ change: marksChange, items, shownAt }),
        hideRepo,
      }}
    >
      {children}
      <div
        ref={region}
        tabIndex={-1}
        onMouseEnter={() => setHeld(true)}
        onMouseLeave={() => setHeld(false)}
        onFocus={({ target }) => setHeld(target !== region.current)}
        onBlur={() => setHeld(false)}
        className="fixed inset-x-4 bottom-4 z-40 grid gap-2 outline-hidden sm:inset-x-auto sm:end-6 sm:bottom-6 sm:w-96"
      >
        {problems.map(({ id, title, error }) => (
          <AlertBanner
            key={id}
            intent="danger"
            title={t(title)}
            className="bg-[var(--color-bg-panel)]! shadow-lg"
            onDismiss={() => setProblems((all) => all.filter((problem) => problem.id !== id))}
          >
            {errorText(error, i18n)}
          </AlertBanner>
        ))}
        {/* Always there: a region that arrives with its text is not read out. */}
        <div role="status" className="grid gap-2">
          {undos.map((one) => (
            <UndoLine
              key={one.id}
              text={doneText(one, i18n)}
              held={held}
              shortcut={one === last}
              onUndo={() => {
                keepFocus();
                undo(one);
              }}
              onClose={() => {
                keepFocus();
                close(one.id);
              }}
              onExpire={() => close(one.id)}
            />
          ))}
        </div>
      </div>
    </ChangeContext>
  );
}

type UndoLineProps = {
  text: string;
  /** Someone is on it: the time stops. */
  held: boolean;
  shortcut: boolean;
  onUndo: () => void;
  onClose: () => void;
  onExpire: () => void;
};

function UndoLine({ text, held, shortcut, onUndo, onClose, onExpire }: UndoLineProps) {
  const { t } = useI18n();
  const left = useRef(SHOWN_FOR);
  const expire = useRef(onExpire);
  useEffect(() => {
    expire.current = onExpire;
  });
  useEffect(() => {
    if (held) return;
    const startedAt = Date.now();
    const timer = setTimeout(() => expire.current(), left.current);
    return () => {
      clearTimeout(timer);
      left.current -= Date.now() - startedAt;
    };
  }, [held]);

  return (
    <div className="flex items-center gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-panel)] py-2 ps-4 pe-2 text-sm shadow-lg">
      <span className="min-w-0 flex-1">{text}</span>
      <Button
        variant="secondary"
        size="sm"
        onClick={onUndo}
        {...(shortcut && { 'aria-keyshortcuts': 'Control+Z Meta+Z' })}
      >
        {t('act.undo')}
        {shortcut && <span className="opacity-70 max-sm:hidden">Ctrl+Z</span>}
      </Button>
      <IconButton size="sm" aria-label={t('act.close')} onClick={onClose}>
        <X aria-hidden />
      </IconButton>
    </div>
  );
}
