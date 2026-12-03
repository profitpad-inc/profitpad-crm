import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, MapPinned, Pencil, Plus, RefreshCw, Trash2, Upload } from 'lucide-react';
import { api, getSchema, type Property, type SearchResult } from '../lib/api';
import { useApp } from '../lib/app-context';
import { norm } from '../lib/use-dirty';
import { useUrlSearch } from '../lib/use-url-search';
import { CopyField, EditPanel, EmptyState, SettingRow, SettingsPage, SettingsSection, StatusPill, TableSkeleton } from '../components/settings';
import { Select } from '../components/Select';
import { ColorPicker } from '../components/ColorPicker';
import { Loading } from '../components/Loading';
import { alertDialog, confirmDialog } from '../components/confirm';
import { TerritoryMap } from './TerritoryMap';
import '../settings-access.css';

// Settings -> Territories: maps that route records by postal code
// (api/src/territories/). A map has territories; each zip belongs to one. A
// territory says, per track (kinds of lead), who owns the record (a person or
// an owner rotation) and which booking page the lead is offered. Forms pick a
// map in their builder (Routing); records written elsewhere are routed when
// their zip is set, if the map reroutes. The Unmatched and Log tabs track
// every record.

interface Track { key: string; label: string }
interface RouteOut {
  track: string;
  user_id: string | null; user_name: string | null;
  rotation_id: number | null; rotation_name: string | null;
  booking_page_id: string | null; booking_page_name: string | null; booking_page_status: string | null;
}
interface Territory {
  id: number; name: string; stamps: Record<string, unknown>; color: string | null; position: number;
  zip_count: number; manual_zip_count: number;
  counties: { county_fips: string; name: string | null; state: string | null }[];
  shapes: { id: number; name: string | null }[];
  routes: RouteOut[];
}
type Reroute = 'never' | 'if_unowned' | 'always';
interface TMap {
  id: number; name: string; object: string; object_label: string; key_property: string;
  tracks: Track[]; track_property: string | null; track_rules: { value: string; track: string }[];
  reroute: Reroute; fill_address: boolean; use_address: boolean;
  territories: Territory[]; fallback: RouteOut[];
  warnings: { territory_id: number | null; track: string; message: string }[];
  zip_count: number; records_last_30_days: number; unmatched_last_30_days: number; last_record_at: string | null;
}
interface MapRow { id: number; name: string }
interface Option { id: string; name: string }

type Tab = 'territories' | 'map' | 'zips' | 'test' | 'unmatched' | 'log' | 'settings';
const TABS: Tab[] = ['territories', 'map', 'zips', 'test', 'unmatched', 'log', 'settings'];
const TAB_LABEL: Record<Tab, string> = { territories: 'Territories', map: 'Map', zips: 'Zip codes', test: 'Test a zip', unmatched: 'Unmatched', log: 'Log', settings: 'Settings' };
type Run = <T>(fn: () => Promise<T>, message?: string) => Promise<T | null>;

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const ownerOf = (r: RouteOut | undefined) => (r?.user_id ? r.user_name || `User ${r.user_id}` : r?.rotation_id != null ? `${r.rotation_name || 'A rotation'} (rotation)` : null);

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
  const [creating, setCreating] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const selectedId = params.get('m');
  const tab = (TABS.includes(params.get('tab') as Tab) ? params.get('tab') : 'territories') as Tab;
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
    const name = creating?.trim();
    if (!name) return;
    const m = await run(() => api<TMap>('POST', '/v1/territory-maps', { name }), 'Territory map created');
    if (m) {
      setCreating(null);
      setParams({ m: String(m.id) }, { replace: true });
      load();
    }
  }

  return (
    <SettingsPage
      title="Territories"
      description="Maps that route leads by zip code: each zip belongs to a territory, and each territory says who owns the record and which booking page the lead is offered. Forms use a map to assign the contact and show the right calendar straight after the submit."
      actions={creating === null && <button className="btn primary" onClick={() => setCreating('')}><Plus size={14} /> Create map</button>}
    >
      {error && <div className="error">{error}</div>}

      {creating !== null && (
        <EditPanel
          title="New territory map"
          onSubmit={create}
          footer={<>
            <button className="btn" type="button" onClick={() => setCreating(null)}>Cancel</button>
            <button className="btn primary" type="submit" disabled={busy || !creating.trim()}>Create</button>
          </>}
        >
          <label>Name<input value={creating} autoFocus required maxLength={120} placeholder="Lead routing" onChange={(e) => setCreating(e.target.value)} /></label>
        </EditPanel>
      )}

      {!list && !error && <TableSkeleton rows={3} />}
      {list && list.length === 0 && creating === null && (
        <EmptyState icon={<MapPinned size={18} />} title="No territory maps yet" action={<button className="btn primary" onClick={() => setCreating('')}>Create map</button>}>
          Add territories, give each its zip codes, and say who gets the leads from each one.
        </EmptyState>
      )}

      {list && list.length > 0 && !current && !error && <Loading />}
      {list && current && (
        <>
          {list.length > 1 && (
            <div className="settings-toolbar">
              <Select aria-label="Territory map" value={String(current.id)} onChange={(v) => setParams({ m: v, tab }, { replace: true })}
                options={list.map((m) => ({ value: String(m.id), label: m.name }))} />
            </div>
          )}
          <div className="thing">
            <div className="thing-head">
              <div className="thing-main">
                <div className="thing-title">
                  {current.name}
                  <StatusPill tone={current.reroute === 'never' ? 'pending' : 'on'}>
                    {current.reroute === 'never' ? 'Forms and API only' : current.reroute === 'always' ? 'Reroutes every zip change' : 'Routes records with no owner'}
                  </StatusPill>
                </div>
                <div className="thing-meta">
                  <span>{current.territories.length} territories</span>
                  <span>{current.zip_count.toLocaleString()} zip codes</span>
                  <span>Last 30 days: {current.records_last_30_days} records{current.unmatched_last_30_days ? `, ${current.unmatched_last_30_days} from unknown zips` : ''}</span>
                  {current.last_record_at && <span>Last record {when(current.last_record_at)}</span>}
                </div>
              </div>
            </div>
          </div>
          <div className="segmented rot-tabs" role="group" aria-label="Section">
            {TABS.map((t) => (
              <button key={t} type="button" aria-pressed={tab === t} onClick={() => setParam('tab', t === 'territories' ? null : t)}>{TAB_LABEL[t]}</button>
            ))}
          </div>
          {tab === 'territories' && <Territories m={current} busy={busy} run={run} onChange={setCurrent} />}
          {tab === 'map' && <TerritoryMap key={current.id} mapId={current.id} territories={current.territories} onChanged={() => { api<TMap>('GET', `/v1/territory-maps/${current.id}`).then(setCurrent).catch(() => undefined); }} />}
          {tab === 'zips' && <Zips m={current} busy={busy} run={run} onChange={setCurrent} />}
          {tab === 'test' && <TestZip m={current} />}
          {tab === 'unmatched' && <Unmatched m={current} busy={busy} run={run} onChange={setCurrent} />}
          {tab === 'log' && <Log m={current} />}
          {tab === 'settings' && <MapSettings m={current} busy={busy} run={run} onChange={(m) => { setCurrent(m); load(); }} onArchived={() => { setParams({}, { replace: true }); setCurrent(null); load(); }} />}
        </>
      )}
    </SettingsPage>
  );
}

