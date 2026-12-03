import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { LocateFixed, MapPinned, RefreshCw } from 'lucide-react';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { EmptyState, SettingsSection } from '../components/settings';
import { Select } from '../components/Select';
import { Loading } from '../components/Loading';
import { alertDialog, confirmDialog } from '../components/confirm';

// Settings -> Territories -> Map: the region builder. A Google vector map
// with Google's own zip and county outlines (boundary feature layers, which
// need the Map ID from Settings -> Google Maps). Zips on the map are filled
// with their territory's colour. With a territory picked:
//   Zips: click a zip to add it to the territory, or to take it off.
//   Counties: click a county to add it (the CRM must know its county code).
//   Draw: click corners, then Finish, to save a shape.
// Counties and shapes become zips when the map is compiled. Google names a
// clicked zip by place id, so every click also teaches the CRM that zip's
// place id (auth.zip_reference), which is what colours it next time; "Find
// zips" asks Geocoding for the rest.

/* eslint-disable @typescript-eslint/no-explicit-any */
type G = any;

interface MapConfig { browser_key: string | null; map_id: string | null; geocoding: boolean }
interface GeoZip { zip: string; territory_id: number; source: string; place_id: string | null; lat: number | null; lng: number | null }
interface GeoShape { id: number; territory_id: number; name: string | null; geojson: { type: 'Polygon' | 'MultiPolygon'; coordinates: any } }
interface Geo { zips: GeoZip[]; shapes: GeoShape[]; unlocated: number; reference: { zips: number; with_county: number } }
export interface MapTerritory { id: number; name: string; color: string | null; counties: { county_fips: string; name: string | null; state: string | null }[] }
type Mode = 'zips' | 'counties' | 'draw';

// Outlines of every zip or county in view are only drawn from these zoom levels in: the whole
// country is some 33,000 zips, which drags. Zips a territory holds are coloured at any zoom.
const ZIP_ZOOM = 8;
const COUNTY_ZOOM = 6;

