import { useEffect, useState, type ComponentType } from 'react';
import { createLucideIcon, LayoutDashboard, type LucideIcon, type LucideIconData, type LucideProps } from 'lucide-react';
import { groups, version } from 'virtual:icon-groups';
import { api } from './api';
import { iconGroup } from './icon-groups';
import { wasOnlyPreload } from './updated-app';

// Any Lucide icon by name (kebab case, like chart-column), for the menu icons
// of custom views, sections and objects. An icon's small file (one of 64,
// web/vite.icons.ts) loads the first time it is drawn, and this browser keeps
// the drawing, so the menu shows it at once from then on. While a file loads
// the icon's place is empty, never another icon; the fallback is for names
// Lucide does not have. Only the icon picker loads the full set.

const toPascal = (name: string) => name.split('-').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');

export const DEFAULT_VIEW_ICON = LayoutDashboard;

const Blank = /* @__PURE__ */ createLucideIcon({ size: 24, node: [] });

// ---- drawings kept in this browser --------------------------------------------------

const keptKey = () => `pcrm.icons.${version}`;
const KEPT_MAX = 60;
const SHAPES = ['path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse'];
const isDrawing = (d: LucideIconData | undefined) => Array.isArray(d?.node) && d.node.every((shape) =>
  Array.isArray(shape) && shape.length === 2 && SHAPES.includes(shape[0])
  && !!shape[1] && Object.values(shape[1]).every((v) => typeof v === 'string' || typeof v === 'number'));

// by component name; null when Lucide has no such icon
const icons = new Map<string, LucideIcon | null>();
let kept: Record<string, LucideIconData> | null = null;

// read the first time an icon is drawn by name
function readKept(): Record<string, LucideIconData> {
  if (kept) return kept;
  kept = {};
  try {
    const stored = JSON.parse(localStorage.getItem(keptKey()) ?? '{}') as Record<string, LucideIconData>;
    for (const [name, data] of Object.entries(stored)) {
      if (!isDrawing(data)) continue;
      kept[name] = data;
      icons.set(name, createLucideIcon(data));
    }
  } catch {
    // blocked or unreadable storage: the icons load again
  }
  return kept;
}

function knownIcon(name: string): LucideIcon | null | undefined {
  readKept();
  return icons.get(name);
}

function keep(name: string, data: LucideIconData): void {
  // the newest ones, when there are too many
  kept = Object.fromEntries([...Object.entries(readKept()), [name, data]].slice(-KEPT_MAX));
  try {
    const old = Object.keys(localStorage).filter((k) => k.startsWith('pcrm.icons.') && k !== keptKey());
    for (const k of old) localStorage.removeItem(k);
    localStorage.setItem(keptKey(), JSON.stringify(kept));
  } catch {
    // not kept
  }
}

// ---- one icon -----------------------------------------------------------------------

async function loadIcon(name: string): Promise<void> {
  try {
    const { default: group } = await groups[iconGroup(name)]!();
    if (icons.has(name)) return;
    const data = Object.hasOwn(group, name) ? group[name] : undefined;
    icons.set(name, data ? createLucideIcon(data) : null);
    if (data) keep(name, data);
  } catch (err) {
    // a missing icon is no reason to load the page again
    wasOnlyPreload(err);
    throw err;
  }
}

export function ViewIcon({ icon, fallback = DEFAULT_VIEW_ICON, ...props }: Omit<LucideProps, 'name'> & { icon: string | null | undefined; fallback?: ComponentType<Omit<LucideProps, 'name'>> }) {
  const name = icon ? toPascal(icon) : null;
  const [, redraw] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);
  const found = name ? knownIcon(name) : null;
  const missing = !!name && found === undefined;
  useEffect(() => {
    if (!missing) return;
    let gone = false;
    loadIcon(name).then(() => { if (!gone) redraw((n) => n + 1); }, () => { if (!gone) setFailed(name); });
    return () => { gone = true; };
  }, [name, missing]);
  const Icon = found ?? (missing && failed !== name ? Blank : fallback);
  return <Icon {...props} />;
}

// ---- the picker ---------------------------------------------------------------------

type IconSet = Record<string, LucideIcon>;
let iconSet: IconSet | null = null;
let loading: Promise<IconSet> | null = null;

function loadIcons(): Promise<IconSet> {
  // the per-icon index (not the package entry the app imports statically), so
  // the bundler keeps it in its own chunk
  // @ts-ignore no type declarations for this deep path
  loading ??= import('lucide-react/dist/esm/icons/index.mjs').then((m: unknown) => (iconSet = m as IconSet));
  return loading;
}

// Valid names come from the API (the same Lucide version), so the picker only
// offers names the API accepts.
let names: Promise<string[]> | null = null;
export function loadIconNames(): Promise<string[]> {
  names ??= api<{ results: string[] }>('GET', '/v1/ui/icons').then((r) => r.results).catch((e) => {
    names = null;
    throw e;
  });
  return names;
}

export function useIcons(): { names: string[]; set: IconSet | null } {
  const [list, setList] = useState<string[]>([]);
  const [set, setSet] = useState<IconSet | null>(iconSet);
  useEffect(() => {
    loadIcons().then(setSet).catch(() => undefined);
    loadIconNames().then(setList).catch(() => undefined);
  }, []);
  return { names: list, set };
}

export { toPascal };