// ---- Territories ----------------------------------------------------------------------

// choices: a dropdown property's active options, so a stamp is picked rather than typed
interface StampProperty { api_name: string; label: string; choices: { value: string; label: string }[] | null }
interface Pickers { users: Option[]; rotations: Option[]; pages: Option[]; properties: StampProperty[] }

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
      api<SearchResult>('QUERY', '/v1/objects/booking_pages/search', { limit: 200, properties: ['name', 'public_name'], sorts: [{ property: 'name', direction: 'asc' }] }),
      getSchema(object)
    ]).then(([users, rotations, pages, schema]) => setP({
      users: names(users, 'User'), rotations: rotations.results,
      // the internal name, then the public name visitors see, since several pages can share one
      pages: pages.results.map((r) => {
        const name = text(r.properties.name), shown = text(r.properties.public_name);
        return { id: r.id, name: name && shown && name !== shown ? `${name} (${shown})` : name || shown || `Booking page ${r.id}` };
      }),
      properties: (schema as unknown as { properties: Property[] }).properties.map((x) => ({
        api_name: x.api_name, label: x.label,
        choices: x.type === 'dropdown'
          ? (x.dropdown_options ?? []).filter((o) => o.record_status === 'active').sort((a, b) => a.display_order - b.display_order).map((o) => ({ value: o.api_value, label: o.label }))
          : null
      }))
    })).catch(() => setP({ users: [], rotations: [], pages: [], properties: [] }));
  }, [object]);
  return p;
}

// a route's owner as one dropdown value: "user:<id>", "rotation:<id>" or ''
const ownerValue = (r: RouteOut | undefined) => (r?.user_id ? `user:${r.user_id}` : r?.rotation_id != null ? `rotation:${r.rotation_id}` : '');

