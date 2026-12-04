import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CalendarDays, CheckCircle2, ExternalLink, List, Map as MapIcon, MapPinned, Pencil, Plus, Trash2, Upload, UserRound } from 'lucide-react';
import { api, getSchema, type Property, type SearchResult } from '../lib/api';
import { useApp } from '../lib/app-context';
import { norm } from '../lib/use-dirty';
import { useUrlSearch } from '../lib/use-url-search';
import { CopyField, EditPanel, EmptyState, SettingRow, SettingsPage, SettingsSection, StatusPill, TableSkeleton } from '../components/settings';
import { Select } from '../components/Select';
import { ColorPicker } from '../components/ColorPicker';
import { Loading } from '../components/Loading';
import { confirmDialog } from '../components/confirm';
import { TerritoryMap, territoryColor } from './TerritoryMap';
import { pickRange } from '../lib/range-pick';
import '../settings-access.css';

// Settings -> Territories: maps that route records by where they are
// (api/src/territories/). A map is made of zips or of counties, never both
// (its unit, picked when it is created). Each zip or county belongs to one
// territory, and a territory says, per track (kinds of lead), who owns the
// record (a person or an owner rotation) and which booking page the lead is
// offered. "Everywhere else" (the fallback) takes the rest.
//
// Three tabs: Map (the territory list beside the map; the list is the legend
// and picks what a click on the map adds to), Activity (leads from places
// that are not on the map, and the log) and Settings.

interface Track { key: string; label: string }
interface RouteOut {
  track: string;
  user_id: string | null; user_name: string | null;
  rotation_id: number | null; rotation_name: string | null;
  booking_page_id: string | null; booking_page_name: string | null; booking_page_status: string | null;
  // a rotation: each member's own booking page
  member_pages?: { user_id: string; user_name: string | null; booking_page_id: string | null; booking_page_name: string | null }[];
}
interface Territory {
  id: number; name: string; stamps: Record<string, unknown>; color: string | null; position: number;
  zip_count: number;
  counties: { name: string; state: string }[];
  routes: RouteOut[];
}
type Reroute = 'never' | 'if_unowned' | 'always';
type Unit = 'zip' | 'county';
interface TMap {
  id: number; name: string; unit: Unit; object: string; object_label: string; key_property: string;
  tracks: Track[]; track_property: string | null; track_rules: { value: string; track: string }[];
  reroute: Reroute; fill_address: boolean;
  territories: Territory[]; fallback: RouteOut[];
  warnings: { territory_id: number | null; track: string; message: string }[];
  // written to records that go to Everywhere else
  fallback_stamps?: Record<string, unknown>;
  zip_count: number; county_count: number; records_last_30_days: number; unmatched_last_30_days: number; last_record_at: string | null;
}
interface MapRow { id: number; name: string }
interface Option { id: string; name: string }

type Tab = 'map' | 'activity' | 'settings';
const TABS: Tab[] = ['map', 'activity', 'settings'];
const TAB_LABEL: Record<Tab, string> = { map: 'Map', activity: 'Activity', settings: 'Settings' };
type Run = <T>(fn: () => Promise<T>, message?: string) => Promise<T | null>;

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const ownerOf = (r: RouteOut | undefined) => (r?.user_id ? r.user_name || `User ${r.user_id}` : r?.rotation_id != null ? `${r.rotation_name || 'A rotation'} (rotation)` : null);
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const areas = (m: TMap, t: Territory) => (m.unit === 'zip' ? count(t.zip_count, 'zip') : count(t.counties.length, 'county', 'counties'));

// One CSV line into cells: quoted cells may hold commas and doubled quotes.
function csvCells(line: string): string[] {
  const out: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',' || ch === '\t') { out.push(cell.trim()); cell = ''; } else cell += ch;
  }
  out.push(cell.trim());
  return out;
}

// Pasted or uploaded zips: one per line, or a table with a header row naming
// its columns (zip, territory, city, county, state, ...).
const COLUMNS: Record<string, string> = {
  zip: 'zip', zipcode: 'zip', zip_code: 'zip', postal_code: 'zip', postalcode: 'zip',
  territory: 'territory', region: 'territory', city: 'city', primary_city: 'city', county: 'county', primary_county: 'county', county_name: 'county',
  county_fips: 'county_fips', fips: 'county_fips', state: 'state', state_code: 'state', state_id: 'state', kind: 'kind', type: 'kind',
  lat: 'lat', latitude: 'lat', lng: 'lng', lon: 'lng', longitude: 'lng'
};
function parseZips(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return [];
  const head = csvCells(lines[0]).map((h) => COLUMNS[h.toLowerCase().replace(/[\s-]+/g, '_')] ?? '');
  if (!head.includes('zip')) return lines.flatMap((l) => l.split(/[,;\s]+/)).filter(Boolean).map((zip) => ({ zip }));
  return lines.slice(1).map((l) => {
    const cells = csvCells(l);
    const row: Record<string, string> = {};
    head.forEach((h, i) => { if (h && cells[i]) row[h] = cells[i]; });
    return row;
  }).filter((r) => r.zip);
}

