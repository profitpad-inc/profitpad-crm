import { useEffect, useRef, useState, type RefObject } from 'react';

// Keeps keyboard focus inside an open dialog (Modal in components/ui.tsx, the
// confirm dialogs, the create side panel), the way a screen reader and a
// keyboard user expect from aria-modal:
// - on open, focus moves in (to whatever the dialog focused itself, else the
//   dialog box, so the next Tab lands on its first control);
// - Tab and Shift+Tab cycle through the dialog's own controls;
// - on close, focus goes back to the control that opened it, if it is still
//   on the page.
// Dialogs stack: a confirm opened over the create panel takes over, and the
// panel gets the keyboard back when it closes. Menus and pickers drawn on
// <body> (Select, Menu, the date picker) are left alone, so Tab inside them
// still works as they want.

const stack: HTMLElement[] = [];

// the dialog on top, the only one that answers Tab and Escape
export function isTopDialog(el: HTMLElement | null): boolean {
  return !!el && stack[stack.length - 1] === el;
}

const FOCUSABLE = [
  'a[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])', 'select:not([disabled])',
  'textarea:not([disabled])', '[tabindex]:not([tabindex="-1"])', '[contenteditable="true"]'
].join(',');

export function focusableIn(el: HTMLElement): HTMLElement[] {
  return [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) =>
    x.tabIndex >= 0 && !x.closest('[hidden], [inert]') && x.getClientRects().length > 0
  );
}

// active: false leaves the dialog untrapped (a panel that is not on top of
// anything, say). initial: what to focus on open when nothing inside has
// focus yet; by default the dialog box itself (give it tabIndex={-1}).
export function useFocusTrap(ref: RefObject<HTMLElement | null>, active = true, initial?: () => HTMLElement | null | undefined) {
  // read while rendering, before any autoFocus inside the dialog moves focus
  const [opener] = useState(() => (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null));
  // the latest `active`, read by the cleanup to tell a close from a re-run
  const stillActive = useRef(active);
  stillActive.current = active;
  useEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    stack.push(el);
    if (!el.contains(document.activeElement)) (initial?.() ?? el).focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || e.defaultPrevented || !isTopDialog(el)) return;
      const now = document.activeElement;
      const inside = !!now && el.contains(now);
      // focus in a menu or picker on <body> (a portal): it handles Tab itself
      if (!inside && now && now !== document.body && !document.getElementById('root')?.contains(now)) return;
      const items = focusableIn(el);
      if (items.length === 0) { e.preventDefault(); el.focus(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      if (!inside) { e.preventDefault(); (e.shiftKey ? last : first).focus(); return; }
      if (e.shiftKey && (now === first || now === el)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && now === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      const i = stack.lastIndexOf(el);
      if (i >= 0) stack.splice(i, 1);
      // still on the page: not a close but React's development re-run of
      // effects (StrictMode), which mounts this again at once; moving focus
      // out here would undo the focus the dialog gave itself
      if (el.isConnected && stillActive.current) return;
      // back to the opener, unless focus has already moved somewhere real
      // (a link inside the dialog went to another page, a second dialog took it)
      const now = document.activeElement;
      if (opener && opener.isConnected && opener !== document.body && (!now || now === document.body || el.contains(now))) {
        opener.focus({ preventScroll: true });
      }
    };
    // opened once; `initial` is read on open only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
}