function Territories({ m, busy, run, onChange }: { m: TMap; busy: boolean; run: Run; onChange: (m: TMap) => void }) {
  const pickers = usePickers(m.object);
  // 'new', a territory id, or 'fallback'
  const [editing, setEditing] = useState<number | 'new' | 'fallback' | null>(null);

  async function remove(t: Territory) {
    const ok = await confirmDialog(
      `"${t.name}" goes with its ${t.zip_count.toLocaleString()} zip codes and its routes. Leads from those zips then get the fallback. Records already routed keep their owner.`,
      { title: 'Remove this territory?', confirmLabel: 'Remove', danger: true });
    if (!ok) return;
    const out = await run(() => api<TMap>('DELETE', `/v1/territory-maps/${m.id}/territories/${t.id}`), 'Territory removed');
    if (out) onChange(out);
  }

  async function compile() {
    const out = await run(() => api<{ applied: boolean; compiled: number; conflict_count: number; zips_known: number; conflicts: { zip: string }[] }>('POST', `/v1/territory-maps/${m.id}/compile`, {}));
    if (!out) return;
    if (!out.applied) {
      await alertDialog(`${out.conflict_count} zip codes are claimed by more than one territory (${out.conflicts.slice(0, 8).map((c) => c.zip).join(', ')}${out.conflict_count > 8 ? ', ...' : ''}). Nothing was changed. Take the overlap out of one territory, then compile again.`,
        { title: 'Territories overlap', confirmLabel: 'OK' });
      return;
    }
    const fresh = await run(() => api<TMap>('GET', `/v1/territory-maps/${m.id}`), `${out.compiled.toLocaleString()} zip codes from counties and shapes`);
    if (fresh) onChange(fresh);
  }

  const hasParts = m.territories.some((t) => t.counties.length || t.shapes.length);
  const warningsFor = (id: number | null) => m.warnings.filter((w) => w.territory_id === id);
  const cell = (r: RouteOut | undefined) => (
    <td>
      {ownerOf(r) ?? <span className="muted">Nobody</span>}
      {r?.booking_page_id && <div className="muted"><Link to={`/objects/booking_pages/${r.booking_page_id}`}>{r.booking_page_name || 'Booking page'}</Link></div>}
    </td>
  );

  return (
    <SettingsSection
      title="Territories"
      description="Who gets the leads from each territory, per track, and the booking page they are offered. The fallback takes leads from zips the map does not know, and from territories with nobody on that track."
      actions={<>
        {hasParts && <button className="btn" disabled={busy} onClick={compile} title="Turn counties and shapes into zip codes"><RefreshCw size={14} /> Compile counties and shapes</button>}
        {editing === null && <button className="btn primary" onClick={() => setEditing('new')}><Plus size={14} /> Add territory</button>}
      </>}
    >
      {editing !== null && pickers && (
        <TerritoryEditor m={m} target={editing} pickers={pickers} busy={busy} run={run} onDone={(out) => { if (out) onChange(out); setEditing(null); }} />
      )}
      {editing !== null && !pickers && <Loading />}
      <div className="rot-table">
        <table className="grid">
          <thead><tr><th>Territory</th><th>Zip codes</th>{m.tracks.map((t) => <th key={t.key}>{t.label}</th>)}<th /></tr></thead>
          <tbody>
            {m.territories.map((t) => (
              <tr key={t.id}>
                <td>
                  {t.color && <span aria-hidden style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: t.color, marginRight: 6 }} />}
                  {t.name}
                  {(t.counties.length > 0 || t.shapes.length > 0) && (
                    <div className="muted">{[t.counties.length ? `${t.counties.length} counties` : '', t.shapes.length ? `${t.shapes.length} shapes` : ''].filter(Boolean).join(', ')}</div>
                  )}
                  {warningsFor(t.id).map((w, i) => <div key={i} className="rot-warn"><AlertTriangle size={12} /> {w.message}</div>)}
                </td>
                <td><Link to={`?m=${m.id}&tab=zips&territory=${t.id}`}>{t.zip_count.toLocaleString()}</Link></td>
                {m.tracks.map((tr) => <FragmentCell key={tr.key}>{cell(t.routes.find((r) => r.track === tr.key))}</FragmentCell>)}
                <td className="rot-actions">
                  <button className="btn small" disabled={busy} onClick={() => setEditing(t.id)}><Pencil size={13} /> Edit</button>
                  <button className="btn small ghost danger-text" disabled={busy} aria-label={`Remove ${t.name}`} title="Remove" onClick={() => remove(t)}><Trash2 size={14} /></button>
                </td>
              </tr>
            ))}
            <tr>
              <td>
                <strong>Fallback</strong>
                <div className="muted">Unknown zips, and tracks a territory leaves empty</div>
                {warningsFor(null).map((w, i) => <div key={i} className="rot-warn"><AlertTriangle size={12} /> {w.message}</div>)}
              </td>
              <td />
              {m.tracks.map((tr) => <FragmentCell key={tr.key}>{cell(m.fallback.find((r) => r.track === tr.key))}</FragmentCell>)}
              <td className="rot-actions"><button className="btn small" disabled={busy} onClick={() => setEditing('fallback')}><Pencil size={13} /> Edit</button></td>
            </tr>
          </tbody>
        </table>
      </div>
    </SettingsSection>
  );
}

const FragmentCell = ({ children }: { children: React.ReactNode }) => <>{children}</>;

