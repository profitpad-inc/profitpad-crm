import { FRESH_TRAIL } from '../lib/trail';
import { useCalling } from '../lib/calling';
import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { useNavigate } from 'react-router-dom';
import type { LucideProps } from 'lucide-react';
import { ArrowRight, Clock, IdCard, Keyboard, Moon, MonitorSmartphone, Phone, Plus, Search, Settings as SettingsIcon, Sun, Upload } from 'lucide-react';
import { useIsMobile } from '../lib/use-mobile';
import { useLockPageScroll } from '../lib/pin-editor';
import { useApp } from '../lib/app-context';
import { api, can, getSchema, type CrmRecord, type ObjectDef, type SearchResult } from '../lib/api';
import { CallIcon } from './CallIcon';
import { primaryValue } from '../lib/multi-values';
import { displayPhone } from '../lib/phone-display';
import { HomeIcon, formatValue, nameProperties, objectIcon, recordName } from '../lib/display';
import { ACCOUNT_SECTIONS, SETTINGS_PAGES, flatNavLinks, scrollToSection, settingsAllowed } from '../lib/nav';
import { ViewIcon } from '../lib/lucide-icons';
import { recentVisits } from '../lib/recent';
import { openShortcuts } from './ShortcutsSheet';

// The search palette (Cmd/Ctrl+K, Search in the sidebar and the phone bar).
// Above the records it offers "Go to" (every menu item, object, custom view
// and Settings page by name) and "Actions" (create a record, import, switch
// light or dark), matched in the browser as you type. Records come from the
// objects people look things up in most, five results each, every row with a
// muted second line (email, company, amount, stage) so records with the same
// name can be told apart. With an empty box it lists recently viewed records.

// a chip picked: this many of that object's matches
const ONLY_LIMIT = 50;
const SEARCHED = ['contacts', 'companies', 'deals', 'tickets', 'tasks', 'products', 'orders', 'invoices', 'quotes', 'services'];
// the second line of a record row: the first two of these the object has and the record fills in
const DETAIL_PROPERTIES: Record<string, string[]> = {
  contacts: ['email', 'company', 'job_title', 'phone'],
  companies: ['domain', 'city', 'industry'],
  deals: ['amount', 'stage', 'close_date'],
  tickets: ['status', 'priority', 'stage'],
  tasks: ['due_at', 'status'],
  products: ['sku', 'price'],
  orders: ['status', 'total', 'amount'],
  invoices: ['status', 'total', 'amount'],
  quotes: ['status', 'total', 'amount']
};
const DEFAULT_DETAIL = ['email', 'status', 'stage'];
// objects the "Create ..." actions are offered for (when the user may create them)
const CREATABLE = ['contacts', 'companies', 'deals', 'tickets', 'tasks'];
const GOTO_LIMIT = 6;
const ACTION_LIMIT = 4;
const RECENT_LIMIT = 8;

type IconType = ComponentType<Omit<LucideProps, 'name'>>;
// a "Go to", "Actions" or "Recently viewed" row
interface Entry { key: string; label: string; detail?: string; keywords?: string; Icon: IconType; iconName?: string | null; run: () => void }
interface Found { object: string; schema: ObjectDef | null; result: SearchResult }

const normalize = (s: string) => s.trim().replace(/\s+/g, ' ');

