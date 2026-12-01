import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

// Keys in a form panel: the CRM's create panel (components/CreateRecordPanel.tsx)
// and a custom view's SidePanel with onSubmit (view-runtime/kit.tsx). Public
// forms do the same in plain DOM (public/form-keys.ts).
// - Enter moves to the next field; after the last one it lands on the submit button
// - Shift+Enter moves back up, except in multi-line text, where it is a new line
// - landing on a dropdown opens its list
// - Cmd+Enter (Mac) or Ctrl+Enter submits (submitShortcut)
// The stops are the values themselves: not the label menu beside an email or
// phone, nor a phone's country picker.

const FIELD = "input:not([type='checkbox']):not([type='radio']):not([type='hidden']):not([type='file']), textarea, .select-face";

export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const SUBMIT_KEYS = `${IS_MAC ? '⌘' : 'Ctrl'}+Enter`;

export function formFields(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FIELD)]
    .filter((el) => !el.closest('.mv-label, .select-menu') && !el.classList.contains('phone-country') && !(el as HTMLInputElement).disabled && el.getClientRects().length > 0);
}

function step(root: HTMLElement, from: Element, dir: 1 | -1): HTMLElement | null {
  const all = formFields(root);
  const i = all.findIndex((el) => el === from || el.contains(from));
  return i >= 0 ? all[i + dir] ?? null : null;
}

function land(el: HTMLElement): void {
  el.focus();
  if (el.classList.contains('select-face')) el.click();
}

// onKeyDown on the panel: Enter to the next field
export function enterToNext(e: ReactKeyboardEvent, root: HTMLElement | null, submit: HTMLElement | null): void {
  const t = e.target as HTMLElement;
  if (e.key !== 'Enter' || e.defaultPrevented || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing || !root) return;
  if (!(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) || t.type === 'checkbox' || t.type === 'radio') return;
  if (!formFields(root).includes(t)) return;
  e.preventDefault();
  const next = step(root, t, 1);
  if (next) land(next);
  else submit?.focus();
}

// onKeyDownCapture on the panel: Shift+Enter up a field, before the field's
// own keys so a closed dropdown does not open instead
export function shiftEnterUp(e: ReactKeyboardEvent, root: HTMLElement | null, submit: HTMLElement | null): void {
  const t = e.target as HTMLElement;
  if (e.key !== 'Enter' || !e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing || !root) return;
  if (t instanceof HTMLTextAreaElement) return; // a new line
  const prev = t === submit ? formFields(root).at(-1) : formFields(root).includes(t) ? step(root, t, -1) : undefined;
  if (prev === undefined) return;
  e.preventDefault();
  e.stopPropagation();
  if (prev) land(prev);
}

// window keydown (capture): Cmd/Ctrl+Enter, from any field or open list
export function submitShortcut(e: KeyboardEvent, submit: () => void): boolean {
  if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.isComposing || document.querySelector('.modal')) return false;
  e.preventDefault();
  e.stopPropagation();
  submit();
  return true;
}
