import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { Modal } from './ui';
import { useApp } from '../lib/app-context';
import { FRESH_TRAIL } from '../lib/trail';
import {
  SEQUENCE_MS, altCombo, effectiveShortcuts, isExternal, isSequence, keyCaps, keyOf, loadKeyboardShortcuts, onKeyboardShortcutsChanged,
  type KeyboardShortcut
} from '../lib/keyboard-shortcuts';

// The keyboard shortcuts sheet. "?" opens it (when no text box has focus), as
// do "Keyboard shortcuts" in the avatar menu and in the search palette, which
// call openShortcuts(). "/" puts the cursor in the page's own search box when
// the page has one. ShortcutsHost listens for all of it; the desktop sidebar
// and the phone bottom bar each mount one (only one of them is on screen).
//
// It also runs the shortcuts people add in Settings > Keyboard shortcuts
// (lib/keyboard-shortcuts.ts): their own, then shared ones whose keys they
// have not reused. Alt combinations run at once; for two-key ones ("g c") the
// second key has to follow within SEQUENCE_MS. Neither runs while typing in a
// text box or while a dialog or the palette is open. The sheet lists them
// under the built-in ones, with "Add a shortcut for this page".

const OPEN_EVENT = 'pcrm:shortcuts';
const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = mac ? '⌘' : 'Ctrl';

const SHORTCUTS: { group: string; rows: { keys: string[]; label: string }[] }[] = [
  { group: 'Anywhere', rows: [
    { keys: [MOD, 'K'], label: 'Search records, pages and actions' },
    { keys: ['/'], label: 'Search this page (tables and lists)' },
    { keys: ['?'], label: 'Show these shortcuts' },
    { keys: ['Esc'], label: 'Close a menu, dialog or panel' }
  ] },
  { group: 'In search', rows: [
    { keys: ['↑', '↓'], label: 'Move through the results' },
    { keys: ['Enter'], label: 'Open the highlighted result' }
  ] },
  { group: 'Creating a record', rows: [
    { keys: [MOD, 'Enter'], label: 'Create (in the create panel)' }
  ] }
];

export function openShortcuts(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

// Whether the keystroke is going into something people type in
function typingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(type);
  }
  return false;
}

// The page's own search box: the first visible one inside the main column
// (tables, lists and settings pages label theirs "Search ...")
function pageSearchBox(): HTMLInputElement | null {
  const boxes = document.querySelectorAll<HTMLInputElement>(
    '.main input[type="search"], .main input[placeholder^="Search"], .main input[aria-label^="Search"]'
  );
  for (const box of boxes) if (box.offsetParent !== null && !box.disabled) return box;
  return null;
}

export function ShortcutsHost() {
  const { me } = useApp();
  const navigate = useNavigate();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<KeyboardShortcut[]>([]);
  // the first key of a two-key shortcut, while waiting for the second
  const pending = useRef<{ key: string; at: number } | null>(null);
  const { mine, shared } = effectiveShortcuts(list, me.user?.id);
  const active = useRef<KeyboardShortcut[]>([]);
  active.current = [...mine, ...shared];

  useEffect(() => {
    const load = () => { loadKeyboardShortcuts().then(setList).catch(() => setList([])); };
    load();
    return onKeyboardShortcutsChanged(load);
  }, []);
  // the sheet shows the latest list (another tab may have changed it)
  useEffect(() => { if (open) loadKeyboardShortcuts().then(setList).catch(() => undefined); }, [open]);

  useEffect(() => {
    const run = (s: KeyboardShortcut) => {
      if (isExternal(s.target)) window.open(s.target, '_blank', 'noopener,noreferrer');
      else navigate(s.target, { state: FRESH_TRAIL });
    };
    const onOpen = () => setOpen(true);
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.defaultPrevented || e.repeat) return;
      if (typingTarget(e.target)) return;
      // a dialog or the palette is open: its own keys win
      if (document.querySelector('.overlay')) return;
      if (e.altKey) {
        const combo = altCombo(e);
        const hit = combo && active.current.find((s) => s.keys === combo);
        if (hit) {
          e.preventDefault();
          pending.current = null;
          run(hit);
        }
        return;
      }
      const key = e.shiftKey ? null : keyOf(e);
      const first = pending.current;
      pending.current = null;
      if (key && first && Date.now() - first.at <= SEQUENCE_MS) {
        const hit = active.current.find((s) => s.keys === `${first.key} ${key}`);
        if (hit) {
          e.preventDefault();
          run(hit);
          return;
        }
      }
      if (key && active.current.some((s) => isSequence(s.keys) && s.keys.startsWith(`${key} `))) {
        pending.current = { key, at: Date.now() };
        return;
      }
      if (e.key === '?') {
        e.preventDefault();
        setOpen(true);
      } else if (e.key === '/') {
        const box = pageSearchBox();
        if (box) {
          e.preventDefault();
          box.focus();
          box.select();
        }
      }
    };
    window.addEventListener(OPEN_EVENT, onOpen);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener(OPEN_EVENT, onOpen);
      window.removeEventListener('keydown', onKey);
    };
  }, [navigate]);

  if (!open) return null;
  const here = `${location.pathname}${location.search}${location.hash}`;
  const addHere = () => {
    setOpen(false);
    // the tab title's first part ("Acme Inc · Companies · ProfitPad CRM") names it
    const title = document.title.split(' · ')[0].trim().slice(0, 100);
    navigate(`/settings/keyboard-shortcuts?new=1&target=${encodeURIComponent(here)}${title ? `&label=${encodeURIComponent(title)}` : ''}`);
  };
  const manage = () => {
    setOpen(false);
    navigate('/settings/keyboard-shortcuts');
  };
  const groups = [
    ...SHORTCUTS,
    ...(mine.length ? [{ group: 'Your shortcuts', rows: mine.map((s) => ({ keys: keyCaps(s.keys), label: s.label })) }] : []),
    ...(shared.length ? [{ group: 'Shared shortcuts', rows: shared.map((s) => ({ keys: keyCaps(s.keys), label: s.label })) }] : [])
  ];
  return (
    <Modal title="Keyboard shortcuts" onClose={() => setOpen(false)} className="shortcuts-sheet"
      footer={<>
        <button type="button" className="btn" onClick={manage}>Manage shortcuts</button>
        <button type="button" className="btn primary" onClick={addHere}><Plus size={14} /> Add a shortcut for this page</button>
      </>}>
      {groups.map((g) => (
        <section key={g.group} className="shortcuts-group">
          <h3>{g.group}</h3>
          <dl>
            {g.rows.map((r, i) => (
              <div key={`${r.label}-${i}`} className="shortcuts-row">
                <dt>{r.keys.map((k, j) => (k === 'then' ? <span key={j} className="muted small">then</span> : <kbd key={j}>{k}</kbd>))}</dt>
                <dd>{r.label}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </Modal>
  );
}
