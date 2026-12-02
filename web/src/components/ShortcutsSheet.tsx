import { useEffect, useState } from 'react';
import { Modal } from './ui';

// The keyboard shortcuts sheet. "?" opens it (when no text box has focus), as
// do "Keyboard shortcuts" in the avatar menu and in the search palette, which
// call openShortcuts(). "/" puts the cursor in the page's own search box when
// the page has one. ShortcutsHost listens for all of it; the desktop sidebar
// and the phone bottom bar each mount one (only one of them is on screen).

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
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (typingTarget(e.target)) return;
      // a dialog or the palette is open: its own keys win
      if (document.querySelector('.overlay')) return;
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
  }, []);

  if (!open) return null;
  return (
    <Modal title="Keyboard shortcuts" onClose={() => setOpen(false)} className="shortcuts-sheet">
      {SHORTCUTS.map((g) => (
        <section key={g.group} className="shortcuts-group">
          <h3>{g.group}</h3>
          <dl>
            {g.rows.map((r) => (
              <div key={r.label} className="shortcuts-row">
                <dt>{r.keys.map((k, i) => <kbd key={i}>{k}</kbd>)}</dt>
                <dd>{r.label}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </Modal>
  );
}