export function TerritorySettings() {
  const { toast } = useApp();
  const [params, setParams] = useSearchParams();
  const [list, setList] = useState<MapRow[] | null>(null);
  const [current, setCurrent] = useState<TMap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState<{ name: string; unit: Unit } | null>(null);
  const [busy, setBusy] = useState(false);

  const selectedId = params.get('m');
  const tab = (TABS.includes(params.get('tab') as Tab) ? params.get('tab') : 'map') as Tab;
  const setParam = (key: string, value: string | null) => setParams((p) => {
    const next = new URLSearchParams(p);
    if (value) next.set(key, value); else next.delete(key);
    return next;
  }, { replace: true });

  const load = useCallback(() => {
    api<{ results: MapRow[] }>('GET', '/v1/territory-maps').then((r) => setList(r.results)).catch((e) => setError((e as Error).message));
  }, []);
  useEffect(load, [load]);
  const currentId = list?.find((m) => String(m.id) === selectedId)?.id ?? list?.[0]?.id ?? null;
  useEffect(() => {
    if (currentId === null) return setCurrent(null);
    api<TMap>('GET', `/v1/territory-maps/${currentId}`).then(setCurrent).catch((e) => setError((e as Error).message));
  }, [currentId]);
  const refresh = useCallback(() => {
    if (currentId !== null) api<TMap>('GET', `/v1/territory-maps/${currentId}`).then(setCurrent).catch(() => undefined);
  }, [currentId]);

  async function run<T>(fn: () => Promise<T>, message?: string): Promise<T | null> {
    setError(null);
    setBusy(true);
    try {
      const out = await fn();
      if (message) toast(message);
      return out;
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function create() {
    const name = creating?.name.trim();
    if (!creating || !name) return;
    const m = await run(() => api<TMap>('POST', '/v1/territory-maps', { name, unit: creating.unit }), 'Territory map created');
    if (m) {
      setCreating(null);
      setParams({ m: String(m.id) }, { replace: true });
      load();
    }
  }

  return (
    <SettingsPage
      title="Territories"
      description="A territory is an area and the person who gets its leads. When a lead comes in, where it is from picks the territory: the lead gets that owner, and can be offered that owner's booking page straight after a form."
      actions={creating === null && <button className="btn primary" onClick={() => setCreating({ name: '', unit: 'zip' })}><Plus size={14} /> Create map</button>}
    >
      {error && <div className="error">{error}</div>}

      {creating !== null && (
        <EditPanel
          title="New territory map"
          onSubmit={create}
          footer={<>
            <button className="btn" type="button" onClick={() => setCreating(null)}>Cancel</button>
            <button className="btn primary" type="submit" disabled={busy || !creating.name.trim()}>Create</button>
          </>}
        >
          <label>Name<input value={creating.name} autoFocus required maxLength={120} placeholder="Lead routing" onChange={(e) => setCreating({ ...creating, name: e.target.value })} /></label>
          <SettingRow label="Territories are made of"
            hint={creating.unit === 'zip'
              ? 'Each zip belongs to one territory. A lead is placed by the zip on it. This cannot be changed once the map has zips on it.'
              : 'Each county belongs to one territory. Google says which county a lead\'s address or zip is in, one lookup per lead, billed by Google. This cannot be changed once the map has counties on it.'}>
            <Select aria-label="Territories are made of" value={creating.unit} onChange={(v) => setCreating({ ...creating, unit: v as Unit })}
              options={[{ value: 'zip', label: 'Zip codes' }, { value: 'county', label: 'Counties' }]} />
          </SettingRow>
        </EditPanel>
      )}

      {!list && !error && <TableSkeleton rows={3} />}
      {list && list.length === 0 && creating === null && (
        <EmptyState icon={<MapPinned size={18} />} title="No territory maps yet" action={<button className="btn primary" onClick={() => setCreating({ name: '', unit: 'zip' })}>Create map</button>}>
          Make a map, add your territories, and say who gets the leads from each one.
        </EmptyState>
      )}

      {list && list.length > 0 && !current && !error && <Loading />}
      {list && current && (
        <>
          <div className="settings-toolbar terr-head">
            {list.length > 1
              ? <Select aria-label="Territory map" value={String(current.id)} onChange={(v) => setParams({ m: v }, { replace: true })}
                  options={list.map((m) => ({ value: String(m.id), label: m.name }))} />
              : <strong>{current.name}</strong>}
            <StatusPill tone={current.reroute === 'never' ? 'info' : 'on'}>
              {current.reroute === 'never' ? 'Routes leads from forms and the API' : current.reroute === 'always' ? 'Routes every record, and reroutes on a move' : 'Routes every record with no owner'}
            </StatusPill>
            <span className="muted small">
              Last 30 days: {count(current.records_last_30_days, 'lead')}
              {current.unmatched_last_30_days > 0 && <>, <Link to={`?m=${current.id}&tab=activity`}>{current.unmatched_last_30_days} from places not on the map</Link></>}
            </span>
          </div>
          <div className="segmented rot-tabs" role="group" aria-label="Section">
            {TABS.map((t) => (
              <button key={t} type="button" aria-pressed={tab === t} onClick={() => setParam('tab', t === 'map' ? null : t)}>{TAB_LABEL[t]}</button>
            ))}
          </div>
          {tab === 'map' && <MapTab key={current.id} m={current} busy={busy} run={run} onChange={setCurrent} refresh={refresh} />}
          {tab === 'activity' && (
            <>
              <Unmatched m={current} busy={busy} run={run} onChange={setCurrent} />
              <Log m={current} />
            </>
          )}
          {tab === 'settings' && <MapSettings m={current} busy={busy} run={run} onChange={(m) => { setCurrent(m); load(); }} onArchived={() => { setParams({}, { replace: true }); setCurrent(null); load(); }} />}
        </>
      )}
    </SettingsPage>
  );
}

// ---- Map ------------------------------------------------------------------------------

// choices: a dropdown property's active options, so a stamp is picked rather than typed
interface StampProperty { api_name: string; label: string; choices: { value: string; label: string }[] | null }
// a one-on-one booking page (the server lists no round robin or group page) and its one host
interface PageOption extends Option { host: string }
// members: each owner rotation's people, in order
interface Pickers { users: Option[]; rotations: Option[]; pages: PageOption[]; members: Record<string, string[]>; properties: StampProperty[] }

// The booking pages a person ("user:<id>", or "" for nobody) can offer: their
// own one-on-one pages. Nobody picked: every page. The page already saved always stays listed.
function pagesFor(pages: PageOption[], owner: string, saved: string): PageOption[] {
  const [kind, id] = owner.split(':');
  if (kind === 'rotation') return [];
  return pages.filter((p) => p.id === saved || !owner || p.host === id);
}

function usePickers(object: string): Pickers | null {
  const [p, setP] = useState<Pickers | null>(null);
  useEffect(() => {
    const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : '');
    // (an email property is a list of { value })
    const email = (v: unknown) => (Array.isArray(v) ? text((v[0] as { value?: unknown } | undefined)?.value) : text(v));
    const names = (res: SearchResult, fallback: string) => res.results.map((r) => ({
      id: r.id,
      name: text(r.properties.name) || [text(r.properties.first_name), text(r.properties.last_name)].filter(Boolean).join(' ') || email(r.properties.email) || `${fallback} ${r.id}`
    }));
    Promise.all([
      api<SearchResult>('QUERY', '/v1/objects/users/search', { limit: 200, properties: ['name', 'first_name', 'last_name', 'email'], sorts: [{ property: 'name', direction: 'asc' }] }),
      api<{ results: Option[] }>('GET', '/v1/owner-rotations/options'),
      api<{ results: { id: string; name: string | null; public_name: string | null; host: string }[]; rotations?: { id: string; users: string[] }[] }>('GET', '/v1/territory-maps/booking-pages'),
      getSchema(object)
    ]).then(([users, rotations, pages, schema]) => setP({
      users: names(users, 'User'), rotations: rotations.results,
      // the internal name, then the public name visitors see, since several pages can share one
      pages: pages.results.map((r) => {
        const name = r.name ?? '', shown = r.public_name ?? '';
        return { id: r.id, name: name && shown && name !== shown ? `${name} (${shown})` : name || shown || `Booking page ${r.id}`, host: r.host };
      }),
      members: Object.fromEntries((pages.rotations ?? []).map((r) => [r.id, r.users])),
      properties: (schema as unknown as { properties: Property[] }).properties.map((x) => ({
        api_name: x.api_name, label: x.label,
        choices: x.type === 'dropdown'
          ? (x.dropdown_options ?? []).filter((o) => o.record_status === 'active').sort((a, b) => a.display_order - b.display_order).map((o) => ({ value: o.api_value, label: o.label }))
          : null
      }))
    })).catch(() => setP({ users: [], rotations: [], pages: [], members: {}, properties: [] }));
  }, [object]);
  return p;
}

// a route's owner as one dropdown value: "user:<id>", "rotation:<id>" or ''
const ownerValue = (r: RouteOut | undefined) => (r?.user_id ? `user:${r.user_id}` : r?.rotation_id != null ? `rotation:${r.rotation_id}` : '');

// Who gets a territory's leads, one line per track that has someone.
function Owners({ m, routes }: { m: TMap; routes: RouteOut[] }) {
  const lines = m.tracks.map((tr) => ({ tr, r: routes.find((x) => x.track === tr.key) })).filter((x) => ownerOf(x.r) || x.r?.booking_page_id);
  if (!lines.length) return <span className="terr-row-line rot-warn"><UserRound size={12} aria-hidden /> Nobody gets these leads yet</span>;
  return (
    <>
      {lines.map(({ tr, r }) => (
        <span key={tr.key} className="terr-row-line">
          <UserRound size={12} aria-hidden /> {m.tracks.length > 1 && `${tr.label}: `}{ownerOf(r) ?? 'Nobody'}
          {r?.booking_page_id && <><CalendarDays size={12} aria-hidden className="terr-row-gap" /> {r.booking_page_name || 'Booking page'}</>}
          {r?.rotation_id != null && r.member_pages?.some((x) => x.booking_page_id) && <><CalendarDays size={12} aria-hidden className="terr-row-gap" /> Each member's own page</>}
        </span>
      ))}
    </>
  );
}

// The territory list beside the map. It is the map's legend, and the picked
// territory is what a click on the map adds to.
function MapTab({ m, busy, run, onChange, refresh }: { m: TMap; busy: boolean; run: Run; onChange: (m: TMap) => void; refresh: () => void }) {
  const [params, setParams] = useSearchParams();
  const pickers = usePickers(m.object);
  // 'new', a territory id, or 'fallback'
  const [editing, setEditing] = useState<number | 'new' | 'fallback' | null>(null);
  const [active, setActive] = useState(m.territories.length === 1 ? String(m.territories[0].id) : '');
  const [pin, setPin] = useState<{ lat: number; lng: number } | null>(null);
  const view = params.get('view') === 'list' ? 'list' : 'map';
  const setView = (v: 'map' | 'list') => setParams((p) => { const n = new URLSearchParams(p); if (v === 'list') n.set('view', 'list'); else n.delete('view'); n.delete('territory'); return n; }, { replace: true });
  useEffect(() => { if (active && !m.territories.some((t) => String(t.id) === active)) setActive(''); }, [m, active]);

  const warningsFor = (id: number | null) => m.warnings.filter((w) => w.territory_id === id);
  const what = m.unit === 'zip' ? 'zips' : 'counties';
  const forMap = useMemo(() => m.territories.map((t) => ({
    id: t.id, name: t.name, color: t.color, owner: ownerOf(t.routes.find((r) => r.track === m.tracks[0]?.key) ?? t.routes.find((r) => ownerOf(r)))
  })), [m]);

  return (
    <>
      {editing !== null && pickers && (
        <TerritoryEditor m={m} target={editing} pickers={pickers} busy={busy} run={run}
          onDone={(out, madeId) => { if (out) onChange(out); if (madeId) setActive(String(madeId)); setEditing(null); }} />
      )}
      {editing !== null && !pickers && <Loading />}
      <div className="terr-layout">
        <aside className="terr-rail" aria-label="Territories">
          {m.territories.length === 0 && (
            <p className="muted small terr-rail-empty">Add a territory, then click the {what} it covers on the map.</p>
          )}
          {m.territories.map((t, i) => (
            <div key={t.id} className={`terr-row${String(t.id) === active ? ' on' : ''}`}>
              <button type="button" className="terr-row-pick" aria-pressed={String(t.id) === active} onClick={() => setActive(String(t.id) === active ? '' : String(t.id))}
                title={String(t.id) === active ? 'Picked: clicks on the map add to this territory' : `Pick ${t.name} to add ${what} to it`}>
                <span className="terr-swatch" aria-hidden style={{ background: territoryColor(t, i) }} />
                <span className="terr-row-text">
                  <span className="terr-row-name">{t.name} <span className="muted">{areas(m, t)}</span></span>
                  <Owners m={m} routes={t.routes} />
                  {warningsFor(t.id).map((w, j) => <span key={j} className="terr-row-line rot-warn"><AlertTriangle size={12} aria-hidden /> {w.message}</span>)}
                </span>
              </button>
              <button className="btn small ghost" type="button" disabled={busy} aria-label={`Edit ${t.name}`} title="Edit" onClick={() => setEditing(t.id)}><Pencil size={14} /></button>
            </div>
          ))}
          <div className="terr-row rest">
            <div className="terr-row-pick">
              <span className="terr-swatch rest" aria-hidden />
              <span className="terr-row-text">
                <span className="terr-row-name">Everywhere else</span>
                <Owners m={m} routes={m.fallback} />
                {warningsFor(null).map((w, j) => <span key={j} className="terr-row-line rot-warn"><AlertTriangle size={12} aria-hidden /> {w.message}</span>)}
              </span>
            </div>
            <button className="btn small ghost" type="button" disabled={busy} aria-label="Edit Everywhere else" title="Edit" onClick={() => { setActive(''); setEditing('fallback'); }}><Pencil size={14} /></button>
          </div>
          {editing === null && <button className="btn terr-add" type="button" onClick={() => setEditing('new')}><Plus size={14} /> Add territory</button>}
        </aside>

        <div className="terr-stage">
          <div className="settings-toolbar">
            <TryBox m={m} onPin={setPin} />
            <div className="segmented" role="group" aria-label="Show as">
              <button type="button" aria-pressed={view === 'map'} onClick={() => setView('map')}><MapIcon size={14} /> Map</button>
              <button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')}><List size={14} /> List</button>
            </div>
          </div>
          {view === 'map' && <TerritoryMap key={m.id} mapId={m.id} unit={m.unit} territories={forMap} active={active} pin={pin} onChanged={refresh} />}
          {view === 'list' && m.unit === 'zip' && <Zips m={m} busy={busy} run={run} onChange={onChange} picked={active} />}
          {view === 'list' && m.unit === 'county' && <Counties m={m} busy={busy} run={run} refresh={refresh} picked={active} />}
        </div>
      </div>
    </>
  );
}

function TerritoryEditor({ m, target, pickers, busy, run, onDone }: {
  m: TMap; target: number | 'new' | 'fallback'; pickers: Pickers; busy: boolean; run: Run; onDone: (m: TMap | null, madeId?: number | null) => void;
}) {
  const t = typeof target === 'number' ? m.territories.find((x) => x.id === target) ?? null : null;
  const routes = target === 'fallback' ? m.fallback : t?.routes ?? [];
  const start = useMemo(() => ({
    name: t?.name ?? '',
    color: t?.color ?? '',
    stamps: Object.entries((target === 'fallback' ? m.fallback_stamps : t?.stamps) ?? {}).map(([k, v]) => ({ property: k, value: Array.isArray(v) ? v.join(';') : String(v) })),
    routes: Object.fromEntries(m.tracks.map((tr) => {
      const r = routes.find((x) => x.track === tr.key);
      const members = Object.fromEntries((r?.member_pages ?? []).filter((x) => x.booking_page_id).map((x) => [x.user_id, x.booking_page_id as string]));
      return [tr.key, { owner: ownerValue(r), page: r?.booking_page_id ?? '', members: members as Record<string, string> }];
    }))
  }), [m, t, target]); // eslint-disable-line react-hooks/exhaustive-deps
  const [v, setV] = useState(start);
  useEffect(() => setV(start), [start]);
  const dirty = norm(v) !== norm(start);
  const isFallback = target === 'fallback';
  const what = m.unit === 'zip' ? 'zips' : 'counties';

  async function save() {
    let made: number | null = null;
    const out = await run(async () => {
      let map = m;
      let tid: number | null = t?.id ?? null;
      const stamps = Object.fromEntries(v.stamps.filter((s) => s.property && s.value.trim()).map((s) => [s.property, s.value.trim()]));
      if (isFallback && norm(v.stamps) !== norm(start.stamps)) {
        map = await api<TMap>('PATCH', `/v1/territory-maps/${m.id}`, { fallback_stamps: stamps });
      }
      if (!isFallback) {
        const body = { name: v.name.trim(), color: v.color || null, stamps };
        if (tid === null) {
          map = await api<TMap>('POST', `/v1/territory-maps/${m.id}/territories`, body);
          tid = map.territories.find((x) => x.name.toLowerCase() === body.name.toLowerCase())?.id ?? null;
          made = tid;
        } else if (norm({ n: v.name, c: v.color, s: v.stamps }) !== norm({ n: start.name, c: start.color, s: start.stamps })) {
          map = await api<TMap>('PATCH', `/v1/territory-maps/${m.id}/territories/${tid}`, body);
        }
      }
      for (const tr of m.tracks) {
        const now = v.routes[tr.key];
        if (norm(now) === norm(start.routes[tr.key])) continue;
        const [kind, id] = now.owner.split(':');
        map = await api<TMap>('PUT', `/v1/territory-maps/${m.id}/routes`, {
          territory_id: isFallback ? null : tid, track: tr.key,
          user_id: kind === 'user' ? id : null, rotation_id: kind === 'rotation' ? id : null,
          booking_page_id: kind === 'rotation' ? null : now.page || null,
          ...(kind === 'rotation' ? { member_pages: membersOf(id).reduce<Record<string, string>>((o, u) => (now.members[u] ? { ...o, [u]: now.members[u] } : o), {}) } : {})
        });
      }
      return map;
    }, 'Saved');
    if (out) onDone(out, made);
  }

  async function remove() {
    if (!t) return;
    const ok = await confirmDialog(
      `"${t.name}" goes with its ${areas(m, t)}. Leads from there then go to Everywhere else. Records already routed keep their owner.`,
      { title: 'Remove this territory?', confirmLabel: 'Remove', danger: true });
    if (!ok) return;
    const out = await run(() => api<TMap>('DELETE', `/v1/territory-maps/${m.id}/territories/${t.id}`), 'Territory removed');
    if (out) onDone(out);
  }

  // owner rotations first, so they are not lost below a long list of people
  const ownerOptions = [
    { value: '', label: 'Nobody' },
    ...pickers.rotations.map((r) => ({ value: `rotation:${r.id}`, label: `${r.name} (rotation)` })),
    ...pickers.users.map((u) => ({ value: `user:${u.id}`, label: u.name }))
  ];
  const membersOf = (rotationId: string) => pickers.members[rotationId] ?? [];
  const userName = (id: string) => pickers.users.find((u) => u.id === id)?.name ?? `User ${id}`;
  // a rotation takes a page for every member, or none
  const partial = m.tracks.some((tr) => {
    const [kind, id] = v.routes[tr.key].owner.split(':');
    if (kind !== 'rotation') return false;
    const n = membersOf(id).filter((u) => v.routes[tr.key].members[u]).length;
    return n > 0 && n < membersOf(id).length;
  });
  const pageOptions = (owner: string, saved: string) => {
    const fit = pagesFor(pickers.pages, owner, saved);
    return [{ value: '', label: fit.length || !owner ? 'No booking page' : 'No booking page (this owner has none)' }, ...fit.map((p) => ({ value: p.id, label: p.name }))];
  };
  // a new owner keeps the booking page only if that owner is on it
  const setOwner = (track: string, owner: string) => setV((now) => {
    const page = now.routes[track].page;
    const keep = !page || !owner || pagesFor(pickers.pages, owner, '').some((p) => p.id === page);
    return { ...now, routes: { ...now.routes, [track]: { ...now.routes[track], owner, page: keep ? page : '' } } };
  });
  const setMember = (track: string, user: string, page: string) => setV((now) => ({
    ...now, routes: { ...now.routes, [track]: { ...now.routes[track], members: { ...now.routes[track].members, [user]: page } } }
  }));
  const openLink = (page: string) => (
    <a className="small" href={`/objects/booking_pages/${page}`} target="_blank" rel="noreferrer">
      Open booking page <ExternalLink size={12} aria-hidden />
    </a>
  );
  const used = new Set(v.stamps.map((s) => s.property));
  const choicesOf = (apiName: string) => pickers.properties.find((p) => p.api_name === apiName)?.choices ?? null;
  const stampable = pickers.properties.filter((p) => p.api_name !== 'owner' && p.api_name !== m.key_property);
  const one = m.object_label.toLowerCase().replace(/s$/, '');

  return (
    <EditPanel
      title={isFallback ? 'Everywhere else' : t ? `Edit ${t.name}` : 'New territory'}
      onSubmit={save}
      footer={<>
        {t && <button className="btn ghost danger-text terr-remove" type="button" disabled={busy} onClick={remove}><Trash2 size={14} /> Remove territory</button>}
        <button className="btn" type="button" onClick={() => onDone(null)}>Cancel</button>
        <button className="btn primary" type="submit" disabled={busy || !dirty || partial || (!isFallback && !v.name.trim())}>Save</button>
      </>}
    >
      {isFallback && <p className="muted">Leads from {what} that are not in any territory, and leads a territory has nobody for.</p>}
      {!isFallback && (
        <>
          <label>Name<input value={v.name} autoFocus required maxLength={120} placeholder="East Bay" onChange={(e) => setV({ ...v, name: e.target.value })} /></label>
          <SettingRow label="Color on the map" hint="No color gives the territory one of the map's own colors.">
            <ColorPicker label="Color on the map" value={v.color || null} onChange={(c) => setV({ ...v, color: c ?? '' })} />
          </SettingRow>
        </>
      )}
      {m.tracks.map((tr) => (
        <SettingRow key={tr.key} label={m.tracks.length > 1 ? `${tr.label} leads go to` : 'Leads go to'}
          hint="The person or owner rotation who becomes the owner, and the booking page the lead is offered after a form. Only one-on-one pages are listed: a person's own pages, and for a rotation one page for each member.">
          <Select aria-label={`${tr.label} owner`} value={v.routes[tr.key].owner} search options={ownerOptions}
            onChange={(x) => setOwner(tr.key, x)} />
          {v.routes[tr.key].owner.startsWith('rotation:') ? (() => {
            const rid = v.routes[tr.key].owner.split(':')[1];
            const people = membersOf(rid);
            if (!people.length) return <p className="muted small">This rotation has nobody in it yet.</p>;
            const n = people.filter((u) => v.routes[tr.key].members[u]).length;
            return (
              <div className="terr-member-pages">
                {people.map((u) => {
                  const mine = v.routes[tr.key].members[u] ?? '';
                  const fit = pickers.pages.filter((p) => p.host === u || p.id === mine);
                  return (
                    <div key={u} className="terr-member-page">
                      <span className="terr-member-name">{userName(u)}</span>
                      <Select aria-label={`${userName(u)} booking page`} value={mine} search
                        options={[{ value: '', label: fit.length ? 'No booking page' : 'No booking page (has no one-on-one page)' }, ...fit.map((p) => ({ value: p.id, label: p.name }))]}
                        onChange={(x) => setMember(tr.key, u, x)} />
                      {mine && openLink(mine)}
                    </div>
                  );
                })}
                {n > 0 && n < people.length && <p className="rot-warn small">Pick a booking page for every member, or none.</p>}
              </div>
            );
          })() : (
            <>
              <Select aria-label={`${tr.label} booking page`} value={v.routes[tr.key].page} search options={pageOptions(v.routes[tr.key].owner, v.routes[tr.key].page)}
                onChange={(x) => setV({ ...v, routes: { ...v.routes, [tr.key]: { ...v.routes[tr.key], page: x } } })} />
              {v.routes[tr.key].page && openLink(v.routes[tr.key].page)}
            </>
          )}
        </SettingRow>
      ))}
      <SettingRow label="Also set" hint={isFallback
          ? `Values written to every ${one} that goes to Everywhere else. A territory's own values win where both set the same property.`
          : `Values written to every ${one} routed here, such as a region.`}>
          {v.stamps.map((s, i) => (
            <div key={i} className="field-row">
              <Select aria-label="Property" value={s.property} search placeholder="Property"
                options={stampable.filter((p) => p.api_name === s.property || !used.has(p.api_name)).map((p) => ({ value: p.api_name, label: p.label }))}
                onChange={(x) => setV({ ...v, stamps: v.stamps.map((y, j) => (j === i ? { property: x, value: '' } : y)) })} />
              {choicesOf(s.property)
                ? <Select aria-label="Value" value={s.value} search placeholder="Value"
                    options={[...choicesOf(s.property)!, ...(s.value && !choicesOf(s.property)!.some((o) => o.value === s.value) ? [{ value: s.value, label: s.value }] : [])]}
                    onChange={(x) => setV({ ...v, stamps: v.stamps.map((y, j) => (j === i ? { ...y, value: x } : y)) })} />
                : <input aria-label="Value" value={s.value} maxLength={500} placeholder="Value" onChange={(e) => setV({ ...v, stamps: v.stamps.map((y, j) => (j === i ? { ...y, value: e.target.value } : y)) })} />}
              <button className="btn small ghost danger-text" type="button" aria-label="Remove value" title="Remove" onClick={() => setV({ ...v, stamps: v.stamps.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
            </div>
          ))}
          <button className="btn small" type="button" onClick={() => setV({ ...v, stamps: [...v.stamps, { property: '', value: '' }] })}><Plus size={13} /> Add a value</button>
        </SettingRow>
    </EditPanel>
  );
}

// ---- Try a zip or address -------------------------------------------------------------

interface LookupOut {
  unit: Unit; zip: string | null; county: { name: string; state: string } | null; point: { lat: number; lng: number } | null; note: string | null; formatted: string | null;
  place: { city: string | null; county: string | null; state: string | null } | null;
  tracks: { track: string; track_label: string; matched: boolean; territory: string | null; fallback: boolean; user_name: string | null; rotation_name: string | null; booking_page_id: string | null; booking_page_name: string | null; booking_open: boolean }[];
}

// What a lead from a zip or an address would get. Nothing is changed and
// nothing is logged. A found place is marked on the map.
function TryBox({ m, onPin }: { m: TMap; onPin: (p: { lat: number; lng: number } | null) => void }) {
  const [text, setText, settled] = useUrlSearch('try', 600);
  const [out, setOut] = useState<LookupOut | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setError(null);
    if (!settled) { setOut(null); onPin(null); return; }
    // a postal code is a word or two with a digit in it; anything longer is an address
    const isZip = !settled.includes(',') && settled.split(/\s+/).length <= 2 && /\d/.test(settled) && settled.length <= 12;
    const q = new URLSearchParams(isZip ? { zip: settled } : { address: settled });
    let stale = false;
    api<LookupOut>('GET', `/v1/territory-maps/${m.id}/lookup?${q}`).then((x) => { if (!stale) { setOut(x); onPin(x.point); } }).catch((e) => { if (!stale) setError((e as Error).message); });
    return () => { stale = true; };
    // (asked again when the map's zips, counties or owners change, so the answer is never stale)
  }, [m, settled]); // eslint-disable-line react-hooks/exhaustive-deps

  const first = out?.tracks[0];
  const place = out ? (m.unit === 'county'
    ? (out.county ? `${out.county.name}, ${out.county.state}` : null)
    : (out.zip ? [out.zip, [out.place?.city, out.place?.state].filter(Boolean).join(', ')].filter(Boolean).join(' ') : null)) : null;
  const owner = (t: LookupOut['tracks'][number]) => t.user_name ?? (t.rotation_name ? `${t.rotation_name} (rotation)` : null);
  return (
    <div className="terr-try grow">
      <input type="search" aria-label="Try a zip or address" placeholder={m.unit === 'zip' ? 'Try a zip or address: who gets the lead?' : 'Try an address or zip: who gets the lead?'}
        value={text} onChange={(e) => setText(e.target.value)} />
      {settled && (
        <div className="terr-try-out" aria-live="polite">
          {error && <span className="rot-warn">{error}</span>}
          {!out && !error && <Loading />}
          {out && first && (
            <>
              <p>
                {place ? <strong>{place}</strong> : <span className="rot-warn">{out.note ?? (m.unit === 'zip' ? 'That is not a zip code.' : 'No county found.')}</span>}
                {place && (first.matched ? <> is in <strong>{first.territory}</strong>.</> : <> is not in a territory, so it goes to Everywhere else.</>)}
              </p>
              {out.tracks.map((t) => (
                <p key={t.track} className="terr-try-line">
                  <UserRound size={13} aria-hidden /> {out.tracks.length > 1 && `${t.track_label}: `}
                  {owner(t) ? <>The lead goes to <strong>{owner(t)}</strong></> : <span className="rot-warn">Nobody gets the lead</span>}
                  {t.matched && t.fallback && <span className="muted"> (from Everywhere else: the territory has nobody{out.tracks.length > 1 ? ' on this track' : ''})</span>}
                  {t.booking_page_id && (
                    <>, and is offered <Link to={`/objects/booking_pages/${t.booking_page_id}`} target="_blank" rel="noreferrer">{t.booking_page_name || 'a booking page'}</Link>
                      {!t.booking_open && <span className="rot-warn"> (not published, so it is not shown)</span>}</>
                  )}
                  .
                </p>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ---- List view: zips ------------------------------------------------------------------

interface ZipRow { zip: string; territory_id: number; territory: string; city: string | null; county: string | null; state: string | null; kind: string | null }
interface ImportResult { rows: number; added: number; moved: number; unchanged: number; not_zips: string[]; new_territories: string[]; applied: boolean }
const PAGE = 200;

function Zips({ m, busy, run, onChange, picked: pickedTerritory }: { m: TMap; busy: boolean; run: Run; onChange: (m: TMap) => void; picked: string }) {
  const [params, setParams] = useSearchParams();
  const [search, setSearch, settled] = useUrlSearch();
  const territory = params.get('territory') ?? '';
  const [rows, setRows] = useState<ZipRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [importing, setImporting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const lastPicked = useRef<number | null>(null);
  const [version, setVersion] = useState(0);

  const fetchPage = useCallback((offset: number) => {
    const q = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
    if (settled) q.set('q', settled);
    if (territory) q.set('territory', territory);
    return api<{ total: number; results: ZipRow[] }>('GET', `/v1/territory-maps/${m.id}/zips?${q}`);
  }, [m.id, settled, territory]);
  useEffect(() => {
    setRows(null);
    setPicked(new Set());
    lastPicked.current = null;
    fetchPage(0).then((r) => { setRows(r.results); setTotal(r.total); }).catch(() => setRows([]));
  }, [fetchPage, version]);

  async function refresh() {
    setVersion((x) => x + 1);
    const fresh = await api<TMap>('GET', `/v1/territory-maps/${m.id}`).catch(() => null);
    if (fresh) onChange(fresh);
  }

  async function remove() {
    const zips = [...picked];
    const ok = await confirmDialog(`${zips.length === 1 ? `Zip ${zips[0]} comes` : `${zips.length} zip codes come`} off the map. Leads from ${zips.length === 1 ? 'it' : 'them'} then go to Everywhere else.`,
      { title: 'Remove from the map?', confirmLabel: 'Remove', danger: true });
    if (!ok) return;
    if (await run(() => api('POST', `/v1/territory-maps/${m.id}/zips/remove`, { zips }), 'Removed')) await refresh();
  }

  return (
    <SettingsSection
      title="Zip codes"
      description="Every zip on the map and the territory it belongs to. Paste or upload a list to add many at once."
      actions={!importing && <button className="btn primary" onClick={() => setImporting(true)}><Upload size={14} /> Add or import</button>}
    >
      {importing && <ImportPanel m={m} busy={busy} run={run} first={pickedTerritory} onDone={async (changed) => { setImporting(false); if (changed) await refresh(); }} />}
      <div className="settings-toolbar">
        <input type="search" aria-label="Search zip codes" placeholder="Search zip, city or county" value={search} onChange={(e) => setSearch(e.target.value)} />
        <Select aria-label="Territory" value={territory} options={[{ value: '', label: 'All territories' }, ...m.territories.map((t) => ({ value: String(t.id), label: t.name }))]}
          onChange={(v) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set('territory', v); else n.delete('territory'); return n; }, { replace: true })} />
        {picked.size > 0 && <button className="btn" disabled={busy} onClick={remove}><Trash2 size={14} /> Remove {picked.size}</button>}
      </div>
      {!rows && <Loading />}
      {rows && rows.length === 0 && <EmptyState compact title={settled || territory ? 'No zip codes match' : 'No zip codes yet'}>{settled || territory ? 'Try another search.' : 'Add or import the zips each territory covers.'}</EmptyState>}
      {rows && rows.length > 0 && (
        <>
          <div className="rot-table">
            <table className="grid">
              <thead><tr><th /><th>Zip</th><th>Territory</th><th>City</th><th>County</th><th>State</th></tr></thead>
              <tbody>
                {rows.map((z, i) => (
                  <tr key={z.zip}>
                    <td className="pick-cell"><input type="checkbox" aria-label={`Select ${z.zip}`} checked={picked.has(z.zip)} onChange={() => undefined}
                      onClick={(e) => {
                        const on = e.currentTarget.checked, shift = e.shiftKey, last = lastPicked.current;
                        setPicked((s) => pickRange(s, rows.map((r) => r.zip), i, last, shift, on));
                        lastPicked.current = i;
                      }} /></td>
                    <td>{z.zip}</td><td>{z.territory}</td><td>{z.city}</td><td>{z.county}</td><td>{z.state}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="actions">
            <span className="muted">Showing {rows.length.toLocaleString()} of {total.toLocaleString()}</span>
            {rows.length < total && (
              <button className="btn" onClick={() => fetchPage(rows.length).then((r) => setRows((have) => [...(have ?? []), ...r.results]))}>Show more</button>
            )}
          </div>
        </>
      )}
    </SettingsSection>
  );
}

function ImportPanel({ m, busy, run, first, onDone }: { m: TMap; busy: boolean; run: Run; first: string; onDone: (changed: boolean) => void }) {
  const [text, setText] = useState('');
  const [file, setFile] = useState('');
  const [territory, setTerritory] = useState(first);
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const rows = useMemo(() => parseZips(text), [text]);
  const named = rows.some((r) => r.territory);
  useEffect(() => setPreview(null), [text, territory]);
  const body = (dry: boolean) => ({ rows, dry_run: dry, create_territories: true, ...(territory ? { territory_id: Number(territory) } : {}) });

  async function check() {
    const out = await run(() => api<ImportResult>('POST', `/v1/territory-maps/${m.id}/zips`, body(true)));
    if (out) setPreview(out);
  }
  async function apply() {
    const out = await run(() => api<ImportResult>('POST', `/v1/territory-maps/${m.id}/zips`, body(false)), 'Zip codes saved');
    if (out) onDone(true);
  }

  return (
    <EditPanel
      title="Add or import zip codes"
      onSubmit={preview ? apply : check}
      footer={<>
        <button className="btn" type="button" onClick={() => onDone(false)}>Cancel</button>
        <button className="btn primary" type="submit" disabled={busy || rows.length === 0 || (!territory && !named)}>{preview ? `Save ${preview.added + preview.moved} zip codes` : 'Check'}</button>
      </>}
    >
      <SettingRow label="Zip codes" hint="Paste zips (one per line or separated by commas), or a table with a header row: zip, territory, and optionally city, county, state. A territory column sends each zip to the territory it names, and creates the ones the map lacks.">
        <textarea rows={8} value={text} autoFocus placeholder={'94110\n94112\n94114'} onChange={(e) => setText(e.target.value)} />
        <div className="terr-upload-line">
          <CsvButton label="Upload a CSV" onText={(file, t) => { setText(t); setFile(file); }} />
          {file && <span className="muted small">{file}, {count(rows.length, 'zip')} read. Nothing is saved until you press Check, then Save.</span>}
        </div>
      </SettingRow>
      <SettingRow label="Territory" hint={named ? 'Leave empty to use the territory column.' : 'Every zip above goes to this territory.'}>
        <Select aria-label="Territory" value={territory} onChange={setTerritory}
          options={[{ value: '', label: named ? 'Use the territory column' : 'Choose a territory' }, ...m.territories.map((t) => ({ value: String(t.id), label: t.name }))]} />
      </SettingRow>
      {rows.length > 0 && !preview && <p className="muted">{rows.length.toLocaleString()} rows read. Check shows what would change before anything is saved.</p>}
      {preview && (
        <div className="thing-sub plain">
          {preview.added.toLocaleString()} new, {preview.moved.toLocaleString()} moved from another territory, {preview.unchanged.toLocaleString()} already there.
          {preview.new_territories.length > 0 && <div>New territories: {preview.new_territories.join(', ')}</div>}
          {preview.not_zips.length > 0 && <div className="rot-warn">Not zip codes, skipped: {preview.not_zips.join(', ')}</div>}
        </div>
      )}
    </EditPanel>
  );
}

// ---- List view: counties --------------------------------------------------------------

interface CountyRow { name: string; state: string; territory_id: number; territory: string }

function Counties({ m, busy, run, refresh, picked }: { m: TMap; busy: boolean; run: Run; refresh: () => void; picked: string }) {
  const [rows, setRows] = useState<CountyRow[] | null>(null);
  const [adding, setAdding] = useState<{ name: string; state: string; territory: string } | null>(null);
  const [search, setSearch, settled] = useUrlSearch();
  // rows picked for removal, by "state|name"
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const lastChosen = useRef<number | null>(null);
  const keyOf = (c: CountyRow) => `${c.state}|${c.name}`;
  const load = useCallback(() => {
    setChosen(new Set());
    lastChosen.current = null;
    api<{ results: CountyRow[] }>('GET', `/v1/territory-maps/${m.id}/counties`).then((r) => setRows(r.results)).catch(() => setRows([]));
  }, [m.id]);
  useEffect(load, [load, m]);

  async function add() {
    if (!adding) return;
    const body = { counties: [{ name: adding.name.trim(), state: adding.state.trim().toUpperCase() }], territory_id: Number(adding.territory) };
    if (await run(() => api('POST', `/v1/territory-maps/${m.id}/counties`, body), 'County added')) { setAdding(null); load(); refresh(); }
  }
  async function remove(c: CountyRow) {
    const ok = await confirmDialog(`${c.name}, ${c.state} comes off the map. Leads from it then go to Everywhere else.`, { title: 'Remove from the map?', confirmLabel: 'Remove', danger: true });
    if (!ok) return;
    if (await run(() => api('POST', `/v1/territory-maps/${m.id}/counties/remove`, { counties: [{ name: c.name, state: c.state }] }), 'Removed')) { load(); refresh(); }
  }
  const q = settled.toLowerCase();
  // a new search changes the rows in view, so a shift-click starts over
  useEffect(() => { lastChosen.current = null; }, [q]);
  const shown = (rows ?? []).filter((c) => !q || `${c.name} ${c.state} ${c.territory}`.toLowerCase().includes(q));
  // only rows in view can be picked or removed
  const picks = shown.filter((c) => chosen.has(keyOf(c)));
  const all = shown.length > 0 && picks.length === shown.length;
  async function removePicked() {
    const n = picks.length;
    const ok = await confirmDialog(`${n === 1 ? `${picks[0].name}, ${picks[0].state} comes` : `${n.toLocaleString()} counties come`} off the map. Leads from ${n === 1 ? 'it' : 'them'} then go to Everywhere else.`,
      { title: 'Remove from the map?', confirmLabel: `Remove ${n.toLocaleString()}`, danger: true });
    if (!ok) return;
    if (await run(() => api('POST', `/v1/territory-maps/${m.id}/counties/remove`, { counties: picks.map((c) => ({ name: c.name, state: c.state })) }), `${n.toLocaleString()} removed`)) { load(); refresh(); }
  }

  return (
    <SettingsSection
      title="Counties"
      description="Every county on the map and the territory it belongs to."
      actions={!adding && m.territories.length > 0 && <button className="btn primary" onClick={() => setAdding({ name: '', state: '', territory: picked || String(m.territories[0].id) })}><Plus size={14} /> Add county</button>}
    >
      {adding && (
        <EditPanel title="Add a county" onSubmit={add} footer={<>
          <button className="btn" type="button" onClick={() => setAdding(null)}>Cancel</button>
          <button className="btn primary" type="submit" disabled={busy || !adding.name.trim() || !/^[A-Za-z]{2}$/.test(adding.state.trim()) || !adding.territory}>Add</button>
        </>}>
          <SettingRow label="County" hint="Its name as Google shows it, and its two letter state. A county another territory holds moves here.">
            <div className="field-row">
              <input aria-label="County name" value={adding.name} autoFocus maxLength={120} placeholder="Alameda County" onChange={(e) => setAdding({ ...adding, name: e.target.value })} />
              <input aria-label="State" value={adding.state} maxLength={2} placeholder="CA" style={{ width: 70 }} onChange={(e) => setAdding({ ...adding, state: e.target.value })} />
            </div>
          </SettingRow>
          <SettingRow label="Territory">
            <Select aria-label="Territory" value={adding.territory} onChange={(v) => setAdding({ ...adding, territory: v })}
              options={m.territories.map((t) => ({ value: String(t.id), label: t.name }))} />
          </SettingRow>
        </EditPanel>
      )}
      <div className="settings-toolbar">
        <input type="search" aria-label="Search counties" placeholder="Search county, state or territory" value={search} onChange={(e) => setSearch(e.target.value)} />
        {picks.length > 0 && <button className="btn" disabled={busy} onClick={removePicked}><Trash2 size={14} /> Remove {picks.length.toLocaleString()}</button>}
      </div>
      {!rows && <Loading />}
      {rows && shown.length === 0 && <EmptyState compact title={q ? 'No counties match' : 'No counties yet'}>{q ? 'Try another search.' : 'Pick a territory and click its counties on the map, or add one here.'}</EmptyState>}
      {rows && shown.length > 0 && (
        <div className="rot-table">
          <table className="grid">
            <thead><tr>
              <th className="pick-cell"><input type="checkbox" aria-label="Select every county shown" checked={all}
                onChange={(e) => { setChosen(e.target.checked ? new Set(shown.map(keyOf)) : new Set()); lastChosen.current = null; }} /></th>
              <th>County</th><th>State</th><th>Territory</th><th />
            </tr></thead>
            <tbody>
              {shown.map((c, i) => (
                <tr key={keyOf(c)}>
                  <td className="pick-cell"><input type="checkbox" aria-label={`Select ${c.name}, ${c.state}`} checked={chosen.has(keyOf(c))} onChange={() => undefined}
                    onClick={(e) => {
                      const on = e.currentTarget.checked, shift = e.shiftKey, last = lastChosen.current;
                      setChosen((s) => pickRange(s, shown.map(keyOf), i, last, shift, on));
                      lastChosen.current = i;
                    }} /></td>
                  <td>{c.name}</td><td>{c.state}</td><td>{c.territory}</td>
                  <td className="rot-actions"><button className="btn small ghost danger-text" disabled={busy} aria-label={`Remove ${c.name}`} title="Remove" onClick={() => remove(c)}><Trash2 size={14} /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </SettingsSection>
  );
}

// ---- Activity: leads from places that are not on the map -----------------------------

interface UnmatchedRow { zip: string | null; county?: string; records: number; last_at: string; city: string | null; state: string | null }

function Unmatched({ m, busy, run, onChange }: { m: TMap; busy: boolean; run: Run; onChange: (m: TMap) => void }) {
  const [rows, setRows] = useState<UnmatchedRow[] | null>(null);
  const [to, setTo] = useState<Record<string, string>>({});
  const load = useCallback(() => {
    api<{ results: UnmatchedRow[] }>('GET', `/v1/territory-maps/${m.id}/unmatched`).then((r) => setRows(r.results)).catch(() => setRows([]));
  }, [m.id]);
  useEffect(load, [load]);
  const byCounty = m.unit === 'county';
  const keyOf = (r: UnmatchedRow) => (byCounty ? `${r.state}|${r.county}` : r.zip ?? '');
  const nameOf = (r: UnmatchedRow) => (byCounty ? `${r.county}, ${r.state}` : r.zip ?? '');

  async function add(r: UnmatchedRow) {
    const territory_id = Number(to[keyOf(r)]);
    const out = await run(() => (byCounty
      ? api('POST', `/v1/territory-maps/${m.id}/counties`, { counties: [{ name: r.county, state: r.state }], territory_id })
      : api('POST', `/v1/territory-maps/${m.id}/zips`, { rows: [{ zip: r.zip }], territory_id })), `${nameOf(r)} added`);
    if (!out) return;
    load();
    const fresh = await api<TMap>('GET', `/v1/territory-maps/${m.id}`).catch(() => null);
    if (fresh) onChange(fresh);
  }

  return (
    <SettingsSection title="Not on the map"
      description={`${byCounty ? 'Counties' : 'Zips'} leads came from over the last 90 days that are not in any territory. Those leads went to Everywhere else. Add one to a territory and the next lead from it goes there.`}>
      {!rows && <Loading />}
      {rows && rows.length === 0 && <EmptyState compact title="Nothing missed">Every lead came from a {byCounty ? 'county' : 'zip'} that is on the map.</EmptyState>}
      {rows && rows.length > 0 && (
        <div className="rot-table">
          <table className="grid">
            <thead><tr><th>{byCounty ? 'County' : 'Zip'}</th>{!byCounty && <th>Place</th>}<th>Leads</th><th>Last</th><th>Add to</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={keyOf(r)}>
                  <td>{nameOf(r)}</td>
                  {!byCounty && <td>{[r.city, r.state].filter(Boolean).join(', ')}</td>}
                  <td>{r.records}</td>
                  <td>{when(r.last_at)}</td>
                  <td className="rot-actions">
                    <Select aria-label={`Territory for ${nameOf(r)}`} value={to[keyOf(r)] ?? ''} search placeholder="Territory" onChange={(v) => setTo({ ...to, [keyOf(r)]: v })}
                      options={m.territories.map((t) => ({ value: String(t.id), label: t.name }))} />
                    <button className="btn small" disabled={busy || !to[keyOf(r)]} onClick={() => add(r)}>Add</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </SettingsSection>
  );
}

// ---- Log ------------------------------------------------------------------------------

type Status = 'assigned' | 'kept_existing' | 'no_route' | 'error';
interface LogRow {
  id: number; created_at: string; source: 'form' | 'record' | 'api' | 'mcp' | 'ui' | 'backfill'; source_id: string | null; form_name: string | null;
  object: string; record_id: string | null; record_name: string | null; zip_raw: string | null; zip: string | null; matched: boolean;
  territory: string | null; track: string | null; fallback: boolean; status: Status; owner_name: string | null; owner: string | null;
  booking_page_id: string | null; booking_page_name: string | null; reason: string | null;
  owner_changed: { at: string; to_name: string | null } | null;
  county: string | null; county_state: string | null;
}
const STATUS_LABEL: Record<Status, string> = { assigned: 'Assigned', kept_existing: 'Kept owner', no_route: 'Nobody', error: 'Error' };
const STATUS_TONE: Record<Status, 'on' | 'off' | 'pending' | 'failed'> = { assigned: 'on', kept_existing: 'off', no_route: 'pending', error: 'failed' };
const LOG_SOURCE: Record<LogRow['source'], string> = { form: 'Form', record: 'Record saved', api: 'API / n8n', mcp: 'AI (MCP)', ui: 'CRM', backfill: 'Backfill' };

function Log({ m }: { m: TMap }) {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const [rows, setRows] = useState<LogRow[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const fetchPage = useCallback((before?: number) => {
    const q = new URLSearchParams();
    if (status === 'unmatched') q.set('unmatched', 'true'); else if (status) q.set('status', status);
    if (before) q.set('before', String(before));
    return api<{ results: LogRow[]; next_before: number | null }>('GET', `/v1/territory-maps/${m.id}/assignments?${q}`);
  }, [m.id, status]);
  useEffect(() => {
    setRows(null);
    fetchPage().then((r) => { setRows(r.results); setNext(r.next_before); }).catch(() => setRows([]));
  }, [fetchPage]);
  const trackLabel = (k: string | null) => m.tracks.find((t) => t.key === k)?.label ?? k ?? '';

  return (
    <SettingsSection title="Log" description="Every lead that reached this map, and what happened to it.">
      <div className="settings-toolbar">
        <Select aria-label="Result" value={status}
          onChange={(v) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set('status', v); else n.delete('status'); return n; }, { replace: true })}
          options={[{ value: '', label: 'All results' }, ...(Object.keys(STATUS_LABEL) as Status[]).map((s) => ({ value: s, label: STATUS_LABEL[s] })), { value: 'unmatched', label: 'Not on the map' }]} />
      </div>
      {!rows && <Loading />}
      {rows && rows.length === 0 && <EmptyState compact title="Nothing logged yet">Leads show up here as forms, imports and the API send them through the map.</EmptyState>}
      {rows && rows.length > 0 && (
        <>
          <div className="rot-table">
            <table className="grid">
              <thead><tr><th>When</th><th>Record</th><th>{m.unit === 'county' ? 'County' : 'Zip'}</th><th>Territory</th>{m.tracks.length > 1 && <th>Track</th>}<th>Result</th><th>Owner</th><th>From</th></tr></thead>
              <tbody>
                {rows.map((x) => (
                  <tr key={x.id}>
                    <td>{when(x.created_at)}</td>
                    <td>{x.record_id ? <Link to={`/objects/${x.object}/${x.record_id}`}>{x.record_name || x.record_id}</Link> : x.record_name}</td>
                    <td>{(m.unit === 'county' ? (x.county ? `${x.county}, ${x.county_state}` : null) : null) ?? x.zip ?? x.zip_raw ?? <span className="muted">None</span>}</td>
                    <td>{x.territory ?? <span className="rot-warn">Not on the map</span>}{x.fallback && <span className="muted"> (Everywhere else)</span>}</td>
                    {m.tracks.length > 1 && <td>{trackLabel(x.track)}</td>}
                    <td><StatusPill tone={STATUS_TONE[x.status]}>{STATUS_LABEL[x.status]}</StatusPill>{x.reason && <div className="muted">{x.reason}</div>}</td>
                    <td>
                      {x.owner_name ?? (x.owner ? `User ${x.owner}` : '')}
                      {x.owner_changed && <div className="rot-warn">Changed to {x.owner_changed.to_name ?? 'nobody'} {when(x.owner_changed.at)}</div>}
                      {x.booking_page_id && <div className="muted">Offered <Link to={`/objects/booking_pages/${x.booking_page_id}`} target="_blank" rel="noreferrer">{x.booking_page_name || 'booking page'}</Link></div>}
                    </td>
                    <td>{x.source === 'form' && x.source_id ? <Link to={`/objects/forms/${x.source_id}`}>{x.form_name || 'Form'}</Link> : LOG_SOURCE[x.source]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {next && <div className="actions"><button className="btn" onClick={() => fetchPage(next).then((r) => { setRows((have) => [...(have ?? []), ...r.results]); setNext(r.next_before); })}>Show more</button></div>}
        </>
      )}
    </SettingsSection>
  );
}

// ---- Settings -------------------------------------------------------------------------

function MapSettings({ m, busy, run, onChange, onArchived }: { m: TMap; busy: boolean; run: Run; onChange: (m: TMap) => void; onArchived: () => void }) {
  const [properties, setProperties] = useState<{ api_name: string; label: string; type: string }[]>([]);
  useEffect(() => {
    getSchema(m.object).then((s) => setProperties((s as unknown as { properties: { api_name: string; label: string; type: string }[] }).properties)).catch(() => setProperties([]));
  }, [m.object]);
  const start = useMemo(() => ({
    name: m.name, key: m.key_property, reroute: m.reroute, fill: m.fill_address,
    tracks: m.tracks.map((t) => ({ ...t })), trackProperty: m.track_property ?? '', rules: m.track_rules.map((r) => ({ ...r }))
  }), [m]);
  const [v, setV] = useState(start);
  useEffect(() => setV(start), [start]);
  const dirty = norm(v) !== norm(start);
  const tracksOk = v.tracks.length > 0 && v.tracks.every((t) => t.label.trim());
  const keyFor = (label: string, taken: string[]) => {
    const base = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '').slice(0, 40) || 'track';
    let key = base;
    for (let i = 2; taken.includes(key); i++) key = `${base}_${i}`;
    return key;
  };

  async function save() {
    const removed = start.tracks.filter((t) => !v.tracks.some((x) => x.key === t.key));
    if (removed.length) {
      const ok = await confirmDialog(`Removing ${removed.map((t) => `"${t.label}"`).join(' and ')} also removes who gets ${removed.length === 1 ? 'that kind of lead' : 'those kinds of lead'} in every territory.`,
        { title: 'Remove this lead type?', confirmLabel: 'Remove and save', danger: true });
      if (!ok) return;
    }
    const out = await run(() => api<TMap>('PATCH', `/v1/territory-maps/${m.id}`, {
      name: v.name.trim(), key_property: v.key, reroute: v.reroute, fill_address: v.fill,
      tracks: v.tracks.map((t) => ({ key: t.key, label: t.label.trim() })), track_property: v.trackProperty || null,
      track_rules: v.rules.filter((r) => r.value.trim() && v.tracks.some((t) => t.key === r.track)).map((r) => ({ value: r.value.trim(), track: r.track }))
    }), 'Saved');
    if (out) onChange(out);
  }

  async function archive() {
    const ok = await confirmDialog(`"${m.name}" stops routing. Forms that use it show only their thank-you message, and records keep the owners they have. Its log is kept.`,
      { title: 'Archive this map?', confirmLabel: 'Archive', danger: true });
    if (!ok) return;
    if (await run(() => api('DELETE', `/v1/territory-maps/${m.id}`), 'Archived')) onArchived();
  }

  const endpoint = `${window.location.origin}/v1/territory-maps/${m.id}/route`;
  const curl = `curl -X POST ${endpoint} -H "Authorization: Bearer <API key>" -H "Content-Type: application/json" -d '{"record_id": "<record id>"}'`;

  return (
    <>
      <SettingsSection title="Map">
        <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <SettingRow label="Name" htmlFor="terr-name">
            <input id="terr-name" value={v.name} maxLength={120} required onChange={(e) => setV({ ...v, name: e.target.value })} />
          </SettingRow>
          <SettingRow label="Territories are made of" hint={m.unit === 'zip'
            ? 'Each zip belongs to one territory, and a lead is placed by the zip on it. To use counties instead, make a new map.'
            : 'Each county belongs to one territory. Google says which county a lead\'s address is in, or its zip when it has no street address: one lookup per lead, billed by Google, and it needs Geocoding API on the server key (Settings > Google Maps). To use zips instead, make a new map.'}>
            <span>{m.unit === 'zip' ? 'Zip codes' : 'Counties'}</span>
          </SettingRow>
          <SettingRow label="Zip property" hint={`The ${m.object_label.toLowerCase()} property the zip is read from. A form that routes with this map must ask for it${m.unit === 'county' ? ', or for a street address' : ''}.`}>
            <Select aria-label="Zip property" value={v.key} search onChange={(x) => setV({ ...v, key: x })}
              options={properties.filter((p) => p.type === 'text').map((p) => ({ value: p.api_name, label: p.label }))} />
          </SettingRow>
          <SettingRow label={`Route ${m.object_label.toLowerCase()} saved outside a form`} hint={`Imports, the API, AI and edits by hand, whenever the ${m.unit === 'county' ? 'address or zip' : 'zip'} is set or changes. A form with this map always routes its own lead. Only one map can do this.`}>
            <Select aria-label="Reroute" value={v.reroute} onChange={(x) => setV({ ...v, reroute: x as Reroute })} options={[
              { value: 'never', label: 'No: forms and the API only' },
              { value: 'if_unowned', label: 'Yes, when the record has no owner' },
              { value: 'always', label: 'Yes, and replace the owner each time' }
            ]} />
          </SettingRow>
          <SettingRow label="Fill city and state from the zip" hint="Only where they are empty, and only for zips the CRM knows the place of (from imports with city and state columns).">
            <label><input type="checkbox" role="switch" checked={v.fill} onChange={(e) => setV({ ...v, fill: e.target.checked })} /> {v.fill ? 'On' : 'Off'}</label>
          </SettingRow>
          <SettingRow label="Lead types" hint="Kinds of lead that go to different people in the same territory, such as Inquirer and Referrer. Most maps need only one. The first is the default.">
            {v.tracks.map((t, i) => (
              <div key={t.key} className="field-row">
                <input aria-label="Lead type name" value={t.label} maxLength={60} required onChange={(e) => setV({ ...v, tracks: v.tracks.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
                {v.tracks.length > 1 && <button className="btn small ghost danger-text" type="button" aria-label={`Remove ${t.label}`} title="Remove" onClick={() => setV({ ...v, tracks: v.tracks.filter((_, j) => j !== i), rules: v.rules.filter((r) => r.track !== t.key) })}><Trash2 size={14} /></button>}
              </div>
            ))}
            {v.tracks.length < 10 && <button className="btn small" type="button" onClick={() => setV({ ...v, tracks: [...v.tracks, { key: keyFor(`track ${v.tracks.length + 1}`, v.tracks.map((t) => t.key)), label: '' }] })}><Plus size={13} /> Add lead type</button>}
          </SettingRow>
          {v.tracks.length > 1 && (
            <>
              <SettingRow label="Lead type comes from" hint="A property whose value picks the lead type. Anything not listed below gets the first one. A form can also fix the lead type itself.">
                <Select aria-label="Track property" value={v.trackProperty} search onChange={(x) => setV({ ...v, trackProperty: x })}
                  options={[{ value: '', label: 'Nothing: always the first lead type' }, ...properties.filter((p) => p.api_name !== 'owner').map((p) => ({ value: p.api_name, label: p.label }))]} />
              </SettingRow>
              {v.trackProperty && (
                <SettingRow label="Values" hint="When the property is this value, the lead is this type.">
                  {v.rules.map((r, i) => (
                    <div key={i} className="field-row">
                      <input aria-label="Value" value={r.value} maxLength={200} placeholder="Professional" onChange={(e) => setV({ ...v, rules: v.rules.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />
                      <Select aria-label="Lead type" value={r.track} onChange={(x) => setV({ ...v, rules: v.rules.map((y, j) => (j === i ? { ...y, track: x } : y)) })}
                        options={v.tracks.map((t) => ({ value: t.key, label: t.label || 'New lead type' }))} />
                      <button className="btn small ghost danger-text" type="button" aria-label="Remove value" title="Remove" onClick={() => setV({ ...v, rules: v.rules.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
                    </div>
                  ))}
                  <button className="btn small" type="button" onClick={() => setV({ ...v, rules: [...v.rules, { value: '', track: v.tracks[v.tracks.length - 1].key }] })}><Plus size={13} /> Add value</button>
                </SettingRow>
              )}
            </>
          )}
          <div className="actions"><button className="btn primary" type="submit" disabled={busy || !dirty || !v.name.trim() || !tracksOk}>Save</button></div>
        </form>
      </SettingsSection>

      <SettingsSection title="Route from n8n or the API" description="Routes one record by where it is. A record that already has an owner keeps it unless the map replaces owners; add &quot;force&quot;: true to replace it anyway, or &quot;track&quot; (a lead type's key) to fix the lead type.">
        <CopyField label="Endpoint" value={endpoint} />
        <CopyField label="Example" value={curl} />
      </SettingsSection>

      {m.unit === 'zip' && <ZipReference busy={busy} run={run} />}

      <SettingsSection title="Archive" description="An archived map routes nothing. Its log is kept.">
        <div className="actions"><button className="btn danger" disabled={busy} onClick={archive}>Archive map</button></div>
      </SettingsSection>
    </>
  );
}

// What the CRM knows about zips in general: where each one is. The lasso on
// the map can only pick zips listed here.
function ZipReference({ busy, run }: { busy: boolean; run: Run }) {
  // what the last upload did, shown under the button until the next one
  const [result, setResult] = useState<{ ok: true; file: string; rows: number; known: number } | { ok: false; text: string } | null>(null);
  const [saving, setSaving] = useState<number | null>(null);
  // a chosen file is saved straight away: the upload only ever adds to what is known
  async function upload(file: string, text: string) {
    const rows = parseZips(text);
    if (rows.length === 0) {
      setResult({ ok: false, text: `No zips were found in ${file}. It needs a header row with the columns zip, lat and lng.` });
      return;
    }
    setResult(null);
    setSaving(rows.length);
    const out = await run(() => api<{ rows: number; reference: { zips: number; with_county: number } }>('POST', '/v1/zip-reference', { rows }), `${count(rows.length, 'zip')} saved`);
    setSaving(null);
    setResult(out ? { ok: true, file, rows: out.rows, known: out.reference.zips } : { ok: false, text: `${file} was not saved. The reason is at the top of the page.` });
  }
  return (
    <SettingsSection
      title="Zip data"
      description="The lasso on the map picks zips by where they are, so the CRM keeps a table of zips with the point at the centre of each. Once a Google Maps server key is saved, the CRM looks up every US zip with Google by itself, in the background. You can also upload a table, for example for zips outside the US. It is shared by every territory map."
    >
      <SettingRow label="Every US zip" hint="Looked up once with this CRM's own Google key (Settings > Google Maps), about ten zips a second. What Google answers is kept in this CRM only.">
        <ZipLookupLine />
      </SettingRow>
      <SettingRow label="Upload a table" hint="A CSV with a header row. It is saved as soon as you choose it. Nothing is put on a map, and what is already known about a zip is kept where the table says nothing.">
        <CsvButton label={saving !== null ? `Saving ${count(saving, 'zip')}…` : 'Upload a CSV'} disabled={busy || saving !== null} primary onText={upload} />
        {result?.ok && (
          <p className="terr-upload-done" role="status">
            <CheckCircle2 size={16} aria-hidden />
            <span><strong>{count(result.rows, 'zip')} saved</strong> from {result.file}. The CRM now knows {count(result.known, 'zip')}, and the lasso can pick from all of them.</span>
          </p>
        )}
        {result && !result.ok && <p className="rot-warn small" role="alert">{result.text}</p>}
      </SettingRow>
    </SettingsSection>
  );
}

interface LookupStatus {
  state: 'no_key' | 'waiting' | 'running' | 'done';
  total: number; done: number; found: number; not_found: number; skipped: number;
  last_error: string | null; finished_at: string | null;
}

// Where the background lookup of every US zip is; asked again every 15 s while it runs
function ZipLookupLine() {
  const [s, setS] = useState<LookupStatus | null>(null);
  useEffect(() => {
    let gone = false;
    let timer: number | undefined;
    const load = () => api<LookupStatus>('GET', '/v1/zip-reference/lookup')
      .then((r) => { if (gone) return; setS(r); if (r.state === 'running' || r.state === 'waiting') timer = window.setTimeout(load, 15_000); })
      .catch(() => undefined);
    void load();
    return () => { gone = true; window.clearTimeout(timer); };
  }, []);
  if (!s) return <Loading />;
  if (s.state === 'no_key') return <p className="muted">Starts once a Google Maps server key is saved in <Link to="/settings/address-autocomplete">Settings &gt; Google Maps</Link>.</p>;
  if (s.state === 'waiting') return <p className="muted">Starting in a moment.</p>;
  const known = s.found + s.skipped;
  if (s.state === 'done') {
    return (
      <p className="terr-upload-done" role="status">
        <CheckCircle2 size={16} aria-hidden />
        <span><strong>Done.</strong> {count(known, 'zip')} known{s.not_found ? `, ${count(s.not_found, 'zip')} Google does not know` : ''}.</span>
      </p>
    );
  }
  const pct = s.total ? Math.floor((s.done / s.total) * 100) : 0;
  return (
    <>
      <p className="muted" role="status">Looking up zips with Google: {s.done.toLocaleString()} of {s.total.toLocaleString()} ({pct}%).</p>
      {s.last_error && <p className="rot-warn small" role="alert">Paused: {s.last_error} It tries again in ten minutes, or as soon as a key is saved.</p>}
    </>
  );
}

// A file picker drawn as one of the app's buttons (the browser's own "Choose
// File" control is hidden). Answers the file's name and its text.
function CsvButton({ label, disabled, primary, onText }: { label: string; disabled?: boolean; primary?: boolean; onText: (file: string, text: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={input} type="file" hidden accept=".csv,.tsv,.txt,text/csv,text/plain"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void f.text().then((t) => onText(f.name, t)); }} />
      <button className={`btn${primary ? ' primary' : ''}`} type="button" disabled={disabled} onClick={() => input.current?.click()}><Upload size={14} /> {label}</button>
    </>
  );
}
