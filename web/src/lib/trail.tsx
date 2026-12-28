import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation, useNavigationType, type Location } from 'react-router-dom';
import type { CustomViewSummary, NavItem, ObjectSummary } from './api';
import { useApp } from './app-context';
import { isNavActive, navHolds } from './nav';
import { recordVisit } from './recent';

// The trail: the pages someone clicked through to reach the one they are on
// (Pipeline > a deal > its quote). It starts over when they pick something
// from the menu or search, grows when a page links to another, and is cut back
// when they return to a page already on it. The record back link, the sidebar
// highlight and the tab title read it. The crumb bar does not: it shows the
// page's place in the app (see TrailValue.place).

export interface Crumb {
  // the page, whatever its params: a view's slug, a record, an object's table
  key: string;
  // its full address as last seen (filters, an open panel), so going back restores it
  to: string;
  // a name the page gave itself (a record's name); null until it does
  label: string | null;
}

// navigation state for links that start a new trail (the menu, search)
export const FRESH_TRAIL = { trail: 'reset' } as const;
// and for links back to a page already on it: a table shows the rows and place it was left at (lib/table-place.ts)
export const BACK_TRAIL = { trail: 'back' } as const;

const BASE_TITLE = 'ProfitPad CRM';
const MAX_CRUMBS = 6;
const STORE_KEY = 'pcrm.trail';
const RECORD_PATH = /^\/objects\/([^/]+)\/([^/]+)\/?$/;
const TABLE_PATH = /^\/objects\/([^/]+)\/?$/;

type Place = Pick<Location, 'pathname' | 'search' | 'hash'>;

