import { useEffect, useRef, useState } from 'react';
import type { ItemRow } from '../../shared/api.ts';

/** The selection of a list whose rows leave as they are acted upon, and where the focus goes then. */
export function useLeavingRows(items: ItemRow[]) {
  const rows = useRef<HTMLUListElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

  // What left the list, here or elsewhere, must not be acted upon, nor come back selected.
  const kept = items.filter(({ id }) => selected.has(id));
  if (kept.length < selected.size) setSelected(new Set(kept.map(({ id }) => id)));

  // The control that had the focus leaves with its row: the row that takes its place gets it.
  const left = useRef<{ id: string; index: number; row?: Element | null } | null>(null);
  useEffect(() => {
    if (left.current === null) return;
    const { id, index, row } = left.current;
    left.current = null;
    if (items[index]?.id === id) return;
    const links = rows.current?.querySelectorAll<HTMLElement>('[data-row-main]');
    const next = links?.[Math.min(index, links.length - 1)] ?? card.current;
    // After the menu or the dialog, which give the focus back as they close.
    requestAnimationFrame(() => {
      const active = document.activeElement;
      const isLost = !active || active === document.body || active.closest('[inert]') !== null;
      if (isLost || row?.contains(active)) next?.focus({ preventScroll: true });
    });
  }, [items]);

  /** The rows that are about to leave give the focus to the one that takes their place. */
  function leave(chosen: ItemRow[]) {
    const ids = chosen.map(({ id }) => id);
    const index = items.findIndex(({ id }) => ids.includes(id));
    const row = rows.current?.querySelectorAll('[data-row-main]')[index]?.closest('li');
    left.current = { id: items[index]?.id ?? '', index, row };
    setSelected((now) => new Set([...now].filter((id) => !ids.includes(id))));
  }

  return { rows, card, kept, selected, setSelected, leave };
}