function TerritoryEditor({ m, target, pickers, busy, run, onDone }: {
  m: TMap; target: number | 'new' | 'fallback'; pickers: Pickers; busy: boolean; run: Run; onDone: (m: TMap | null) => void;
}) {
  const t = typeof target === 'number' ? m.territories.find((x) => x.id === target) ?? null : null;
  const routes = target === 'fallback' ? m.fallback : t?.routes ?? [];
  const start = useMemo(() => ({
    name: t?.name ?? '',
    color: t?.color ?? '',
    stamps: Object.entries(t?.stamps ?? {}).map(([k, v]) => ({ property: k, value: Array.isArray(v) ? v.join(';') : String(v) })),
    counties: (t?.counties ?? []).map((c) => [c.county_fips, c.name, c.state].filter(Boolean).join(' ')).join('\n'),
    routes: Object.fromEntries(m.tracks.map((tr) => {
      const r = routes.find((x) => x.track === tr.key);
      return [tr.key, { owner: ownerValue(r), page: r?.booking_page_id ?? '' }];
    }))
  }), [m, t, target]); // eslint-disable-line react-hooks/exhaustive-deps
  const [v, setV] = useState(start);
  useEffect(() => setV(start), [start]);
  const dirty = norm(v) !== norm(start);
  const isFallback = target === 'fallback';

  async function save() {
    const out = await run(async () => {
      let map = m;
      let tid: number | null = t?.id ?? null;
      if (!isFallback) {
        const stamps = Object.fromEntries(v.stamps.filter((s) => s.property && s.value.trim()).map((s) => [s.property, s.value.trim()]));
        const body = { name: v.name.trim(), color: v.color || null, stamps };
        if (tid === null) {
          map = await api<TMap>('POST', `/v1/territory-maps/${m.id}/territories`, body);
          tid = map.territories.find((x) => x.name.toLowerCase() === body.name.toLowerCase())?.id ?? null;
        } else if (norm({ n: v.name, c: v.color, s: v.stamps }) !== norm({ n: start.name, c: start.color, s: start.stamps })) {
          map = await api<TMap>('PATCH', `/v1/territory-maps/${m.id}/territories/${tid}`, body);
        }
        if (tid !== null && v.counties !== start.counties) {
          const counties = v.counties.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
            const [fips, ...rest] = l.split(/\s+/);
            const state = rest.length > 1 && /^[A-Za-z]{2}$/.test(rest[rest.length - 1]) ? rest.pop()! : undefined;
            return { county_fips: fips, name: rest.join(' ') || undefined, state };
          });
          map = await api<TMap>('PUT', `/v1/territory-maps/${m.id}/territories/${tid}/counties`, { counties });
        }
      }
      for (const tr of m.tracks) {
        const now = v.routes[tr.key];
        if (norm(now) === norm(start.routes[tr.key])) continue;
        const [kind, id] = now.owner.split(':');
        map = await api<TMap>('PUT', `/v1/territory-maps/${m.id}/routes`, {
          territory_id: isFallback ? null : tid, track: tr.key,
          user_id: kind === 'user' ? id : null, rotation_id: kind === 'rotation' ? id : null, booking_page_id: now.page || null
        });
      }
      return map;
    }, 'Saved');
    if (out) onDone(out);
  }

  const ownerOptions = [
    { value: '', label: 'Nobody' },
    ...pickers.users.map((u) => ({ value: `user:${u.id}`, label: u.name })),
    ...pickers.rotations.map((r) => ({ value: `rotation:${r.id}`, label: `${r.name} (rotation)` }))
  ];
  const pageOptions = [{ value: '', label: 'No booking page' }, ...pickers.pages.map((p) => ({ value: p.id, label: p.name }))];
  const used = new Set(v.stamps.map((s) => s.property));
  const choicesOf = (apiName: string) => pickers.properties.find((p) => p.api_name === apiName)?.choices ?? null;
  const stampable = pickers.properties.filter((p) => p.api_name !== 'owner' && p.api_name !== m.key_property);

  return (
    <EditPanel
      title={isFallback ? 'Fallback' : t ? `Edit ${t.name}` : 'New territory'}
      onSubmit={save}
      footer={<>
        <button className="btn" type="button" onClick={() => onDone(null)}>Cancel</button>
        <button className="btn primary" type="submit" disabled={busy || !dirty || (!isFallback && !v.name.trim())}>Save</button>
      </>}
    >
      {!isFallback && (
        <>
          <label>Name<input value={v.name} autoFocus required maxLength={120} placeholder="East Bay" onChange={(e) => setV({ ...v, name: e.target.value })} /></label>
          <SettingRow label="Color on the map" hint="No color gives the territory one of the map's own colors.">
            <ColorPicker label="Color on the map" value={v.color || null} onChange={(c) => setV({ ...v, color: c ?? '' })} />
          </SettingRow>
        </>
      )}
      {m.tracks.map((tr) => (
        <SettingRow key={tr.key} label={m.tracks.length > 1 ? tr.label : 'Owner'} hint={isFallback ? 'Gets leads from zips the map does not know.' : undefined}>
          <Select aria-label={`${tr.label} owner`} value={v.routes[tr.key].owner} search options={ownerOptions}
            onChange={(x) => setV({ ...v, routes: { ...v.routes, [tr.key]: { ...v.routes[tr.key], owner: x } } })} />
          <Select aria-label={`${tr.label} booking page`} value={v.routes[tr.key].page} search options={pageOptions}
            onChange={(x) => setV({ ...v, routes: { ...v.routes, [tr.key]: { ...v.routes[tr.key], page: x } } })} />
        </SettingRow>
      ))}
      {!isFallback && (
        <>
          <SettingRow label="Stamps" hint={`Values written to every ${m.object_label.toLowerCase().replace(/s$/, '')} routed here, such as a region.`}>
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
                <button className="btn small ghost danger-text" type="button" aria-label="Remove stamp" title="Remove" onClick={() => setV({ ...v, stamps: v.stamps.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
              </div>
            ))}
            <button className="btn small" type="button" onClick={() => setV({ ...v, stamps: [...v.stamps, { property: '', value: '' }] })}><Plus size={13} /> Add stamp</button>
          </SettingRow>
          <SettingRow label="Counties" hint="One per line: the five digit county code, then its name and state (06001 Alameda CA). After saving, Compile counties and shapes turns them into zip codes.">
            <textarea rows={3} value={v.counties} placeholder="06001 Alameda CA" onChange={(e) => setV({ ...v, counties: e.target.value })} />
          </SettingRow>
        </>
      )}
    </EditPanel>
  );
}

