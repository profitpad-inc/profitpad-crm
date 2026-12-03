// Region builder: turns the counties and drawn shapes a territory is made of
// into zips (migration 0194). Pure: the caller loads what is known about each
// zip (auth.zip_reference) and saves the rows this returns.
//
// A zip is in a county by its county code, and in a shape when its centre
// point is inside the polygon. A zip listed by hand (manual) wins over a
// shape, and a shape over a county. A zip that two territories claim at the
// same level is a conflict: it is given to neither and reported.

export type Position = [number, number]; // [lng, lat], as GeoJSON
export type Geometry =
  | { type: 'Polygon'; coordinates: Position[][] }
  | { type: 'MultiPolygon'; coordinates: Position[][][] };

export interface ZipPoint {
  zip: string;
  lat: number | null;
  lng: number | null;
  countyFips: string | null;
}

export interface TerritoryParts {
  id: number;
  counties: string[];
  shapes: Geometry[];
}

export interface Compiled {
  rows: { zip: string; territoryId: number; source: 'shape' | 'county' }[];
  conflicts: { zip: string; territories: number[]; source: 'shape' | 'county' }[];
}

function inRing(lng: number, lat: number, ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// inside the outer ring and outside every hole
const inPolygon = (lng: number, lat: number, rings: Position[][]) =>
  rings.length > 0 && inRing(lng, lat, rings[0]) && !rings.slice(1).some((hole) => inRing(lng, lat, hole));

export function pointInGeometry(lng: number, lat: number, g: Geometry): boolean {
  return g.type === 'Polygon' ? inPolygon(lng, lat, g.coordinates) : g.coordinates.some((rings) => inPolygon(lng, lat, rings));
}

const isPosition = (p: unknown): p is Position =>
  Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number' && typeof p[1] === 'number'
  && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;
const isRing = (r: unknown) => Array.isArray(r) && r.length >= 4 && r.every(isPosition);
const isRings = (rs: unknown) => Array.isArray(rs) && rs.length >= 1 && rs.every(isRing);

// A drawn shape as it is stored, or null when it is not a usable polygon.
export function readGeometry(raw: unknown): Geometry | null {
  if (!raw || typeof raw !== 'object') return null;
  const g = raw as { type?: unknown; coordinates?: unknown };
  if (g.type === 'Polygon' && isRings(g.coordinates)) return { type: 'Polygon', coordinates: g.coordinates as Position[][] };
  if (g.type === 'MultiPolygon' && Array.isArray(g.coordinates) && g.coordinates.length >= 1 && g.coordinates.every(isRings)) {
    return { type: 'MultiPolygon', coordinates: g.coordinates as Position[][][] };
  }
  return null;
}

export function compile(territories: TerritoryParts[], zips: ZipPoint[], manual: Set<string>): Compiled {
  const out: Compiled = { rows: [], conflicts: [] };
  const byCounty = new Map<string, number[]>();
  for (const t of territories) {
    for (const c of t.counties) byCounty.set(c, [...(byCounty.get(c) ?? []), t.id]);
  }
  for (const z of zips) {
    if (manual.has(z.zip)) continue;
    let claims: number[] = [];
    let source: 'shape' | 'county' = 'shape';
    if (z.lat !== null && z.lng !== null) {
      claims = territories.filter((t) => t.shapes.some((s) => pointInGeometry(z.lng!, z.lat!, s))).map((t) => t.id);
    }
    if (!claims.length && z.countyFips) {
      claims = byCounty.get(z.countyFips) ?? [];
      source = 'county';
    }
    if (claims.length === 1) out.rows.push({ zip: z.zip, territoryId: claims[0], source });
    else if (claims.length > 1) out.conflicts.push({ zip: z.zip, territories: claims, source });
  }
  return out;
}
