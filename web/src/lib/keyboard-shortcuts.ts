import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { api, type CustomViewSummary, type Me, type NavItem, type ObjectSummary } from './api';
import { SETTINGS_PAGES, flatNavLinks, settingsAllowed } from './nav';

// Keyboard shortcuts people add themselves (api/src/keyboard-shortcuts.ts,
// Settings > Keyboard shortcuts). ShortcutsHost runs them and lists them in
// the "?" sheet. Keys are stored as "alt+d", "alt+shift+d" or "g c".

export interface KeyboardShortcut {
  id: string;
  keys: string;
  label: string;
  target: string;
  shared: boolean;
  added_by: { id: string; name: string | null } | null;
  can_edit: boolean;
  created_at: string;
  updated_at: string;
}

export const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

// the rules the API checks, so the CRM says what is wrong before saving
export const KEYS_RE = /^(alt\+(shift\+)?[a-z0-9]|[a-z0-9] [a-z0-9])$/;
export const BROWSER_KEYS = new Set(['alt+d', 'alt+e', 'alt+f']);
export const SEQUENCE_MS = 1500;

export const isSequence = (keys: string) => keys.includes(' ');

// "alt+shift+d" as key caps: ["⌥", "⇧", "D"] on a Mac, ["Alt", "Shift", "D"] elsewhere; "g c" as ["G", "then", "C"]
export function keyCaps(keys: string): string[] {
  if (isSequence(keys)) return keys.split(' ').flatMap((k, i) => (i ? ['then', k.toUpperCase()] : [k.toUpperCase()]));
  return keys.split('+').map((k) => (k === 'alt' ? (mac ? '⌥' : 'Alt') : k === 'shift' ? (mac ? '⇧' : 'Shift') : k.toUpperCase()));
}

// The letter or digit a keystroke is on, by its place on the keyboard (Option
// on a Mac turns e.key into a symbol, so e.code says which key it was)
export function keyOf(e: KeyboardEvent | ReactKeyboardEvent): string | null {
  const m = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(e.code);
  if (m) return (m[1] ?? m[2]).toLowerCase();
  return /^[a-z0-9]$/i.test(e.key) ? e.key.toLowerCase() : null;
}

// "alt+d" or "alt+shift+d" for an Alt keystroke, else null
export function altCombo(e: KeyboardEvent | ReactKeyboardEvent): string | null {
  if (!e.altKey || e.ctrlKey || e.metaKey) return null;
  const k = keyOf(e);
  return k ? `alt+${e.shiftKey ? 'shift+' : ''}${k}` : null;
}

export function keysProblem(keys: string): string | null {
  if (!keys) return null;
  if (BROWSER_KEYS.has(keys)) return `${keyCaps(keys).join(' ')} belongs to the browser on Windows and Linux. Pick another.`;
  if (!KEYS_RE.test(keys)) return 'Press Alt (Option on a Mac) with a letter or digit, or two letters or digits one after the other.';
  return null;
}

export function targetProblem(t: string): string | null {
  const v = t.trim();
  if (!v) return null;
  if (/\s/.test(v)) return 'Addresses have no spaces.';
  if (v.startsWith('/')) return v.startsWith('//') || v.startsWith('/\\') ? 'A CRM page starts with a single /.' : null;
  try {
    const u = new URL(v);
    if ((u.protocol === 'https:' || u.protocol === 'http:') && u.hostname) return null;
  } catch {
    // falls through
  }
  return 'Use a CRM page starting with / (like /objects/deals) or a web address starting with https://.';
}

export const isExternal = (target: string) => /^https?:\/\//i.test(target);

// What this user's keys do: their own shortcuts, then the shared ones whose
// keys they have not taken for one of their own.
export function effectiveShortcuts(list: KeyboardShortcut[], meId: string | undefined): { mine: KeyboardShortcut[]; shared: KeyboardShortcut[] } {
  const mine = list.filter((s) => !s.shared && s.added_by?.id === meId);
  const taken = new Set(mine.map((s) => s.keys));
  return { mine, shared: list.filter((s) => s.shared && !taken.has(s.keys)) };
}

// Read once a minute at most; Settings > Keyboard shortcuts clears it after a change.
const FRESH_MS = 60_000;
const CHANGED = 'pcrm:keyboard-shortcuts';
let cache: { at: number; list: Promise<KeyboardShortcut[]> } | null = null;
export function loadKeyboardShortcuts(): Promise<KeyboardShortcut[]> {
  if (!cache || Date.now() - cache.at > FRESH_MS) {
    const list = api<{ results: KeyboardShortcut[] }>('GET', '/v1/keyboard-shortcuts').then((r) => r.results);
    cache = { at: Date.now(), list };
    list.catch(() => { cache = null; });
  }
  return cache.list;
}
export function clearKeyboardShortcutCache(): void {
  cache = null;
  window.dispatchEvent(new Event(CHANGED));
}
export function onKeyboardShortcutsChanged(fn: () => void): () => void {
  window.addEventListener(CHANGED, fn);
  return () => window.removeEventListener(CHANGED, fn);
}

// Places a shortcut can open, for the picker: Home, menu links, objects (their
// list and "Create ..."), custom views and Settings pages, each address once.
export interface Place { value: string; label: string; hint?: string }
export function shortcutPlaces(args: {
  me: Me; nav: NavItem[]; navCanEdit: boolean; objects: ObjectSummary[]; objectByName: Map<string, ObjectSummary>; customViews: CustomViewSummary[];
}): Place[] {
  const { me, nav, navCanEdit, objects, objectByName, customViews } = args;
  const out: Place[] = [];
  const seen = new Set<string>();
  const add = (value: string, label: string, hint?: string) => {
    if (seen.has(value)) return;
    seen.add(value);
    out.push({ value, label, hint });
  };
  add('/', 'Home');
  for (const l of flatNavLinks(nav, objectByName, customViews)) add(l.to, l.label, 'menu');
  for (const o of objects) add(`/objects/${o.api_name}`, o.label_plural);
  for (const o of objects) add(`/objects/${o.api_name}?create=1`, `Create ${o.label_singular.toLowerCase()}`);
  for (const v of customViews) add(`/view/#${v.slug}`, v.name?.trim() || v.slug, 'view');
  if (objectByName.has('contacts')) add('/scan', 'Card scanner');
  for (const s of SETTINGS_PAGES) {
    if (settingsAllowed(s.gate, me, navCanEdit, objects)) add(s.path ? `/settings/${s.path}` : '/settings', `Settings > ${s.label}`);
  }
  return out;
}