// ---- Zip codes ------------------------------------------------------------------------

interface ZipRow { zip: string; territory_id: number; territory: string; source: 'manual' | 'shape' | 'county'; city: string | null; county: string | null; state: string | null; kind: string | null }
interface ImportResult { rows: number; added: number; moved: number; unchanged: number; not_zips: string[]; new_territories: string[]; applied: boolean }
const SOURCE_LABEL: Record<ZipRow['source'], string> = { manual: 'Listed', shape: 'Drawn shape', county: 'County' };
const PAGE = 200;

function Zips({ m, busy, run, onChange }: { m: TMap; busy: boolean; run: Run; onChange: (m: TMap) => void }) {
  const [params, setParams] = useSearchParams();
  const [search, setSearch, settled] = useUrlSearch();
  const territory = params.get('territory') ?? '';
  const [rows, setRows] = useState<ZipRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [importing, setImporting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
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
    fetchPage(0).then((r) => { setRows(r.results); setTotal(r.total); }).catch(() => setRows([]));
  }, [fetchPage, version]);

  async function refresh() {
    setVersion((x) => x + 1);
    const fresh = await api<TMap>('GET', `/v1/territory-maps/${m.id}`).catch(() => null);
    if (fresh) onChange(fresh);
  }

  async function remove() {
    const zips = [...picked];
    const ok = await confirmDialog(`${zips.length === 1 ? `Zip ${zips[0]} comes` : `${zips.length} zip codes come`} off the map. Leads from ${zips.length === 1 ? 'it' : 'them'} then get the fallback.`,
      { title: 'Remove from the map?', confirmLabel: 'Remove', danger: true });
    if (!ok) return;
    if (await run(() => api('POST', `/v1/territory-maps/${m.id}/zips/remove`, { zips }), 'Removed')) await refresh();
  }

  return (
    <SettingsSection
      title="Zip codes"
      description="Every zip on the map and the territory it belongs to. Listed zips were typed or imported; the rest come from a territory's counties and shapes."
      actions={!importing && <button className="btn primary" onClick={() => setImporting(true)}><Upload size={14} /> Add or import</button>}
    >
      {importing && <ImportPanel m={m} busy={busy} run={run} onDone={async (changed) => { setImporting(false); if (changed) await refresh(); }} />}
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
              <thead><tr><th /><th>Zip</th><th>Territory</th><th>City</th><th>County</th><th>State</th><th>From</th></tr></thead>
              <tbody>
                {rows.map((z) => (
                  <tr key={z.zip}>
                    <td className="pick-cell"><input type="checkbox" aria-label={`Select ${z.zip}`} checked={picked.has(z.zip)}
                      onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(z.zip); else n.delete(z.zip); return n; })} /></td>
                    <td>{z.zip}</td><td>{z.territory}</td><td>{z.city}</td><td>{z.county}</td><td>{z.state}</td><td>{SOURCE_LABEL[z.source]}</td>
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

function ImportPanel({ m, busy, run, onDone }: { m: TMap; busy: boolean; run: Run; onDone: (changed: boolean) => void }) {
  const [text, setText] = useState('');
  const [territory, setTerritory] = useState('');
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
        <input type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" aria-label="Upload a CSV file"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then(setText); }} />
      </SettingRow>
      <SettingRow label="Territory" hint={named ? 'Leave empty to use the territory column.' : 'Every zip above goes to this territory.'}>
        <Select aria-label="Territory" value={territory} onChange={setTerritory}
          options={[{ value: '', label: named ? 'Use the territory column' : 'Choose a territory' }, ...m.territories.map((t) => ({ value: String(t.id), label: t.name }))]} />
      </SettingRow>
      {rows.length > 0 && !preview && <p className="muted">{rows.length.toLocaleString()} rows read. Check shows what would change before anything is saved.</p>}
      {preview && (
        <div className="thing-sub plain">
          {preview.added.toLocaleString()} new, {preview.moved.toLocaleString()} moved from another territory or source, {preview.unchanged.toLocaleString()} already there.
          {preview.new_territories.length > 0 && <div>New territories: {preview.new_territories.join(', ')}</div>}
          {preview.not_zips.length > 0 && <div className="rot-warn">Not zip codes, skipped: {preview.not_zips.join(', ')}</div>}
        </div>
      )}
    </EditPanel>
  );
}

// ---- Test a zip -----------------------------------------------------------------------

interface LookupOut {
  zip: string | null;
  address: { found: boolean; precise: boolean; lat: number | null; lng: number | null; formatted: string | null } | null;
  place: { city: string | null; county: string | null; state: string | null } | null;
  tracks: { track: string; track_label: string; matched: boolean; matched_by: 'point' | 'zip' | null; territory: string | null; fallback: boolean; user_name: string | null; rotation_name: string | null; booking_page_id: string | null; booking_page_name: string | null; booking_open: boolean }[];
}

