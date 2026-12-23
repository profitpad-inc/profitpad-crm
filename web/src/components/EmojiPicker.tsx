import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Loading } from './Loading';
import './emoji-picker.css';

// A box of emojis with a search and the ones used lately. The list is ours
// (lib/emoji-data.json, made from emojibase-data 18, MIT licence), loaded the
// first time a picker opens. The parent places it and closes it.

// [the emoji, its name, more words to find it by]
type Emoji = [string, string, string];
type Groups = [string, Emoji[]][];
let list: Promise<Groups> | null = null;
const load = () => (list ??= import('../lib/emoji-data.json').then((m) => m.default as unknown as Groups).catch((err) => { list = null; throw err; }));

const RECENT_KEY = 'pcrm.emoji.recent';
const RECENT_MAX = 16;
const COLUMNS = 8;
function recent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}
function remember(emoji: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([emoji, ...recent().filter((x) => x !== emoji)].slice(0, RECENT_MAX)));
  } catch {
    // private browsing: nothing is remembered
  }
}

// onPick keeps the picker open when Shift is held, for several in a row
export function EmojiPicker({ onPick, onClose }: { onPick: (emoji: string, keepOpen: boolean) => void; onClose: () => void }) {
  const [groups, setGroups] = useState<Groups | null>(null);
  const [error, setError] = useState(false);
  const [q, setQ] = useState('');
  const [used] = useState(recent);
  const box = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    let live = true;
    load().then((g) => { if (live) setGroups(g); }).catch(() => { if (live) setError(true); });
    return () => { live = false; };
  }, []);
  // a click anywhere else closes it (the button that opens it closes it itself)
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const t = e.target as Element;
      if (!box.current?.contains(t) && !t.closest('[data-emoji-button]')) close.current();
    };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, []);

  const shown = useMemo<Groups>(() => {
    if (!groups) return [];
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length) {
      const hits = groups.flatMap(([, l]) => l).filter(([, name, more]) => words.every((w) => name.toLowerCase().includes(w) || more.includes(w)));
      // names that start with it come first
      const first = (e: Emoji) => (e[1].toLowerCase().startsWith(words[0]!) ? 0 : 1);
      return hits.length ? [['Results', hits.sort((a, b) => first(a) - first(b))]] : [];
    }
    const known = new Map(groups.flatMap(([, l]) => l).map((e) => [e[0], e]));
    const lately = used.map((x) => known.get(x)).filter((x): x is Emoji => !!x);
    return lately.length ? [['Used lately', lately], ...groups] : groups;
  }, [groups, q, used]);

  function pick(emoji: string, keepOpen: boolean) {
    remember(emoji);
    onPick(emoji, keepOpen);
  }

  // Arrows move over the emojis, across the groups; up from the top row and
  // any letter go back to the search.
  function onKeyDown(e: KeyboardEvent) {
    e.stopPropagation(); // not the CRM's own shortcuts
    if (e.key === 'Escape') {
      e.preventDefault();
      close.current();
      return;
    }
    const all = [...(box.current?.querySelectorAll<HTMLButtonElement>('.emoji-grid button') ?? [])];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (at === -1) {
      if (e.key === 'ArrowDown' && all[0]) { e.preventDefault(); all[0].focus(); }
      if (e.key === 'Enter') {
        e.preventDefault();
        if (q.trim() && all[0]) pick(all[0].textContent!, e.shiftKey);
      }
      return;
    }
    if (e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      search.current?.focus(); // the letter then lands in the search
      return;
    }
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    let to: HTMLElement | null | undefined;
    if (step) to = all[at + step];
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const down = e.key === 'ArrowDown';
      const grid = all[at]!.parentElement!;
      const here = [...grid.children];
      const col = here.indexOf(all[at]!) % COLUMNS;
      const next = here.indexOf(all[at]!) + (down ? COLUMNS : -COLUMNS);
      if (here[next]) to = here[next] as HTMLElement;
      else if (down && Math.floor(next / COLUMNS) === Math.floor((here.length - 1) / COLUMNS)) to = here[here.length - 1] as HTMLElement;
      else {
        const grids = [...box.current!.querySelectorAll('.emoji-grid')];
        const other = grids[grids.indexOf(grid) + (down ? 1 : -1)];
        const n = other?.children.length ?? 0;
        const row = down ? 0 : Math.floor((n - 1) / COLUMNS) * COLUMNS;
        to = other ? other.children[Math.min(row + col, n - 1)] as HTMLElement : down ? null : search.current;
      }
    } else return;
    e.preventDefault();
    to?.focus();
  }

  const choose = (e: MouseEvent, emoji: string) => pick(emoji, e.shiftKey);
  return (
    <div className="emoji-picker" ref={box} role="dialog" aria-label="Emojis" onKeyDown={onKeyDown}>
      <input ref={search} type="search" value={q} autoFocus placeholder="Search emojis" aria-label="Search emojis" onChange={(e) => {
        setQ(e.target.value);
        box.current?.querySelector('.emoji-list')?.scrollTo(0, 0);
      }} />
      <div className="emoji-list">
        {error ? <div className="error small">The emojis could not be loaded. Close this and try again.</div>
          : !groups ? <Loading label="Loading emojis" />
          : shown.length === 0 ? <p className="muted small">No emoji found.</p>
          : shown.map(([name, emojis]) => (
            <section key={name} aria-label={name}>
              <h3>{name}</h3>
              <div className="emoji-grid">
                {emojis.map(([emoji, label], i) => (
                  <button key={emoji} type="button" tabIndex={shown[0]![0] === name && i === 0 ? 0 : -1} aria-label={label} title={label} onClick={(e) => choose(e, emoji)}>{emoji}</button>
                ))}
              </div>
            </section>
          ))}
      </div>
    </div>
  );
}
