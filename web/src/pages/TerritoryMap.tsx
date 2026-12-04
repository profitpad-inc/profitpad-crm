import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Lasso, MapPinned } from 'lucide-react';
import { api } from '../lib/api';
import { useMediaQuery } from '../lib/use-mobile';
import { useApp } from '../lib/app-context';
import { EmptyState } from '../components/settings';
import { Loading } from '../components/Loading';
import { confirmDialog } from '../components/confirm';

// Settings -> Territories -> Map. A Google vector map with Google's own zip
// or county outlines (boundary feature layers, which need the Map ID from
// Settings -> Google Maps). A map is made of zips or of counties, never both
// (its unit). Every zip or county on the map is filled with its territory's
// colour, and the territory picked in the list beside the map is the brush:
//   click an empty zip or county: it joins the picked territory;
//   click one the picked territory holds: it comes off the map;
//   click one another territory holds: asks, then moves it.
// On a zip map the lasso picks every zip whose centre is inside a loop drawn
// with the mouse; the loop itself is never saved. Every change can be undone
// from its toast.
//
// Google names a clicked outline by place id, so the first click on a zip
// also teaches the CRM that zip's place id (auth.zip_reference), which is
// what colours it. Zips with no place id (no outline) are not drawn; they still route.

/* eslint-disable @typescript-eslint/no-explicit-any */
type G = any;

interface MapConfig { browser_key: string | null; map_id: string | null; geocoding: boolean }
interface GeoZip { zip: string; territory_id: number; place_id: string | null; lat: number | null; lng: number | null; city: string | null; state: string | null }
interface GeoCounty { name: string; state: string; territory_id: number; place_id: string | null; lat: number | null; lng: number | null }
interface Geo { unit: 'zip' | 'county'; zips: GeoZip[]; counties: GeoCounty[]; unlocated: number; to_locate: number; zip_points: number }
interface LassoZip { zip: string; lat: number; lng: number; place_id: string | null; territory_id: number | null }
// owner: who gets the territory's leads, in a few words, for the hover card
export interface MapTerritory { id: number; name: string; color: string | null; owner: string | null }

// Outlines of every zip or county in view are only drawn from these zoom levels in: the whole
// country is some 33,000 zips, which drags. Ones a territory holds are coloured at any zoom.
const ZIP_ZOOM = 8;
const COUNTY_ZOOM = 5;