// every word of the query appears somewhere in the entry; label matches rank first
function matchEntries(entries: Entry[], query: string, limit: number): Entry[] {
  const words = query.toLowerCase().split(' ').filter(Boolean);
  if (words.length === 0) return [];
  return entries
    .map((e) => {
      const label = e.label.toLowerCase();
      const hay = `${label} ${e.keywords ?? ''} ${e.detail ?? ''}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) return null;
      const q = words.join(' ');
      const score = label.startsWith(q) ? 0 : label.includes(q) ? 1 : words.every((w) => label.includes(w)) ? 2 : 3;
      return { e, score };
    })
    .filter((x): x is { e: Entry; score: number } => !!x)
    .sort((a, b) => a.score - b.score || a.e.label.length - b.e.label.length)
    .slice(0, limit)
    .map((x) => x.e);
}

// The muted second line of a record row
function recordDetail(object: string, schema: ObjectDef | null, r: CrmRecord): string {
  if (!schema) return '';
  const name = recordName(r);
  const parts: string[] = [];
  for (const api of DETAIL_PROPERTIES[object] ?? DEFAULT_DETAIL) {
    const p = schema.properties.find((x) => x.api_name === api);
    if (!p) continue;
    let text = '';
    try {
      text = formatValue(p, r.properties[api]);
    } catch {
      text = '';
    }
    // a contact named by its email: the email is not news on the second line
    if (text && text !== name) parts.push(text);
    if (parts.length === 2) break;
  }
  return parts.join(' · ');
}

function detailProperties(object: string, schema: ObjectDef): string[] {
  const names = new Set(schema.properties.map((p) => p.api_name));
  return (DETAIL_PROPERTIES[object] ?? DEFAULT_DETAIL).filter((n) => names.has(n));
}

async function searchObject(object: string, query: string, limit: number): Promise<Found> {
  try {
    const schema = await getSchema(object);
    const result = await api<SearchResult>('QUERY', `/v1/objects/${object}/search`, {
      query, limit, properties: [...new Set([...nameProperties(schema.properties), ...detailProperties(object, schema)])]
    });
    return { object, schema, result };
  } catch {
    return { object, schema: null, result: { total: 0, results: [], next: null } };
  }
}

export function SearchPalette({ onClose }: { onClose: () => void }) {
  // on a phone the page behind holds still
  const mobile = useIsMobile();
  useLockPageScroll(mobile);
  const { me, nav, navCanEdit, objects, objectByName, customViews, colorMode, setColorMode } = useApp();
  const calling = useCalling();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Found[]>([]);
  // the query the records shown were found with: the typed one, or its two words swapped
  // when the typed order found nothing ("Becher Christopher")
  const [effective, setEffective] = useState('');
  const [busy, setBusy] = useState(false);
  // a chip under the search box: only that object's matches, more of them
  const [only, setOnly] = useState<string | null>(null);
  const [onlyResult, setOnlyResult] = useState<SearchResult | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // the row the arrow keys are on (Enter opens it); the first one to start with
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  // objects this user may create records in, for the "Create ..." actions
  const [creatable, setCreatable] = useState<string[]>([]);
  const [recent] = useState(recentVisits);

  useEffect(() => inputRef.current?.focus(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    const candidates = CREATABLE.filter((o) => objectByName.has(o));
    void Promise.all(candidates.map((o) => getSchema(o).then((s) => (s.permissions.create ? o : null)).catch(() => null)))
      .then((list) => { if (!cancelled) setCreatable(list.filter((o): o is string => !!o)); });
    return () => { cancelled = true; };
  }, [objectByName]);

  const query = normalize(q);

  useEffect(() => {
    if (query.length < 2) {
      setResults([]);
      setEffective('');
      return;
    }
    let cancelled = false;
    setBusy(true);
    const handle = setTimeout(async () => {
      const searchable = [...SEARCHED.filter((o) => objectByName.has(o)), ...objects.filter((o) => o.kind === 'custom').map((o) => o.api_name)];
      let used = query;
      let found = await Promise.all(searchable.map((object) => searchObject(object, used, 5)));
      // nothing for two words: try them the other way round (last name first)
      const words = query.split(' ');
      if (!cancelled && words.length === 2 && found.every((f) => f.result.total === 0)) {
        used = `${words[1]} ${words[0]}`;
        found = await Promise.all(searchable.map((object) => searchObject(object, used, 5)));
      }
      if (!cancelled) {
        setResults(found.filter((f) => f.result.total > 0));
        setEffective(used);
        setBusy(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [query, objects, objectByName]);

  // the chosen object no longer has matches (the query changed): back to all
  useEffect(() => {
    if (only && !results.some((r) => r.object === only)) setOnly(null);
  }, [results, only]);

  useEffect(() => {
    setOnlyResult(null);
    if (!only || effective.length < 2) return;
    let cancelled = false;
    void searchObject(only, effective, ONLY_LIMIT).then((f) => {
      // on failure the five from the all-objects search stay on screen
      if (!cancelled && f.schema) setOnlyResult(f.result);
    });
    return () => { cancelled = true; };
  }, [only, effective]);

  const shown = only
    ? results.filter((r) => r.object === only).map((r) => ({ ...r, result: onlyResult ?? r.result }))
    : results;

  function go(path: string) {
    onClose();
    navigate(path, { state: FRESH_TRAIL });
  }

  // "Go to": every place in the app by name, each address once
  const gotoEntries = useMemo<Entry[]>(() => {
    const out: Entry[] = [];
    const seen = new Set<string>();
    const add = (e: Omit<Entry, 'key' | 'run'> & { to: string; after?: () => void }) => {
      if (seen.has(e.to)) return;
      seen.add(e.to);
      out.push({ ...e, key: `goto:${e.to}`, run: () => { go(e.to); e.after?.(); } });
    };
    add({ to: '/', label: 'Home', Icon: HomeIcon });
    for (const l of flatNavLinks(nav, objectByName, customViews)) add({ to: l.to, label: l.label, Icon: l.Icon, iconName: l.iconName, detail: 'Menu' });
    for (const o of objects) add({ to: `/objects/${o.api_name}`, label: o.label_plural, Icon: objectIcon(o.api_name), keywords: o.label_singular });
    for (const v of customViews) add({ to: `/view/#${v.slug}`, label: v.name?.trim() || v.slug, Icon: ArrowRight, iconName: v.icon, detail: 'View' });
    if (objectByName.has('contacts')) add({ to: '/scan', label: 'Card scanner', Icon: IdCard, keywords: 'business card scan' });
    for (const s of SETTINGS_PAGES) {
      if (!settingsAllowed(s.gate, me, navCanEdit, objects)) continue;
      add({ to: s.path ? `/settings/${s.path}` : '/settings', label: s.label, Icon: SettingsIcon, detail: 'Settings', keywords: s.keywords });
    }
    for (const s of ACCOUNT_SECTIONS) {
      add({ to: `/settings#${s.id}`, label: s.label, Icon: SettingsIcon, detail: 'Settings > Account', keywords: s.keywords, after: () => scrollToSection(s.id, s.heading) });
    }
    return out;
  }, [nav, objects, objectByName, customViews, me, navCanEdit]); // eslint-disable-line react-hooks/exhaustive-deps

  // "Actions": things to do, by the words people use for them
  const actionEntries = useMemo<Entry[]>(() => {
    const out: Entry[] = [];
    for (const o of creatable) {
      const label = objectByName.get(o)?.label_singular ?? o;
      out.push({ key: `create:${o}`, label: `Create ${label.toLowerCase()}`, keywords: 'new add', Icon: Plus, run: () => go(`/objects/${o}?create=1`) });
    }
    if (creatable.includes('contacts') && can(me, 'import') && !mobile) {
      out.push({ key: 'import:contacts', label: 'Import contacts', keywords: 'upload csv spreadsheet', Icon: Upload, run: () => go('/objects/contacts?import=1') });
    }
    if (objectByName.has('contacts')) out.push({ key: 'scan', label: 'Scan a business card', keywords: 'card scanner photo', Icon: IdCard, run: () => go('/scan') });
    if (calling?.on) out.push({ key: 'call', label: 'Call a number', keywords: 'phone dial keypad', Icon: Phone, run: () => { onClose(); calling.setDialer(true); } });
    if (colorMode !== 'dark') out.push({ key: 'mode:dark', label: 'Use dark mode', keywords: 'appearance theme night', Icon: Moon, run: () => { setColorMode('dark'); onClose(); } });
    if (colorMode !== 'light') out.push({ key: 'mode:light', label: 'Use light mode', keywords: 'appearance theme day', Icon: Sun, run: () => { setColorMode('light'); onClose(); } });
    if (colorMode !== 'system') out.push({ key: 'mode:system', label: 'Match device appearance', keywords: 'dark light mode theme system', Icon: MonitorSmartphone, run: () => { setColorMode('system'); onClose(); } });
    if (!mobile) out.push({ key: 'shortcuts', label: 'Keyboard shortcuts', keywords: 'keys help hotkeys', Icon: Keyboard, run: () => { onClose(); openShortcuts(); } });
    return out;
  }, [creatable, objectByName, me, mobile, colorMode, setColorMode, onClose, calling?.on]); // eslint-disable-line react-hooks/exhaustive-deps

  const recentEntries: Entry[] = query.length === 0
    ? recent.filter((v) => objectByName.has(v.object) || v.object === 'lists').slice(0, RECENT_LIMIT).map((v) => ({
      key: `recent:${v.path}`, label: v.label, detail: objectByName.get(v.object)?.label_singular ?? '', Icon: objectIcon(v.object), run: () => go(v.path)
    }))
    : [];
  const gotos = query.length >= 2 ? matchEntries(gotoEntries, query, GOTO_LIMIT) : [];
  const actions = query.length >= 2 ? matchEntries(actionEntries, query, ACTION_LIMIT) : [];
  const groups: { title: string; entries: Entry[] }[] = [
    { title: 'Recently viewed', entries: recentEntries },
    { title: 'Go to', entries: gotos },
    { title: 'Actions', entries: actions }
  ].filter((g) => g.entries.length > 0);

  // every row on screen, top to bottom, for the arrow keys
  const rows: (() => void)[] = [];
  for (const g of groups) for (const e of g.entries) rows.push(e.run);
  for (const { object, result } of shown) {
    for (const r of result.results) rows.push(() => go(`/objects/${object}/${r.id}`));
    if (result.total > result.results.length) rows.push(() => go(`/objects/${object}?s=${encodeURIComponent(effective)}`));
  }
  const rowCount = rows.length;
  useEffect(() => setActive(0), [q, only]);
  useEffect(() => {
    if (active >= rowCount && rowCount > 0) setActive(rowCount - 1);
  }, [active, rowCount]);
  useEffect(() => {
    listRef.current?.querySelector('.palette-active')?.scrollIntoView({ block: 'nearest' });
  }, [active, rowCount]);

  function onInputKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!rowCount) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % rowCount); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a - 1 + rowCount) % rowCount); }
    else if (e.key === 'Home') { e.preventDefault(); setActive(0); }
    else if (e.key === 'End') { e.preventDefault(); setActive(rowCount - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); rows[Math.min(active, rowCount - 1)]?.(); }
  }
  let rowIndex = -1;
  const swapped = effective && effective !== query && results.length > 0;
  const nothing = query.length >= 2 && !busy && results.length === 0 && gotos.length === 0 && actions.length === 0;

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="palette" role="dialog" aria-label="Search" onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-input">
          <Search size={18} />
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onInputKey}
            placeholder="Search records, pages and actions" aria-label="Search records, pages and actions" />
          <button className="palette-cancel" onClick={onClose}>Cancel</button>
        </div>
        {/* one chip per object that has matches (none for a single object: nothing to choose) */}
        {results.length > 1 && (
          <div className="palette-chips" role="tablist" aria-label="Search in">
            <button type="button" role="tab" aria-selected={!only} className={`palette-chip${!only ? ' on' : ''}`} onClick={() => setOnly(null)}>All</button>
            {results.map(({ object, result }) => (
              <button key={object} type="button" role="tab" aria-selected={only === object} className={`palette-chip${only === object ? ' on' : ''}`}
                onClick={() => setOnly(only === object ? null : object)}>
                {objectByName.get(object)?.label_plural ?? object} <span className="palette-chip-count">{result.total.toLocaleString()}</span>
              </button>
            ))}
          </div>
        )}
        <div className="palette-results" ref={listRef}>
          {query.length === 0 && recentEntries.length === 0 && <div className="muted pad">Type to search records, pages and actions.</div>}
          {query.length === 1 && <div className="muted pad">Type at least 2 characters.</div>}
          {nothing && <div className="muted pad">Nothing matches. Try fewer letters or another spelling.</div>}
          {!only && groups.map((g) => (
            <div key={g.title} className="palette-group">
              <div className="palette-group-head">{g.title === 'Recently viewed' && <Clock size={13} aria-hidden />} {g.title}</div>
              {g.entries.map((e) => {
                const i = ++rowIndex;
                return (
                  <button key={e.key} className={`palette-row${i === active ? ' palette-active' : ''}`} onMouseMove={() => setActive(i)} onClick={e.run}>
                    <ViewIcon icon={e.iconName} fallback={e.Icon} size={16} strokeWidth={1.75} />
                    <span className="palette-row-text">
                      <span className="palette-row-label">{e.label}</span>
                      {e.detail && <span className="palette-row-detail">{e.detail}</span>}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
          {swapped && <div className="muted pad palette-note">No records match “{query}”. Showing results for “{effective}”.</div>}
          {shown.map(({ object, schema, result }) => {
            const Icon = objectIcon(object);
            return (
              <div key={object} className="palette-group">
                <div className="palette-group-head">
                  {objectByName.get(object)?.label_plural} <span className="muted">{result.total.toLocaleString()}</span>
                </div>
                {result.results.map((r) => {
                  const i = ++rowIndex;
                  const detail = recordDetail(object, schema, r);
                  // its number, when the second line shows it
                  const phone = primaryValue(r.properties.phone);
                  return (
                    <div key={r.id} className="palette-record">
                    <button className={`palette-row${i === active ? ' palette-active' : ''}`} onMouseMove={() => setActive(i)} onClick={() => go(`/objects/${object}/${r.id}`)}>
                      <Icon size={16} strokeWidth={1.75} />
                      <span className="palette-row-text">
                        <span className="palette-row-label">{recordName(r)}</span>
                        {detail && <span className="palette-row-detail">{detail}</span>}
                      </span>
                    </button>
                    {phone && detail.includes(displayPhone(phone)) && <CallIcon value={phone} object={object} id={r.id} onCall={onClose} />}
                    </div>
                  );
                })}
                {result.total > result.results.length && (() => {
                  const i = ++rowIndex;
                  return (
                    <button className={`palette-more${i === active ? ' palette-active' : ''}`} onMouseMove={() => setActive(i)} onClick={() => go(`/objects/${object}?s=${encodeURIComponent(effective)}`)}>
                      See all {result.total.toLocaleString()}
                    </button>
                  );
                })()}
              </div>
            );
          })}
        </div>
        {/* the keys, for people who do not know them yet (no keyboard on phones: hidden there by CSS) */}
        <div className="palette-foot" aria-hidden>
          <span><kbd>↑</kbd><kbd>↓</kbd> to move</span>
          <span><kbd>Enter</kbd> to open</span>
          <span><kbd>Esc</kbd> to close</span>
        </div>
      </div>
    </div>
  );
}