function TestZip({ m }: { m: TMap }) {
  const [zip, setZip, settled] = useUrlSearch('zip');
  const [address, setAddress, settledAddress] = useUrlSearch('address', 600);
  const [out, setOut] = useState<LookupOut | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setOut(null);
    setError(null);
    if (!settled.trim() && !settledAddress.trim()) return;
    const q = new URLSearchParams({ zip: settled.trim() });
    if (settledAddress.trim()) q.set('address', settledAddress.trim());
    api<LookupOut>('GET', `/v1/territory-maps/${m.id}/lookup?${q}`).then(setOut).catch((e) => setError((e as Error).message));
  }, [m.id, settled, settledAddress]);
  const first = out?.tracks[0];
  return (
    <SettingsSection title="Test a zip" description="What a lead with this zip would get on each track. Nothing is changed and nothing is logged.">
      <div className="settings-toolbar">
        <input type="search" aria-label="Zip code" placeholder="94110" value={zip} onChange={(e) => setZip(e.target.value)} />
        <input type="search" aria-label="Street address" placeholder="Street address, city, state (optional)" value={address} onChange={(e) => setAddress(e.target.value)} />
      </div>
      {out?.address && (
        <p className={out.address.precise ? 'muted' : 'rot-warn'}>
          {!out.address.found ? 'Google did not find that address, so the zip decides.'
            : !out.address.precise ? `Google could only place that address roughly (${out.address.formatted ?? 'no exact match'}), so the zip decides.`
              : `Google placed it at ${out.address.formatted ?? 'that address'} (${out.address.lat?.toFixed(5)}, ${out.address.lng?.toFixed(5)}).`}
        </p>
      )}
      {error && <div className="error">{error}</div>}
      {(settled.trim() || settledAddress.trim()) && !out && !error && <Loading />}
      {out && !out.zip && !first?.matched && <EmptyState compact title="Not a zip code">Type a postal code, such as 94110 or 94110-1234.</EmptyState>}
      {out && (out.zip || first?.matched) && first && (
        <>
          <p>
            <strong>{out.zip ?? 'This address'}</strong>{out.place?.city ? `, ${[out.place.city, out.place.state].filter(Boolean).join(', ')}` : ''}:{' '}
            {first.matched ? <>territory <strong>{first.territory}</strong>{first.matched_by === 'point' ? ' (the address is inside one of its drawn shapes)' : out.address?.precise ? ' (by zip: the address is outside every drawn shape)' : ''}</> : <span className="rot-warn">the map does not know this zip, so the fallback is used</span>}
          </p>
          <div className="rot-table">
            <table className="grid">
              <thead><tr><th>Track</th><th>Owner</th><th>Booking page</th><th /></tr></thead>
              <tbody>
                {out.tracks.map((t) => (
                  <tr key={t.track}>
                    <td>{t.track_label}</td>
                    <td>{t.user_name ?? (t.rotation_name ? `${t.rotation_name} (rotation)` : <span className="rot-warn">Nobody</span>)}</td>
                    <td>{t.booking_page_id
                      ? <><Link to={`/objects/booking_pages/${t.booking_page_id}`}>{t.booking_page_name || 'Booking page'}</Link>{!t.booking_open && <span className="rot-warn"> (not published, so it is not shown)</span>}</>
                      : <span className="muted">None: the form shows its thank-you message</span>}</td>
                    <td>{t.fallback && t.matched ? <span className="muted">Fallback (the territory has nobody on this track)</span> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </SettingsSection>
  );
}

// ---- Unmatched ------------------------------------------------------------------------

interface UnmatchedRow { zip: string; records: number; last_at: string; city: string | null; state: string | null }

function Unmatched({ m, busy, run, onChange }: { m: TMap; busy: boolean; run: Run; onChange: (m: TMap) => void }) {
  const [rows, setRows] = useState<UnmatchedRow[] | null>(null);
  const [to, setTo] = useState<Record<string, string>>({});
  const load = useCallback(() => {
    api<{ results: UnmatchedRow[] }>('GET', `/v1/territory-maps/${m.id}/unmatched`).then((r) => setRows(r.results)).catch(() => setRows([]));
  }, [m.id]);
  useEffect(load, [load]);

  async function add(zip: string) {
    const out = await run(() => api('POST', `/v1/territory-maps/${m.id}/zips`, { rows: [{ zip }], territory_id: Number(to[zip]) }), `${zip} added`);
    if (!out) return;
    load();
    const fresh = await api<TMap>('GET', `/v1/territory-maps/${m.id}`).catch(() => null);
    if (fresh) onChange(fresh);
  }

  return (
    <SettingsSection title="Unmatched zips" description="Zips leads came in with over the last 90 days that the map does not know. Those leads got the fallback. Add a zip to a territory and the next lead from it is routed there.">
      {!rows && <Loading />}
      {rows && rows.length === 0 && <EmptyState compact title="Every zip was known">Leads from zips the map does not know show up here.</EmptyState>}
      {rows && rows.length > 0 && (
        <div className="rot-table">
          <table className="grid">
            <thead><tr><th>Zip</th><th>Place</th><th>Leads</th><th>Last</th><th>Add to</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.zip}>
                  <td>{r.zip}</td>
                  <td>{[r.city, r.state].filter(Boolean).join(', ')}</td>
                  <td>{r.records}</td>
                  <td>{when(r.last_at)}</td>
                  <td className="rot-actions">
                    <Select aria-label={`Territory for ${r.zip}`} value={to[r.zip] ?? ''} search placeholder="Territory" onChange={(v) => setTo({ ...to, [r.zip]: v })}
                      options={m.territories.map((t) => ({ value: String(t.id), label: t.name }))} />
                    <button className="btn small" disabled={busy || !to[r.zip]} onClick={() => add(r.zip)}>Add</button>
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
    <SettingsSection title="Log" description="Every record that reached this map, whatever happened to it.">
      <div className="settings-toolbar">
        <Select aria-label="Result" value={status}
          onChange={(v) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set('status', v); else n.delete('status'); return n; }, { replace: true })}
          options={[{ value: '', label: 'All results' }, ...(Object.keys(STATUS_LABEL) as Status[]).map((s) => ({ value: s, label: STATUS_LABEL[s] })), { value: 'unmatched', label: 'Unknown zip' }]} />
      </div>
      {!rows && <Loading />}
      {rows && rows.length === 0 && <EmptyState compact title="Nothing logged yet">Records show up here as forms, imports and the API send them through the map.</EmptyState>}
      {rows && rows.length > 0 && (
        <>
          <div className="rot-table">
            <table className="grid">
              <thead><tr><th>When</th><th>Record</th><th>Zip</th><th>Territory</th>{m.tracks.length > 1 && <th>Track</th>}<th>Result</th><th>Owner</th><th>From</th></tr></thead>
              <tbody>
                {rows.map((x) => (
                  <tr key={x.id}>
                    <td>{when(x.created_at)}</td>
                    <td>{x.record_id ? <Link to={`/objects/${x.object}/${x.record_id}`}>{x.record_name || x.record_id}</Link> : x.record_name}</td>
                    <td>{x.zip ?? x.zip_raw ?? <span className="muted">None</span>}</td>
                    <td>{x.territory ?? <span className="rot-warn">Unknown zip</span>}{x.fallback && <span className="muted"> (fallback)</span>}</td>
                    {m.tracks.length > 1 && <td>{trackLabel(x.track)}</td>}
                    <td><StatusPill tone={STATUS_TONE[x.status]}>{STATUS_LABEL[x.status]}</StatusPill>{x.reason && <div className="muted">{x.reason}</div>}</td>
                    <td>
                      {x.owner_name ?? (x.owner ? `User ${x.owner}` : '')}
                      {x.owner_changed && <div className="rot-warn">Changed to {x.owner_changed.to_name ?? 'nobody'} {when(x.owner_changed.at)}</div>}
                      {x.booking_page_id && <div className="muted">Offered <Link to={`/objects/booking_pages/${x.booking_page_id}`}>{x.booking_page_name || 'booking page'}</Link></div>}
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
    name: m.name, key: m.key_property, reroute: m.reroute, fill: m.fill_address, byAddress: m.use_address,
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
      const ok = await confirmDialog(`Removing ${removed.map((t) => `"${t.label}"`).join(' and ')} also removes ${removed.length === 1 ? 'its' : 'their'} routes from every territory.`,
        { title: 'Remove this track?', confirmLabel: 'Remove and save', danger: true });
      if (!ok) return;
    }
    const out = await run(() => api<TMap>('PATCH', `/v1/territory-maps/${m.id}`, {
      name: v.name.trim(), key_property: v.key, reroute: v.reroute, fill_address: v.fill, use_address: v.byAddress,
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
          <SettingRow label="Zip property" hint={`The ${m.object_label.toLowerCase()} property the zip is read from. A form that routes with this map must ask for it.`}>
            <Select aria-label="Zip property" value={v.key} search onChange={(x) => setV({ ...v, key: x })}
              options={properties.filter((p) => p.type === 'text').map((p) => ({ value: p.api_name, label: p.label }))} />
          </SettingRow>
          <SettingRow label={`Route ${m.object_label.toLowerCase()} saved outside a form`} hint="Imports, the API, AI and edits by hand, whenever the zip is set or changes. A form with this map always routes its own lead. Only one map can do this.">
            <Select aria-label="Reroute" value={v.reroute} onChange={(x) => setV({ ...v, reroute: x as Reroute })} options={[
              { value: 'never', label: 'No: forms and the API only' },
              { value: 'if_unowned', label: 'Yes, when the record has no owner' },
              { value: 'always', label: 'Yes, and replace the owner each time' }
            ]} />
          </SettingRow>
          <SettingRow label="Route by address first" hint="When a lead has a street address, Google finds its point and the lead goes to the territory whose drawn shape holds it, so a shape can split a zip. Leads with no street address, an address Google cannot place exactly, or a point outside every shape are routed by zip as usual. Needs Geocoding API on the server key (Settings > Google Maps); each lead with an address is one lookup, billed by Google.">
            <label><input type="checkbox" role="switch" checked={v.byAddress} onChange={(e) => setV({ ...v, byAddress: e.target.checked })} /> {v.byAddress ? 'On' : 'Off'}</label>
          </SettingRow>
          <SettingRow label="Fill city and state from the zip" hint="Only where they are empty, and only for zips the CRM knows the place of (from imports with city and state columns).">
            <label><input type="checkbox" role="switch" checked={v.fill} onChange={(e) => setV({ ...v, fill: e.target.checked })} /> {v.fill ? 'On' : 'Off'}</label>
          </SettingRow>
          <SettingRow label="Tracks" hint="Kinds of lead that go to different people in the same territory, such as Inquirer and Referrer. The first is the default.">
            {v.tracks.map((t, i) => (
              <div key={t.key} className="field-row">
                <input aria-label="Track name" value={t.label} maxLength={60} required onChange={(e) => setV({ ...v, tracks: v.tracks.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
                {v.tracks.length > 1 && <button className="btn small ghost danger-text" type="button" aria-label={`Remove ${t.label}`} title="Remove" onClick={() => setV({ ...v, tracks: v.tracks.filter((_, j) => j !== i), rules: v.rules.filter((r) => r.track !== t.key) })}><Trash2 size={14} /></button>}
              </div>
            ))}
            {v.tracks.length < 10 && <button className="btn small" type="button" onClick={() => setV({ ...v, tracks: [...v.tracks, { key: keyFor(`track ${v.tracks.length + 1}`, v.tracks.map((t) => t.key)), label: '' }] })}><Plus size={13} /> Add track</button>}
          </SettingRow>
          {v.tracks.length > 1 && (
            <>
              <SettingRow label="Track comes from" hint="A property whose value picks the track. Anything not listed below gets the first track. A form can also fix the track itself.">
                <Select aria-label="Track property" value={v.trackProperty} search onChange={(x) => setV({ ...v, trackProperty: x })}
                  options={[{ value: '', label: 'Nothing: always the first track' }, ...properties.filter((p) => p.api_name !== 'owner').map((p) => ({ value: p.api_name, label: p.label }))]} />
              </SettingRow>
              {v.trackProperty && (
                <SettingRow label="Values" hint="When the property is this value, the lead is on this track.">
                  {v.rules.map((r, i) => (
                    <div key={i} className="field-row">
                      <input aria-label="Value" value={r.value} maxLength={200} placeholder="Professional" onChange={(e) => setV({ ...v, rules: v.rules.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />
                      <Select aria-label="Track" value={r.track} onChange={(x) => setV({ ...v, rules: v.rules.map((y, j) => (j === i ? { ...y, track: x } : y)) })}
                        options={v.tracks.map((t) => ({ value: t.key, label: t.label || 'New track' }))} />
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

      <SettingsSection title="Route from n8n or the API" description="Routes one record by the zip on it. A record that already has an owner keeps it unless the map replaces owners; add &quot;force&quot;: true to replace it anyway, or &quot;track&quot; to fix the track.">
        <CopyField label="Endpoint" value={endpoint} />
        <CopyField label="Example" value={curl} />
      </SettingsSection>

      <ZipReference busy={busy} run={run} />

      <SettingsSection title="Archive" description="An archived map routes nothing. Its log is kept.">
        <div className="actions"><button className="btn danger" disabled={busy} onClick={archive}>Archive map</button></div>
      </SettingsSection>
    </>
  );
}

// What the CRM knows about zips in general: where each one is and which
// county it is in. Counties and drawn shapes can only claim zips listed here.
function ZipReference({ busy, run }: { busy: boolean; run: Run }) {
  const [text, setText] = useState('');
  const [known, setKnown] = useState<{ zips: number; with_county: number } | null>(null);
  const rows = useMemo(() => parseZips(text), [text]);
  async function save() {
    const out = await run(() => api<{ rows: number; reference: { zips: number; with_county: number } }>('POST', '/v1/zip-reference', { rows }), 'Zip reference saved');
    if (out) { setKnown(out.reference); setText(''); }
  }
  return (
    <SettingsSection
      title="Zip reference"
      description="Counties and drawn shapes become zips by looking each zip up here: its county code, and the point at its centre. Zips get here from imports with those columns, from clicks on the map, and from Google Geocoding. To cover whole counties, upload a table of every zip in the states you work in, with the columns zip, county, county_fips, state, lat and lng (city is optional). It is shared by every territory map."
    >
      <SettingRow label="Upload a table" hint="A CSV with a header row. Nothing is put on a map, and what is already known about a zip is kept where the table says nothing.">
        <input type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" aria-label="Upload a zip reference CSV"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then(setText); e.target.value = ''; }} />
        {rows.length > 0 && <p className="muted small">{rows.length.toLocaleString()} zips read.</p>}
        {known && <p className="muted small">The CRM now knows {known.zips.toLocaleString()} zips, {known.with_county.toLocaleString()} with a county code.</p>}
      </SettingRow>
      <div className="actions"><button className="btn primary" disabled={busy || rows.length === 0} onClick={save}>Save reference</button></div>
    </SettingsSection>
  );
}