const PALETTE = ['#2563eb', '#dc2626', '#16a34a', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#4f46e5', '#0d9488', '#b91c1c'];
export const territoryColor = (t: { color: string | null }, index: number) => t.color || PALETTE[index % PALETTE.length];

// a county's name as the server matches it (api/src/territories/resolve.ts countyKey)
const countyKey = (name: string) => name.trim().replace(/\s+/g, ' ').replace(/\s+(county|parish|borough|census area|municipality|city and borough|municipio)$/i, '').toLowerCase();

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

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function TerritoryMap({ mapId, unit, territories, active, pin, canEdit: allowed = true, onChanged }: {
  mapId: number; unit: 'zip' | 'county'; territories: MapTerritory[];
  // the territory picked in the list ('' for none): what a click adds to
  active: string;
  // a point to mark, from the "Try a zip or address" box
  pin?: { lat: number; lng: number } | null;
  canEdit?: boolean; onChanged: () => void;
}) {
  const { toast } = useApp();
  const [config, setConfig] = useState<MapConfig | null>(null);
  const [geo, setGeo] = useState<Geo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [finding, setFinding] = useState<number | null>(null);
  const [outlineError, setOutlineError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(4);
  const [version, setVersion] = useState(0);
  // the zip or county under the pointer, drawn light in the picked territory's colour
  const [hoverId, setHoverId] = useState<string | null>(null);
  // the lasso: on, the loop being dragged (pixels in the map box), and what it caught
  const [lasso, setLasso] = useState(false);
  const [trail, setTrail] = useState<{ x: number; y: number }[]>([]);
  const [caught, setCaught] = useState<{ zips: LassoZip[]; zipPoints: number; ring: { lat: number; lng: number }[] } | null>(null);
  const holder = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  // when the boundary layer last said the pointer was over a zip or county
  const overFeature = useRef(0);
  // zips Google has named for the hover card, by place id (null: it named none)
  const zipNames = useRef(new Map<string, string | null>());
  // what the pointer is over now, so the card can be redrawn once a name arrives
  const hovering = useRef<{ feature: G; e: G } | null>(null);
  // place ids being asked of Google now, and the patches of map already asked
  // about (by zoom and grid cell), so each is asked once
  const asking = useRef(new Set<string>());
  const asked = useRef(new Set<string>());
  const nearby = useRef<{ busy: boolean; next: { lat: number; lng: number; zoom: number } | null; off: boolean }>({ busy: false, next: null, off: false });
  // the Google objects, and the latest state for listeners added once
  const g = useRef<{ google: G; map: G; zipLayer: G; countyLayer: G; overlay: G; dots: G[]; loop: G | null; pin: G | null; fitted: boolean } | null>(null);
  // Clicking shapes and drawing a lasso need a mouse or trackpad, so phones
  // and tablets get a view-only map; List still edits there.
  const fine = useMediaQuery('(pointer: fine)');
  const canEdit = allowed && fine;
  const live = useRef({ geo, active, territories, busy, canEdit });
  live.current = { geo, active, territories, busy, canEdit };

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
  const nameOf = (id: number | string | null) => live.current.territories.find((t) => String(t.id) === String(id))?.name ?? 'another territory';

  const changed = useCallback(async () => {
    await loadGeo();
    onChanged();
  }, [loadGeo, onChanged]);

  // one change with its way back, said in a toast with Undo
  const act = useCallback(async (run: () => Promise<unknown>, said: string, undo: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await run();
      await changed();
      toast(said, {
        action: {
          label: 'Undo',
          run: () => { void undo().then(changed).then(() => toast('Undone')).catch((e) => setError((e as Error).message)); }
        }
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [changed, toast]);

  // ---- zips ----

  const putZips = useCallback((zips: string[], territoryId: number) => (zips.length
    ? api('POST', `/v1/territory-maps/${mapId}/zips`, { rows: zips.map((zip) => ({ zip })), territory_id: territoryId })
    : Promise.resolve(null)), [mapId]);
  const dropZips = useCallback((zips: string[]) => (zips.length ? api('POST', `/v1/territory-maps/${mapId}/zips/remove`, { zips }) : Promise.resolve(null)), [mapId]);
  // puts zips back where they were: each in its old territory, or off the map
  const restoreZips = useCallback(async (before: { zip: string; territory_id: number | null }[]) => {
    await dropZips(before.filter((z) => z.territory_id === null).map((z) => z.zip));
    for (const tid of new Set(before.map((z) => z.territory_id).filter((x): x is number => x !== null))) {
      await putZips(before.filter((z) => z.territory_id === tid).map((z) => z.zip), tid);
    }
  }, [dropZips, putZips]);

  const onZip = useCallback(async (feature: G, latLng: G) => {
    const { geo: now, active: tid } = live.current;
    if (!now || !live.current.canEdit) return;
    if (!tid) return setNotice('Pick a territory in the list, then click the zips it covers.');
    const placeId: string = feature.placeId;
    let have = now.zips.find((z) => z.place_id === placeId) ?? null;
    let zip = have?.zip ?? null;
    if (!zip) {
      // the first click on this outline: ask Google which zip it is, and remember
      setBusy(true);
      try {
        const place = await feature.fetchPlace();
        zip = typeof place?.displayName === 'string' ? place.displayName.trim().toUpperCase() : null;
        if (!zip || !/^[0-9A-Z][0-9A-Z -]{1,11}$/.test(zip)) throw new Error('Google did not name a zip code for that area.');
        await api('POST', '/v1/zip-reference/learn', { zip, place_id: placeId, lat: latLng?.lat(), lng: latLng?.lng() });
      } catch (e) {
        setBusy(false);
        return setError((e as Error).message);
      }
      setBusy(false);
      have = now.zips.find((z) => z.zip === zip) ?? null;
      if (have) {
        // it was on the map already, only never coloured: now it is, and nothing else changes
        await loadGeo();
        return setNotice(`${zip} is in ${nameOf(have.territory_id)}.`);
      }
    }
    const to = Number(tid);
    const z = zip;
    if (have && have.territory_id === to) {
      return act(() => dropZips([z]), `${z} removed from ${nameOf(to)}`, () => putZips([z], to));
    }
    if (have) {
      const from = have.territory_id;
      const ok = await confirmDialog(`${z} is in ${nameOf(from)}. A zip belongs to one territory, so adding it to ${nameOf(to)} takes it out of ${nameOf(from)}.`,
        { title: `Move ${z} to ${nameOf(to)}?`, confirmLabel: 'Move' });
      if (!ok) return;
      return act(() => putZips([z], to), `${z} moved to ${nameOf(to)}`, () => putZips([z], from));
    }
    return act(() => putZips([z], to), `${z} added to ${nameOf(to)}`, () => dropZips([z]));
  }, [act, dropZips, putZips, loadGeo]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- counties ----

  const putCounties = useCallback((counties: Partial<GeoCounty>[], territoryId: number) =>
    api('POST', `/v1/territory-maps/${mapId}/counties`, { counties, territory_id: territoryId }), [mapId]);
  const dropCounties = useCallback((counties: Partial<GeoCounty>[]) => api('POST', `/v1/territory-maps/${mapId}/counties/remove`, { counties }), [mapId]);

  const onCounty = useCallback(async (feature: G, latLng: G) => {
    const { geo: now, active: tid } = live.current;
    if (!now || !live.current.canEdit) return;
    if (!tid) return setNotice('Pick a territory in the list, then click the counties it covers.');
    const placeId: string = feature.placeId;
    let have = now.counties.find((c) => c.place_id === placeId) ?? null;
    let county = have ? { name: have.name, state: have.state, place_id: placeId } : null;
    if (!county) {
      setBusy(true);
      try {
        // the server asks Geocoding which county the clicked point is in, so the
        // county is named exactly as a lead's address will be
        const out = await api<{ county: { name: string; state: string } | null }>('GET', `/v1/territory-maps/county-at?lat=${latLng.lat()}&lng=${latLng.lng()}`);
        if (!out.county) throw new Error('Google did not name a county there.');
        county = { ...out.county, place_id: placeId };
      } catch (e) {
        setBusy(false);
        return setError((e as Error).message);
      }
      setBusy(false);
      const named = county;
      have = now.counties.find((c) => c.state === named.state && countyKey(c.name) === countyKey(named.name)) ?? null;
      if (have) {
        // on the map already (added by name), only never coloured: remember its outline
        try {
          await putCounties([named], have.territory_id);
          await loadGeo();
          setNotice(`${named.name}, ${named.state} is in ${nameOf(have.territory_id)}.`);
        } catch (e) {
          setError((e as Error).message);
        }
        return;
      }
    }
    const to = Number(tid);
    const row = { ...county, lat: latLng?.lat(), lng: latLng?.lng() };
    const label = `${county.name}, ${county.state}`;
    if (have && have.territory_id === to) {
      return act(() => dropCounties([row]), `${label} removed from ${nameOf(to)}`, () => putCounties([row], to));
    }
    if (have) {
      const from = have.territory_id;
      const ok = await confirmDialog(`${label} is in ${nameOf(from)}. A county belongs to one territory, so adding it to ${nameOf(to)} takes it out of ${nameOf(from)}.`,
        { title: `Move ${county.name} to ${nameOf(to)}?`, confirmLabel: 'Move' });
      if (!ok) return;
      return act(() => putCounties([row], to), `${label} moved to ${nameOf(to)}`, () => putCounties([row], from));
    }
    return act(() => putCounties([row], to), `${label} added to ${nameOf(to)}`, () => dropCounties([row]));
  }, [act, dropCounties, putCounties, loadGeo]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- the hover card: what is under the pointer, and what a click would do ----

  const showCard = useCallback((feature: G, e: G) => {
    const el = card.current, box = holder.current?.getBoundingClientRect();
    const now = live.current.geo;
    const dom: MouseEvent | undefined = e?.domEvent;
    if (!el || !box || !now || !dom || dragging.current) return;
    // zoomed out past where outlines are drawn, a zip or county in no territory
    // cannot be seen, so there is nothing to describe
    if (!drawn(feature)) return hideCard();
    hovering.current = { feature, e };
    const tid = live.current.active;
    setHoverId(feature.placeId ?? null);
    const zip = now.unit === 'zip' ? now.zips.find((z) => z.place_id === feature.placeId) : null;
    const county = now.unit === 'county' ? now.counties.find((c) => c.place_id === feature.placeId) : null;
    const held = zip ?? county;
    const t = held ? live.current.territories.find((x) => x.id === held.territory_id) : null;
    const what = now.unit === 'zip' ? 'zip' : 'county';
    const free = !held && now.unit === 'zip' ? zipName(feature, e?.latLng) : null;
    const title = zip ? [zip.zip, [zip.city, zip.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ') : county ? `${county.name}, ${county.state}`
      : free ? `Zip ${free}` : `This ${what} is not in a territory`;
    const where = t ? `${t.name}${t.owner ? `: leads go to ${t.owner}` : ': nobody gets its leads yet'}` : free ? 'Not in a territory' : '';
    const does = !live.current.canEdit ? ''
      : !tid ? 'Pick a territory in the list to change it'
        : held && String(held.territory_id) === tid ? `Click to remove it from ${nameOf(tid)}`
          : held ? `Click to move it to ${nameOf(tid)}` : `Click to add it to ${nameOf(tid)}`;
    (el.children[0] as HTMLElement).textContent = title;
    (el.children[1] as HTMLElement).textContent = where;
    (el.children[1] as HTMLElement).hidden = !where;
    (el.children[2] as HTMLElement).textContent = does;
    (el.children[2] as HTMLElement).hidden = !does;
    const x = dom.clientX - box.left, y = dom.clientY - box.top;
    el.style.left = `${Math.min(x + 14, box.width - 250)}px`;
    el.style.top = `${Math.min(y + 14, box.height - 90)}px`;
    el.hidden = false;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // The pointer is over the map but over no zip (or county): Google has none
  // there, for example in a national forest. Said only where outlines are drawn.
  function showNone(e: G) {
    const el = card.current, box = holder.current?.getBoundingClientRect();
    const now = live.current.geo, map = g.current?.map;
    const dom: MouseEvent | undefined = e?.domEvent;
    if (!el || !box || !now || !dom || !map || dragging.current) return;
    if ((map.getZoom() ?? 0) < (now.unit === 'zip' ? ZIP_ZOOM : COUNTY_ZOOM)) return hideCard();
    hovering.current = null;
    setHoverId(null);
    const what = now.unit === 'zip' ? 'zip code' : 'county';
    (el.children[0] as HTMLElement).textContent = `No ${what} here`;
    (el.children[1] as HTMLElement).textContent = `Google has no ${what} for this area, so there is nothing to add.`;
    (el.children[1] as HTMLElement).hidden = false;
    (el.children[2] as HTMLElement).hidden = true;
    const x = dom.clientX - box.left, y = dom.clientY - box.top;
    el.style.left = `${Math.min(x + 14, box.width - 250)}px`;
    el.style.top = `${Math.min(y + 14, box.height - 90)}px`;
    el.hidden = false;
  }

  function hideCard() {
    hovering.current = null;
    setHoverId(null);
    if (card.current) card.current.hidden = true;
  }

  // whether this zip or county is drawn at the current zoom: one in a territory
  // always is, any other only once outlines show
  function drawn(feature: G) {
    const now = live.current.geo, map = g.current?.map;
    if (!now || !map) return false;
    if ((now.unit === 'zip' ? now.zips : now.counties).some((x) => x.place_id === feature.placeId)) return true;
    return (map.getZoom() ?? 0) >= (now.unit === 'zip' ? ZIP_ZOOM : COUNTY_ZOOM);
  }

  // the zip under the pointer, for one in no territory. Google names it at
  // once, and the server names the zips around the pointer too, so moving to a
  // neighbour shows its number straight away. Names are remembered for the session.
  function zipName(feature: G, at: G): string | null {
    const placeId: string = feature.placeId;
    const known = zipNames.current.get(placeId);
    if (at) askAround(at.lat(), at.lng());
    if (known !== undefined) return known;
    if (!asking.current.has(placeId)) {
      // the CRM may know it already; if not Google names it, and the CRM keeps it for good
      asking.current.add(placeId);
      const ask = async (): Promise<string | null> => {
        const saved = await api<{ zip: string | null }>('GET', `/v1/zip-reference/place?place_id=${encodeURIComponent(placeId)}`).catch(() => ({ zip: null }));
        if (saved.zip) return saved.zip;
        const place = await feature.fetchPlace();
        const raw = typeof place?.displayName === 'string' ? place.displayName.trim().toUpperCase() : '';
        if (!/^[0-9A-Z][0-9A-Z -]{1,11}$/.test(raw)) return null;
        await api('POST', '/v1/zip-reference/learn', { zip: raw, place_id: placeId, lat: at?.lat(), lng: at?.lng() }).catch(() => undefined);
        return raw;
      };
      ask().then((zip) => named(placeId, zip), () => named(placeId, null)).finally(() => asking.current.delete(placeId));
    }
    return null;
  }

  // a name has arrived: keep it, and redraw the card if it is over that zip
  function named(placeId: string, name: string | null) {
    if (name || !zipNames.current.get(placeId)) zipNames.current.set(placeId, name);
    const h = hovering.current;
    if (h && h.feature.placeId === placeId) showCard(h.feature, h.e);
  }

  // the zips around a point: about 60 pixels apart at the current zoom, one
  // request at a time (the newest point waits), each patch of map asked once a
  // visit. The server keeps every answer, so Google is asked about a point only once.
  function askAround(lat: number, lng: number) {
    const n = nearby.current;
    const zoom = Math.round(g.current?.map.getZoom() ?? 0);
    if (n.off || zoom < ZIP_ZOOM) return;
    if (n.busy) { n.next = { lat, lng, zoom }; return; }
    const step = (60 * 360) / (256 * 2 ** zoom);
    const cell = `${zoom}:${Math.round(lat / step)}:${Math.round(lng / step)}`;
    if (asked.current.has(cell)) return;
    asked.current.add(cell);
    n.busy = true;
    api<{ zips: { zip: string; place_id: string }[] }>('GET', `/v1/territory-maps/zips-near?lat=${lat}&lng=${lng}&step=${step}`)
      .then((r) => { for (const z of r.zips) named(z.place_id, z.zip); })
      // no Google key, or Geocoding refused: stop asking; hovering still names the zip under the pointer
      .catch(() => { n.off = true; })
      .finally(() => {
        n.busy = false;
        const next = n.next;
        n.next = null;
        if (next) askAround(next.lat, next.lng);
      });
  }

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
      // only here to turn a pixel in the map box into a place, for the lasso
      const overlay = new google.maps.OverlayView();
      overlay.onAdd = () => undefined;
      overlay.draw = () => undefined;
      overlay.onRemove = () => undefined;
      overlay.setMap(map);
      g.current = { google, map, zipLayer, countyLayer, overlay, dots: [], loop: null, pin: null, fitted: false };
      map.addListener('zoom_changed', () => { setZoom(Math.floor(map.getZoom() ?? 4)); hideCard(); });
      // The boundary layer fires only over a zip or county. A map move with no
      // layer move close behind it is over neither, so the card says so instead
      // of still showing the last zip.
      let noneTimer: number | undefined;
      map.addListener('mousemove', (e: G) => {
        window.clearTimeout(noneTimer);
        noneTimer = window.setTimeout(() => {
          if (performance.now() - overFeature.current > 100) showNone(e);
        }, 80);
      });
      map.addListener('mouseout', () => window.clearTimeout(noneTimer));
      map.addListener('dragstart', () => { dragging.current = true; hideCard(); });
      map.addListener('dragend', () => { dragging.current = false; });
      const wire = (layer: G, mine: 'zip' | 'county', click: (f: G, at: G) => void) => {
        layer.addListener('click', (e: G) => {
          if (live.current.busy || live.current.geo?.unit !== mine || !e.features?.[0]) return;
          hideCard();
          // a zip or county too small to be drawn at this zoom is not clicked by accident
          if (!drawn(e.features[0])) return;
          click(e.features[0], e.latLng);
        });
        layer.addListener('mousemove', (e: G) => {
          if (live.current.geo?.unit !== mine) return;
          overFeature.current = performance.now();
          if (e.features?.[0]) showCard(e.features[0], e);
        });
      };
      wire(zipLayer, 'zip', (f, at) => void onZip(f, at));
      wire(countyLayer, 'county', (f, at) => void onCounty(f, at));
      google.maps.event.addListenerOnce(map, 'idle', () => {
        const need = unit === 'zip' ? zipLayer : countyLayer;
        if (!need.isAvailable) {
          setError(`This Map ID does not have the ${unit === 'zip' ? 'Postal code' : 'Administrative area level 2'} boundary layer switched on. Turn it on in its map style (Google Cloud > Map Styles > Boundaries).`);
        }
      });
      setVersion((v) => v + 1);
    }).catch((e) => setError((e as Error).message));
    return () => { gone = true; };
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // colours, dots and the first view, whenever the data, the picked territory or the zoom changes
  const zipLines = zoom >= ZIP_ZOOM, countyLines = zoom >= COUNTY_ZOOM;
  useEffect(() => {
    const x = g.current;
    if (!x || !geo) return;
    const held = new Map<string, number>();
    for (const z of geo.unit === 'zip' ? geo.zips : geo.counties) if (z.place_id) held.set(z.place_id, z.territory_id);
    const inLoop = new Set((caught?.zips ?? []).map((z) => z.place_id).filter(Boolean));
    // hovering, with a territory picked: the light version of its colour, so a
    // free or other territory's place previews being added, and one of its own previews being taken out
    const preview = canEdit && active && hoverId ? colorOf(Number(active)) : null;
    const style = (lines: boolean) => (o: G) => {
      const tid = held.get(o.feature.placeId);
      const picked = inLoop.has(o.feature.placeId);
      if (preview && o.feature.placeId === hoverId) {
        return { fillColor: preview, fillOpacity: 0.32, strokeColor: picked ? '#111827' : preview, strokeWeight: picked ? 2 : 1, strokeOpacity: 0.9 };
      }
      if (tid !== undefined) {
        const c = colorOf(tid);
        return { fillColor: c, fillOpacity: String(tid) === active ? 0.6 : 0.32, strokeColor: picked ? '#111827' : c, strokeWeight: picked ? 2 : 1, strokeOpacity: 0.9 };
      }
      if (picked) return { fillColor: '#111827', fillOpacity: 0.12, strokeColor: '#111827', strokeWeight: 2, strokeOpacity: 0.9 };
      if (!lines) return null;
      // counties are few and large, so their outlines can be drawn heavier than zips'
      return geo.unit === 'county'
        ? { fillColor: '#000000', fillOpacity: 0.01, strokeColor: '#374151', strokeWeight: 1.4, strokeOpacity: 0.85 }
        : { fillColor: '#000000', fillOpacity: 0.01, strokeColor: '#4b5563', strokeWeight: 0.8, strokeOpacity: 0.7 };
    };
    x.zipLayer.style = geo.unit === 'zip' ? style(zipLines) : null;
    x.countyLayer.style = geo.unit === 'county' ? style(countyLines) : null;

    // zips with no outline (often PO box zips) are not drawn: they still route leads
    for (const d of x.dots) d.setMap(null);
    x.dots = [];

    // frame what is on the map, once, when it first loads (never again as zips are added)
    if (!x.fitted) {
      x.fitted = true;
      const pts = [...geo.zips, ...geo.counties].filter((z) => z.lat !== null && z.lng !== null).map((z) => ({ lat: z.lat as number, lng: z.lng as number }));
      if (pts.length === 1) {
        x.map.setCenter(pts[0]);
        x.map.setZoom(geo.unit === 'zip' ? 11 : 7);
      } else if (pts.length > 1) {
        const bounds = new x.google.maps.LatLngBounds();
        for (const p of pts) bounds.extend(p);
        x.map.fitBounds(bounds, 48);
      }
    }
  }, [geo, active, version, territories, colorOf, caught, zipLines, countyLines, hoverId, canEdit]);

  // the loop the lasso drew, kept on the map while its zips are being decided on
  useEffect(() => {
    const x = g.current;
    if (!x) return;
    x.loop?.setMap(null);
    x.loop = caught
      ? new x.google.maps.Polygon({ map: x.map, paths: caught.ring, clickable: false, strokeColor: '#111827', strokeWeight: 2, strokeOpacity: 0.9, fillColor: '#111827', fillOpacity: 0.05 })
      : null;
  }, [caught, version]);

  // the pin from "Try a zip or address"
  useEffect(() => {
    const x = g.current;
    if (!x) return;
    x.pin?.setMap(null);
    x.pin = null;
    if (!pin) return;
    x.pin = new x.google.maps.Marker({ map: x.map, position: pin, clickable: false, zIndex: 10 });
    x.map.panTo(pin);
    const z = x.map.getZoom() ?? 4;
    if (unit === 'zip' ? z < 9 || z > 14 : z < 6 || z > 11) x.map.setZoom(unit === 'zip' ? 11 : 8);
  }, [pin?.lat, pin?.lng, version]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- the lasso ----

  const stopLasso = useCallback(() => { setLasso(false); setTrail([]); setCaught(null); }, []);
  useEffect(() => { if (!canEdit) stopLasso(); }, [canEdit, stopLasso]);
  useEffect(() => {
    if (!lasso) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') stopLasso(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lasso, stopLasso]);
  useEffect(() => { if (unit !== 'zip') stopLasso(); }, [unit, stopLasso]);

  const at = (e: React.PointerEvent) => {
    const box = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  const lassoDown = (e: React.PointerEvent) => {
    if (busy) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the loop still draws while the pointer stays over the map */ }
    setCaught(null);
    setTrail([at(e)]);
  };
  const lassoMove = (e: React.PointerEvent) => {
    if (!trail.length || caught) return;
    const p = at(e), last = trail[trail.length - 1];
    if (Math.hypot(p.x - last.x, p.y - last.y) >= 5) setTrail([...trail, p]);
  };
  const lassoUp = async () => {
    const x = g.current;
    const pts = trail;
    setTrail([]);
    if (!x || pts.length < 3 || caught) return;
    const projection = x.overlay.getProjection();
    if (!projection) return;
    // at most some 300 corners, however long the drag was
    const step = Math.max(1, Math.ceil(pts.length / 300));
    const ring = pts.filter((_, i) => i % step === 0).map((p) => {
      const ll = projection.fromContainerPixelToLatLng(new x.google.maps.Point(p.x, p.y));
      return { lat: ll.lat() as number, lng: ll.lng() as number };
    });
    if (ring.length < 3) return;
    setBusy(true);
    setError(null);
    try {
      const out = await api<{ zips: LassoZip[]; zip_points: number }>('POST', `/v1/territory-maps/${mapId}/within`,
        { geojson: { type: 'Polygon', coordinates: [[...ring, ring[0]].map((p) => [p.lng, p.lat])] } });
      setCaught({ zips: out.zips, zipPoints: out.zip_points, ring });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const to = active ? Number(active) : null;
  const free = caught?.zips.filter((z) => z.territory_id === null) ?? [];
  const mine = caught?.zips.filter((z) => z.territory_id !== null && z.territory_id === to) ?? [];
  const others = caught?.zips.filter((z) => z.territory_id !== null && z.territory_id !== to) ?? [];
  const heldIds = [...new Set([...mine, ...others].map((z) => z.territory_id))];
  const fromWhere = heldIds.length === 1 ? nameOf(heldIds[0]) : `${heldIds.length.toLocaleString()} territories`;
  const otherNames = [...new Set(others.map((z) => z.territory_id))].map((id) => `${others.filter((z) => z.territory_id === id).length.toLocaleString()} in ${nameOf(id)}`);

  async function addCaught(list: LassoZip[]) {
    if (to === null || !list.length) return;
    const before = list.map((z) => ({ zip: z.zip, territory_id: z.territory_id }));
    stopLasso();
    await act(() => putZips(list.map((z) => z.zip), to), `${plural(list.length, 'zip')} added to ${nameOf(to)}`, () => restoreZips(before));
  }
  async function removeCaught() {
    const list = [...mine, ...others];
    const before = list.map((z) => ({ zip: z.zip, territory_id: z.territory_id }));
    stopLasso();
    await act(() => dropZips(list.map((z) => z.zip)), `${plural(list.length, 'zip')} removed from ${fromWhere}`, () => restoreZips(before));
  }

  // Google's outline for each zip that has none yet, a batch at a time
  // Outlines: a zip added by the lasso or an import has a point but not yet
  // Google's id for its outline, so it shows as a dot. The map asks Geocoding
  // for those by itself, a batch at a time, and fills the shapes in as they
  // come. It never blocks the map; after an error it waits for a click.
  const drawing = useRef(false);
  const findOutlines = useCallback(async () => {
    if (drawing.current) return;
    drawing.current = true;
    setOutlineError(null);
    try {
      for (let i = 0; i < 500; i++) {
        const out = await api<{ located: number; unknown: string[]; remaining: number }>('POST', `/v1/territory-maps/${mapId}/locate`, {});
        setFinding(out.remaining);
        await loadGeo();
        if (!out.remaining) break;
        if (out.located + out.unknown.length === 0) throw new Error('the lookup stopped before it finished.');
      }
    } catch (e) {
      setOutlineError((e as Error).message);
    } finally {
      setFinding(null);
      drawing.current = false;
    }
  }, [mapId, loadGeo]);
  const toLocate = geo?.to_locate ?? 0;
  const canLocate = allowed && unit === 'zip' && !!config?.geocoding;
  useEffect(() => {
    if (canLocate && toLocate > 0 && !outlineError) void findOutlines();
  }, [canLocate, toLocate, outlineError, findOutlines]);

  if (!config && !error) return <Loading />;
  if (config && !ready) {
    return (
      <EmptyState icon={<MapPinned size={18} />} title="The map is not set up yet" action={<Link className="btn primary" to="/settings/address-autocomplete">Open Settings &gt; Google Maps</Link>}>
        The map needs a Google Maps browser key and a Map ID. Territories work without it: switch to List to add {unit === 'zip' ? 'zips' : 'counties'} by hand.
      </EmptyState>
    );
  }

  const what = unit === 'zip' ? 'zip' : 'county';
  const many = unit === 'zip' ? 'zips' : 'counties';
  const activeName = active ? nameOf(active) : null;
  const tooFar = unit === 'zip' ? !zipLines : !countyLines;
  const hint = notice
    ?? (allowed && !fine ? `Changing the map needs a mouse or trackpad. Switch to List to add ${many} by hand.`
      : !canEdit ? `Each colour is a territory. Hover a ${what} to see who gets its leads.`
      : lasso ? 'Drag a loop around an area to pick every zip inside it. Press Esc to stop.'
        : !activeName ? `Pick a territory in the list, then click the ${many} it covers.`
          : `Click a ${what} to add it to ${activeName}. Click one it already has to remove it.${tooFar ? ` Zoom in to see ${what} outlines.` : ''}`);

  return (
    <div className="terr-map">
      {error && <div className="error">{error}</div>}
      <div className="terr-map-bar">
        <p className="terr-hint" aria-live="polite">{hint}</p>
        {canEdit && unit === 'zip' && (
          <button className="btn" type="button" aria-pressed={lasso} disabled={busy} onClick={() => (lasso ? stopLasso() : (setNotice(null), setLasso(true)))}
            title="Pick every zip inside a loop you draw">
            <Lasso size={14} /> {lasso ? 'Stop lasso' : 'Lasso'}
          </button>
        )}
      </div>

      {caught && (
        <div className="terr-caught" role="group" aria-label="Zips in the loop">
          {caught.zips.length === 0 ? (
            <p>
              {caught.zipPoints === 0
                ? 'The CRM has no zip data yet, so the lasso has nothing to pick from. Upload a zip table under Settings > Zip data. Clicking zips one at a time works without it.'
                : 'The CRM knows no zips inside that loop. Its zip data may not cover this area (Settings > Zip data), or the loop is too small.'}
            </p>
          ) : (
            <p>
              <strong>{plural(caught.zips.length, 'zip')} in the loop.</strong>{' '}
              {[free.length ? `${free.length.toLocaleString()} not in a territory` : '', ...otherNames, mine.length && activeName ? `${mine.length.toLocaleString()} already in ${activeName}` : '']
                .filter(Boolean).join(', ')}.
              {!activeName && ' Pick a territory in the list to add them to.'}
            </p>
          )}
          <div className="terr-caught-actions">
            {activeName && free.length + others.length > 0 && (
              <button className="btn primary" type="button" disabled={busy} onClick={() => addCaught([...free, ...others])}>
                {others.length ? `Add all ${(free.length + others.length).toLocaleString()} to ${activeName}` : `Add ${free.length.toLocaleString()} to ${activeName}`}
              </button>
            )}
            {activeName && others.length > 0 && free.length > 0 && (
              <button className="btn" type="button" disabled={busy} onClick={() => addCaught(free)} title="Leaves the zips other territories hold where they are">
                Add only the {free.length.toLocaleString()} free
              </button>
            )}
            {mine.length + others.length > 0 && (
              <button className="btn ghost danger-text" type="button" disabled={busy} onClick={removeCaught}>
                Remove {(mine.length + others.length).toLocaleString()} from {fromWhere}
              </button>
            )}
            <button className="btn" type="button" onClick={() => setCaught(null)}>{caught.zips.length ? 'Cancel' : 'Draw again'}</button>
          </div>
        </div>
      )}

      <div className="terr-map-box" onMouseLeave={hideCard}>
        <div ref={holder} className="terr-map-canvas" />
        <div ref={card} className="terr-hover" hidden><strong /><span /><em /></div>
        {lasso && !caught && (
          <div className="terr-lasso" onPointerDown={lassoDown} onPointerMove={lassoMove} onPointerUp={() => void lassoUp()} onPointerCancel={() => setTrail([])}>
            {trail.length > 1 && (
              <svg aria-hidden><polygon points={trail.map((p) => `${p.x},${p.y}`).join(' ')} /></svg>
            )}
          </div>
        )}
      </div>

      {unit === 'zip' && finding !== null && (
        <p className="terr-foot muted small" aria-live="polite">Drawing zip outlines, {finding.toLocaleString()} left.</p>
      )}
    </div>
  );
}