function viewSlug(hash: string): string {
  return hash.replace(/^#/, '').split('?')[0].toLowerCase();
}

export function pageKey(loc: Place): string {
  if (loc.pathname.replace(/\/$/, '') === '/view') return `view:${viewSlug(loc.hash)}`;
  if (loc.pathname.startsWith('/settings')) return 'settings';
  return loc.pathname.replace(/\/$/, '') || '/';
}

function placeOf(to: string): Place {
  const url = new URL(to, window.location.origin);
  return { pathname: url.pathname, search: url.search, hash: url.hash };
}

function isRecord(key: string): boolean {
  return RECORD_PATH.test(key);
}

function findNavLabel(items: NavItem[], slug: string): string | undefined {
  for (const item of items) {
    if (item.type === 'section') {
      const found = findNavLabel(item.items, slug);
      if (found) return found;
    } else if (item.type === 'custom_view' && item.slug === slug && item.label) return item.label;
  }
  return undefined;
}

// What to call a page that has not named itself: the menu's label for a view
// (so the crumb matches the sidebar), the object's label for tables and records.
function defaultLabel(key: string, nav: NavItem[], objectByName: Map<string, ObjectSummary>, customViews: CustomViewSummary[]): string {
  if (key.startsWith('view:')) {
    const slug = key.slice(5);
    return findNavLabel(nav, slug) ?? customViews.find((v) => v.slug === slug)?.name ?? slug ?? 'View';
  }
  if (key === '/') return 'Home';
  if (key === '/scan') return 'Card scanner';
  if (key === 'settings') return 'Settings';
  const record = RECORD_PATH.exec(key);
  if (record) return objectByName.get(record[1])?.label_singular ?? record[1];
  const table = TABLE_PATH.exec(key);
  if (table) return objectByName.get(table[1])?.label_plural ?? (table[1] === 'lists' ? 'Lists' : table[1]);
  return 'Page';
}

function readStored(): Crumb[] {
  try {
    const raw = JSON.parse(sessionStorage.getItem(STORE_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter((c): c is Crumb => !!c && typeof c.key === 'string' && typeof c.to === 'string' && c.to.startsWith('/'));
  } catch {
    return [];
  }
}

interface TrailValue {
  // oldest first; the last one is the page on screen. Labels are filled in.
  crumbs: { key: string; to: string; label: string }[];
  // the menu section the trail started in, when it started from a menu page inside one
  section: string | null;
  // the crumb bar's content: where this page sits in the app (Object > Record), worked out from
  // the address alone, never from the pages visited before, so an archived record
  // is never shown as a parent and a record opened straight from a link still gets its object
  place: { crumbs: { key: string; to: string; label: string }[]; section: string | null };
  // where the menu should show the user as being: the page itself when it is in the menu, else the
  // nearest page behind it on the trail that is
  navPlace: (items: NavItem[]) => Place;
  setLabel: (key: string, label: string | null) => void;
  // a page's own name for the browser tab (useTabTitle), kept apart from its crumb label
  setTabTitle: (key: string, title: string | null) => void;
}

const TrailContext = createContext<TrailValue | null>(null);

function sectionOf(items: NavItem[], place: Place): string | null {
  for (const item of items) {
    if (item.type === 'section' && navHolds(item, place as Location)) return item.label;
  }
  return null;
}

export function TrailProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const type = useNavigationType();
  const { nav, objectByName, customViews } = useApp();
  // ahead: crumbs dropped by going back, so Forward can put them on again
  const [state, setState] = useState<{ trail: Crumb[]; ahead: Crumb[] }>(() => {
    const stored = readStored();
    // a reload keeps the trail; a fresh tab on another page starts a new one
    return { trail: stored.length > 0 && stored[stored.length - 1].key === pageKey(window.location) ? stored : [], ahead: [] };
  });
  const trail = state.trail;

  const to = `${location.pathname}${location.search}${location.hash}`;
  const key = pageKey(location);
  const reset = (location.state as { trail?: unknown } | null)?.trail === 'reset';
  useEffect(() => {
    setState((prev) => {
      const last = prev.trail[prev.trail.length - 1];
      // the same page with other params (a tab, a filter, a panel): only its address changes
      if (last?.key === key) return last.to === to ? prev : { ...prev, trail: [...prev.trail.slice(0, -1), { ...last, to }] };
      const fresh: Crumb = { key, to, label: null };
      if (reset) return { trail: [fresh], ahead: [] };
      const at = prev.trail.findIndex((c) => c.key === key);
      // back to a page already on the trail
      if (at >= 0) return { trail: [...prev.trail.slice(0, at), { ...prev.trail[at], to }], ahead: [...prev.trail.slice(at + 1), ...prev.ahead] };
      if (type === 'REPLACE') return { ...prev, trail: [...prev.trail.slice(0, -1), fresh] };
      if (type === 'POP') {
        if (prev.ahead[0]?.key === key) return { trail: [...prev.trail, { ...prev.ahead[0], to }], ahead: prev.ahead.slice(1) };
        return { trail: [fresh], ahead: [] };
      }
      return { trail: [...prev.trail, fresh].slice(-MAX_CRUMBS), ahead: [] };
    });
  }, [key, to, reset, type]);

  useEffect(() => {
    try {
      sessionStorage.setItem(STORE_KEY, JSON.stringify(trail));
    } catch {
      // the trail still works for this page load
    }
  }, [trail]);

  const setLabel = useCallback((forKey: string, label: string | null) => {
    setState((prev) => (prev.trail.some((c) => c.key === forKey && c.label !== label) ? { ...prev, trail: prev.trail.map((c) => (c.key === forKey ? { ...c, label } : c)) } : prev));
  }, []);

  // the browser tab name a page asked for (useTabTitle), for the page with this key only
  const [tabTitle, setTabTitleState] = useState<{ key: string; title: string } | null>(null);
  const setTabTitle = useCallback((forKey: string, title: string | null) => {
    setTabTitleState((prev) => {
      if (title) return prev?.key === forKey && prev.title === title ? prev : { key: forKey, title };
      // clearing: only the page that set it may clear it, so a page leaving after the next one
      // has named itself does not wipe the new name
      return prev?.key === forKey ? null : prev;
    });
  }, []);

  const value = useMemo<TrailValue>(() => {
    // before the effect above has caught up with a navigation, show the page itself
    const current = trail.length > 0 && trail[trail.length - 1].key === key ? trail : [...trail.filter((c) => c.key !== key), { key, to, label: null }];
    const crumbs = current.map((c) => ({ key: c.key, to: c.to, label: c.label ?? defaultLabel(c.key, nav, objectByName, customViews) }));
    const navPlace = (items: NavItem[]): Place => {
      for (let i = crumbs.length - 1; i >= 0; i--) {
        // a record lights its object's menu item only when nothing behind it on the trail is in the menu
        if (isRecord(crumbs[i].key)) continue;
        const place = placeOf(crumbs[i].to);
        if (items.some((item) => navHolds(item, place as Location))) return place;
      }
      return location;
    };
    // the place: a record sits under its object's table (reusing the table's last address on the
    // trail, so its filters come back); any other page stands on its own
    const here = crumbs[crumbs.length - 1];
    const record = RECORD_PATH.exec(key);
    let place: TrailValue['place'];
    if (record) {
      const tableKey = `/objects/${record[1]}`;
      const tableTo = crumbs.find((c) => c.key === tableKey)?.to ?? tableKey;
      place = {
        crumbs: [{ key: tableKey, to: tableTo, label: defaultLabel(tableKey, nav, objectByName, customViews) }, here],
        section: sectionOf(nav, placeOf(tableTo))
      };
    } else {
      place = { crumbs: [here], section: sectionOf(nav, location) };
    }
    return { crumbs, section: sectionOf(nav, placeOf(crumbs[0].to)), place, navPlace, setLabel, setTabTitle };
  }, [trail, key, to, nav, objectByName, customViews, location, setLabel, setTabTitle]);

  // Recently viewed (Home, the search palette): a record counts once its page has named itself
  const last = trail[trail.length - 1];
  const visitKey = last && isRecord(last.key) && last.label ? last.key : null;
  const visitLabel = visitKey ? last.label : null;
  useEffect(() => {
    if (visitKey && visitLabel) recordVisit(visitKey, visitLabel);
  }, [visitKey, visitLabel]);

  // the tab title follows the page on screen: its own tab name when it gave one, else its crumb
  const title = tabTitle?.key === key ? tabTitle.title : value.crumbs[value.crumbs.length - 1].label;
  useEffect(() => {
    document.title = key === '/' ? BASE_TITLE : `${title} · ${BASE_TITLE}`;
  }, [title, key]);

  return <TrailContext.Provider value={value}>{children}</TrailContext.Provider>;
}

export function useTrail(): TrailValue {
  const value = useContext(TrailContext);
  if (!value) throw new Error('useTrail needs a TrailProvider');
  return value;
}

// The page before this one on the trail (null when the trail starts here)
export function useTrailBack(): { to: string; label: string } | null {
  const { crumbs } = useTrail();
  return crumbs.length > 1 ? crumbs[crumbs.length - 2] : null;
}

// A page names itself on the trail (a record's name); pass null while loading
export function useCrumbLabel(label: string | null | undefined): void {
  const location = useLocation();
  const { setLabel } = useTrail();
  const key = pageKey(location);
  useEffect(() => {
    if (label) setLabel(key, label);
  }, [key, label, setLabel]);
}

// A page names the browser tab ("Properties · Settings" becomes
// "Properties · Settings · ProfitPad CRM") without changing its crumb label;
// pass null to fall back to the crumb. The name is dropped when the page goes.
export function useTabTitle(title: string | null | undefined): void {
  const location = useLocation();
  const { setTabTitle } = useTrail();
  const key = pageKey(location);
  useEffect(() => {
    setTabTitle(key, title || null);
    return () => setTabTitle(key, null);
  }, [key, title, setTabTitle]);
}

// The location the menu highlights from (see TrailValue.navPlace)
export function useNavPlace(items: NavItem[]): Location {
  return useTrail().navPlace(items) as Location;
}