const PALETTE = ['#2563eb', '#dc2626', '#16a34a', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#4f46e5', '#0d9488', '#b91c1c'];
export const territoryColor = (t: { color: string | null }, index: number) => t.color || PALETTE[index % PALETTE.length];

let loading: Promise<G> | null = null;
let loadedKey = '';
// Maps JavaScript, loaded once per page with the browser key
function loadGoogle(key: string): Promise<G> {
  const w = window as any;
  if (w.google?.maps?.importLibrary && loadedKey === key) return Promise.resolve(w.google);
  if (loading && loadedKey === key) return loading;
  loadedKey = key;
  loading = new Promise((resolve, reject) => {
    w.__pcrmMapsReady = () => resolve(w.google);
    w.gm_authFailure = () => reject(new Error('Google refused the browser key. Check that Maps JavaScript API is on for it and that it allows this web address.'));
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&callback=__pcrmMapsReady`;
    s.async = true;
    s.onerror = () => { loading = null; reject(new Error('Google Maps did not load.')); };
    document.head.appendChild(s);
  });
  return loading;
}

const ringsOf = (g: GeoShape['geojson']): number[][][] => (g.type === 'Polygon' ? g.coordinates : (g.coordinates as number[][][][]).flat());

export function TerritoryMap({ mapId, territories, canEdit = true, onChanged }: {
  mapId: number; territories: MapTerritory[]; canEdit?: boolean; onChanged: () => void;
}) {
  const { toast } = useApp();
  const [config, setConfig] = useState<MapConfig | null>(null);
  const [geo, setGeo] = useState<Geo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [active, setActive] = useState('');
  const [mode, setMode] = useState<Mode>('zips');
  const [points, setPoints] = useState<{ lat: number; lng: number }[]>([]);
  const [busy, setBusy] = useState(false);
  const [finding, setFinding] = useState<string | null>(null);
  const [zoom, setZoom] = useState(4);
  const holder = useRef<HTMLDivElement>(null);
  // the Google objects, and the latest state for listeners added once
  const g = useRef<{ google: G; map: G; zipLayer: G; countyLayer: G; shapes: G[]; draft: G | null; fitted: boolean } | null>(null);
  const live = useRef({ geo, active, mode, territories, busy });
  live.current = { geo, active, mode, territories, busy };

  const loadGeo = useCallback(() => api<Geo>('GET', `/v1/territory-maps/${mapId}/geo`).then((x) => { setGeo(x); return x; }), [mapId]);
  useEffect(() => {
    setGeo(null);
    api<MapConfig>('GET', '/v1/address/maps-config').then(setConfig).catch((e) => setError((e as Error).message));
    loadGeo().catch((e) => setError((e as Error).message));
  }, [loadGeo]);

  const colorOf = useCallback((territoryId: number) => {
    const i = live.current.territories.findIndex((t) => t.id === territoryId);
    return i < 0 ? '#6b7280' : territoryColor(live.current.territories[i], i);
  }, []);

  // ---- clicks ----

  const onZip = useCallback(async (feature: G, latLng: G) => {
    const { geo: now, active: tid } = live.current;
    if (!now) return;
    if (!tid) return setNotice('Pick a territory first, then click its zips.');
    const placeId: string = feature.placeId;
    let zip = now.zips.find((z) => z.place_id === placeId)?.zip ?? null;
    setBusy(true);
    try {
      if (!zip) {
        const place = await feature.fetchPlace();
        zip = typeof place?.displayName === 'string' ? place.displayName.trim() : null;
        if (!zip || !/^[0-9A-Za-z][0-9A-Za-z -]{1,11}$/.test(zip)) throw new Error('Google did not name a zip code for that area.');
        await api('POST', '/v1/zip-reference/learn', { zip, place_id: placeId, lat: latLng?.lat(), lng: latLng?.lng() });
      }
      const have = now.zips.find((z) => z.zip === zip);
      if (have && have.territory_id === Number(tid) && have.source === 'manual') {
        await api('POST', `/v1/territory-maps/${mapId}/zips/remove`, { zips: [zip] });
        setNotice(`${zip} taken off the map.`);
      } else {
        await api('POST', `/v1/territory-maps/${mapId}/zips`, { rows: [{ zip }], territory_id: Number(tid) });
        const name = live.current.territories.find((t) => String(t.id) === tid)?.name ?? 'the territory';
        setNotice(have ? `${zip} moved to ${name}.` : `${zip} added to ${name}.`);
      }
      await loadGeo();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [mapId, loadGeo, onChanged]);

  const onCounty = useCallback(async (feature: G) => {
    const tid = live.current.active;
    if (!tid) return setNotice('Pick a territory first, then click its counties.');
    const t = live.current.territories.find((x) => String(x.id) === tid);
    if (!t) return;
    setBusy(true);
    try {
      const place = await feature.fetchPlace();
      const name = typeof place?.displayName === 'string' ? place.displayName : '';
      // "Alameda County, CA, USA"
      const state = (typeof place?.formattedAddress === 'string' ? place.formattedAddress : '').split(',').map((x: string) => x.trim()).find((x: string) => /^[A-Z]{2}$/.test(x)) ?? '';
      if (!name || !state) throw new Error('Google did not name that county.');
      const found = await api<{ county_fips: string | null; name: string; state: string; zips: number }>('GET', `/v1/zip-reference/county?name=${encodeURIComponent(name)}&state=${state}`);
      if (!found.county_fips) {
        await alertDialog(`The CRM does not know the county code for ${name}, ${state} yet, so it cannot tell which zips are in it. Import a zip reference with county codes (Territories > Settings), or type the county's five digit code on the territory.`, { title: 'County not known' });
        return;
      }
      const has = t.counties.some((c) => c.county_fips === found.county_fips);
      const counties = has ? t.counties.filter((c) => c.county_fips !== found.county_fips) : [...t.counties, { county_fips: found.county_fips, name, state }];
      await api('PUT', `/v1/territory-maps/${mapId}/territories/${t.id}/counties`, { counties });
      setNotice(has ? `${name} taken out of ${t.name}. Compile to update its zips.` : `${name} added to ${t.name} (${found.zips} known zips). Compile to turn it into zips.`);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [mapId, onChanged]);

  // ---- the map ----

  const ready = !!config?.browser_key && !!config?.map_id;
  useEffect(() => {
    if (!ready || !holder.current || g.current) return;
    let gone = false;
    loadGoogle(config!.browser_key!).then(async (google) => {
      const { Map } = await google.maps.importLibrary('maps');
      if (gone || !holder.current) return;
      const map = new Map(holder.current, {
        center: { lat: 39.5, lng: -98.35 }, zoom: 4, mapId: config!.map_id, clickableIcons: false,
        streetViewControl: false, mapTypeControl: false, fullscreenControl: true, disableDoubleClickZoom: true
      });
      const zipLayer = map.getFeatureLayer(google.maps.FeatureType.POSTAL_CODE);
      const countyLayer = map.getFeatureLayer(google.maps.FeatureType.ADMINISTRATIVE_AREA_LEVEL_2);
      g.current = { google, map, zipLayer, countyLayer, shapes: [], draft: null, fitted: false };
      const addPoint = (latLng: G) => { if (latLng) setPoints((p) => [...p, { lat: latLng.lat(), lng: latLng.lng() }]); };
      map.addListener('zoom_changed', () => setZoom(Math.floor(map.getZoom() ?? 4)));
      map.addListener('click', (e: G) => { if (live.current.mode === 'draw') addPoint(e.latLng); });
      zipLayer.addListener('click', (e: G) => {
        if (live.current.busy) return;
        if (live.current.mode === 'draw') addPoint(e.latLng);
        else if (live.current.mode === 'zips' && e.features?.[0]) void onZip(e.features[0], e.latLng);
      });
      countyLayer.addListener('click', (e: G) => {
        if (live.current.busy) return;
        if (live.current.mode === 'draw') addPoint(e.latLng);
        else if (live.current.mode === 'counties' && e.features?.[0]) void onCounty(e.features[0]);
      });
      google.maps.event.addListenerOnce(map, 'idle', () => {
        if (!zipLayer.isAvailable || !countyLayer.isAvailable) {
          setError('This Map ID does not have the Postal code and Administrative area level 2 boundary layers switched on. Turn them on in its map style (Google Cloud > Map Styles > Boundaries).');
        }
      });
      setNotice(null);
      setVersion((v) => v + 1);
    }).catch((e) => setError((e as Error).message));
    return () => { gone = true; };
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  const [version, setVersion] = useState(0);

  // colours, shapes and the first view, whenever the data or the mode changes
  useEffect(() => {
    const x = g.current;
    if (!x || !geo) return;
    const zipLines = zoom >= ZIP_ZOOM, countyLines = zoom >= COUNTY_ZOOM;
    const byPlace = new Map(geo.zips.filter((z) => z.place_id).map((z) => [z.place_id!, z]));
    x.zipLayer.style = (o: G) => {
      const z = byPlace.get(o.feature.placeId);
      if (z) return { fillColor: colorOf(z.territory_id), fillOpacity: String(z.territory_id) === active ? 0.6 : 0.35, strokeColor: colorOf(z.territory_id), strokeWeight: 1, strokeOpacity: 0.9 };
      return mode === 'zips' && zipLines ? { fillColor: '#000000', fillOpacity: 0.01, strokeColor: '#6b7280', strokeWeight: 0.5, strokeOpacity: 0.5 } : null;
    };
    x.countyLayer.style = mode === 'counties' && countyLines ? { fillColor: '#000000', fillOpacity: 0.01, strokeColor: '#374151', strokeWeight: 1.2, strokeOpacity: 0.8 } : null;
    for (const s of x.shapes) s.setMap(null);
    x.shapes = geo.shapes.map((s) => {
      const poly = new x.google.maps.Polygon({
        map: x.map, clickable: mode !== 'draw', paths: ringsOf(s.geojson).map((ring) => ring.map(([lng, lat]) => ({ lat, lng }))),
        strokeColor: colorOf(s.territory_id), strokeWeight: 2, fillColor: colorOf(s.territory_id), fillOpacity: 0.08
      });
      poly.addListener('click', async () => {
        if (!canEdit) return;
        const name = live.current.territories.find((t) => t.id === s.territory_id)?.name ?? 'its territory';
        if (!(await confirmDialog(`This shape belongs to ${name}. Its zips leave the territory the next time the map is compiled.`, { title: 'Remove this shape?', confirmLabel: 'Remove', danger: true }))) return;
        try {
          await api('DELETE', `/v1/territory-maps/${mapId}/shapes/${s.id}`);
          await loadGeo();
          onChanged();
        } catch (e) {
          setError((e as Error).message);
        }
      });
      return poly;
    });
    if (!x.fitted) {
      const bounds = new x.google.maps.LatLngBounds();
      let n = 0;
      for (const z of geo.zips) if (z.lat !== null && z.lng !== null) { bounds.extend({ lat: z.lat, lng: z.lng }); n++; }
      for (const s of geo.shapes) for (const ring of ringsOf(s.geojson)) for (const [lng, lat] of ring) { bounds.extend({ lat, lng }); n++; }
      if (n) { x.map.fitBounds(bounds, 40); x.fitted = true; }
    }
  }, [geo, active, mode, version, territories, colorOf, canEdit, mapId, loadGeo, onChanged, zoom >= ZIP_ZOOM, zoom >= COUNTY_ZOOM]); // eslint-disable-line react-hooks/exhaustive-deps

  // the shape being drawn
  useEffect(() => {
    const x = g.current;
    if (!x) return;
    x.draft?.setMap(null);
    x.draft = points.length
      ? new x.google.maps.Polygon({ map: x.map, paths: points, clickable: false, strokeColor: '#111827', strokeWeight: 2, fillColor: '#111827', fillOpacity: 0.1 })
      : null;
  }, [points, version]);
  useEffect(() => { if (mode !== 'draw') setPoints([]); }, [mode]);

  async function finishShape() {
    const t = territories.find((x) => String(x.id) === active);
    if (!t || points.length < 3) return;
    const ring = [...points, points[0]].map((p) => [p.lng, p.lat]);
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/v1/territory-maps/${mapId}/territories/${t.id}/shapes`, { geojson: { type: 'Polygon', coordinates: [ring] } });
      setPoints([]);
      await loadGeo();
      onChanged();
      setNotice(`Shape saved for ${t.name}. Compile to turn it into zips.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function compile() {
    setBusy(true);
    setError(null);
    try {
      const out = await api<{ applied: boolean; compiled: number; conflict_count: number; conflicts: { zip: string }[] }>('POST', `/v1/territory-maps/${mapId}/compile`, {});
      if (!out.applied) {
        await alertDialog(`${out.conflict_count} zip codes are claimed by more than one territory (${out.conflicts.slice(0, 8).map((c) => c.zip).join(', ')}${out.conflict_count > 8 ? ', ...' : ''}). Nothing was changed. Take the overlap out of one territory, then compile again.`, { title: 'Territories overlap' });
        return;
      }
      await loadGeo();
      onChanged();
      toast(`${out.compiled.toLocaleString()} zip codes from counties and shapes`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // Geocoding, a batch at a time, until every zip on the map has a place
  async function findZips() {
    setError(null);
    setBusy(true);
    try {
      let unknown = 0;
      for (let i = 0; i < 500; i++) {
        const out = await api<{ located: number; unknown: string[]; remaining: number }>('POST', `/v1/territory-maps/${mapId}/locate`, {});
        unknown += out.unknown.length;
        setFinding(`${out.remaining.toLocaleString()} zips left`);
        if (!out.remaining || out.located + out.unknown.length === 0) break;
      }
      await loadGeo();
      toast(unknown ? `Done. Google does not know ${unknown} of the zips.` : 'Done');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setFinding(null);
      setBusy(false);
    }
  }

  if (!config && !error) return <Loading />;
  if (config && !ready) {
    return (
      <EmptyState icon={<MapPinned size={18} />} title="The map is not set up yet" action={<Link className="btn primary" to="/settings/address-autocomplete">Open Settings &gt; Google Maps</Link>}>
        The map needs a Google Maps browser key and a Map ID. Territories work without it: add zips on the Zip codes tab.
      </EmptyState>
    );
  }
  const hasParts = (geo?.shapes.length ?? 0) > 0 || territories.some((t) => t.counties.length > 0);
  const uncoloured = geo ? geo.zips.filter((z) => !z.place_id).length : 0;

  return (
    <SettingsSection
      title="Map"
      description="Zips on the map are filled with their territory's colour. Pick a territory, then click zips or counties to add them, or draw a shape around an area. Counties and shapes become zips when you compile."
      actions={<>
        {canEdit && config?.geocoding && (geo?.unlocated ?? 0) > 0 && (
          <button className="btn" disabled={busy} onClick={findZips} title="Looks up where each zip is with Google Geocoding, so it can be coloured and so shapes can claim it">
            <LocateFixed size={14} /> {finding ?? `Find ${geo!.unlocated.toLocaleString()} zips`}
          </button>
        )}
        {canEdit && hasParts && <button className="btn" disabled={busy} onClick={compile}><RefreshCw size={14} /> Compile counties and shapes</button>}
      </>}
    >
      {error && <div className="error">{error}</div>}
      {canEdit && (
        <div className="settings-toolbar">
          <Select aria-label="Territory" value={active} search onChange={setActive}
            options={[{ value: '', label: 'Choose a territory' }, ...territories.map((t) => ({ value: String(t.id), label: t.name }))]} />
          <div className="segmented" role="group" aria-label="What a click does">
            {(['zips', 'counties', 'draw'] as Mode[]).map((m) => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}>{m === 'zips' ? 'Zips' : m === 'counties' ? 'Counties' : 'Draw a shape'}</button>
            ))}
          </div>
          {mode === 'draw' && (
            <>
              <button className="btn" type="button" disabled={!points.length} onClick={() => setPoints((p) => p.slice(0, -1))}>Undo corner</button>
              <button className="btn primary" type="button" disabled={busy || points.length < 3 || !active} onClick={finishShape}>Finish shape</button>
            </>
          )}
        </div>
      )}
      <p className="muted small" aria-live="polite">
        {notice ?? (mode === 'draw'
          ? (active ? 'Click the map to place each corner of the shape, then Finish shape.' : 'Pick a territory, then click the map to place each corner of the shape.')
          : mode === 'counties' ? 'Click a county to add it to the picked territory, or to take it out.'
            : 'Click a zip to add it to the picked territory. Click one the territory already lists to take it off the map.')}
        {!notice && mode === 'zips' && zoom < ZIP_ZOOM && ' Zoom in to see zip outlines.'}
        {!notice && mode === 'counties' && zoom < COUNTY_ZOOM && ' Zoom in to see county outlines.'}
        {uncoloured > 0 && ` ${uncoloured.toLocaleString()} zips are on the map but not coloured yet, because Google's name for their outline is not known.`}
      </p>
      <div ref={holder} className="territory-map" style={{ height: 'min(70vh, 640px)', minHeight: 360, borderRadius: 8, border: '1px solid var(--border)' }} />
      <div className="thing-meta" style={{ marginTop: 8 }}>
        {territories.map((t, i) => (
          <span key={t.id}><span aria-hidden style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: territoryColor(t, i), marginRight: 5 }} />{t.name}</span>
        ))}
      </div>
    </SettingsSection>
  );
}
