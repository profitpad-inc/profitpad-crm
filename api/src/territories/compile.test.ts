import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile, pointInGeometry, readGeometry, type Geometry, type ZipPoint } from './compile.js';

// Run with: npm test (tsx --test)

const square = (x: number, y: number, size = 1): Geometry => ({
  type: 'Polygon', coordinates: [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]]
});
const withHole: Geometry = {
  type: 'Polygon',
  coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]]
};

test('point in polygon: inside, outside and holes', () => {
  assert.equal(pointInGeometry(0.5, 0.5, square(0, 0)), true);
  assert.equal(pointInGeometry(1.5, 0.5, square(0, 0)), false);
  assert.equal(pointInGeometry(1, 1, withHole), true);
  assert.equal(pointInGeometry(5, 5, withHole), false);
});

test('point in polygon: any part of a multipolygon', () => {
  const two: Geometry = { type: 'MultiPolygon', coordinates: [square(0, 0).coordinates as never, square(5, 5).coordinates as never] };
  assert.equal(pointInGeometry(5.5, 5.5, two), true);
  assert.equal(pointInGeometry(3, 3, two), false);
});

test('shape: only closed polygons with real coordinates are read', () => {
  assert.ok(readGeometry(square(0, 0)));
  assert.equal(readGeometry({ type: 'Point', coordinates: [0, 0] }), null);
  assert.equal(readGeometry({ type: 'Polygon', coordinates: [[[0, 0], [1, 1]]] }), null);
  assert.equal(readGeometry({ type: 'Polygon', coordinates: [[[0, 0], [500, 0], [1, 1], [0, 0]]] }), null);
  assert.equal(readGeometry(null), null);
});

const zip = (z: string, lng: number | null, lat: number | null, countyFips: string | null = null): ZipPoint => ({ zip: z, lat, lng, countyFips });

test('compile: a zip is in the shape its centre is inside', () => {
  const r = compile([{ id: 1, counties: [], shapes: [square(0, 0)] }, { id: 2, counties: [], shapes: [square(5, 5)] }],
    [zip('00001', 0.5, 0.5), zip('00002', 5.5, 5.5), zip('00003', 3, 3)], new Set());
  assert.deepEqual(r.rows, [{ zip: '00001', territoryId: 1, source: 'shape' }, { zip: '00002', territoryId: 2, source: 'shape' }]);
  assert.deepEqual(r.conflicts, []);
});

test('compile: a zip is in a county by its county code', () => {
  const r = compile([{ id: 1, counties: ['06001'], shapes: [] }], [zip('94601', null, null, '06001'), zip('94110', null, null, '06075')], new Set());
  assert.deepEqual(r.rows, [{ zip: '94601', territoryId: 1, source: 'county' }]);
});

test('compile: a shape wins over a county', () => {
  const r = compile([{ id: 1, counties: ['06001'], shapes: [] }, { id: 2, counties: [], shapes: [square(0, 0)] }],
    [zip('94601', 0.5, 0.5, '06001')], new Set());
  assert.deepEqual(r.rows, [{ zip: '94601', territoryId: 2, source: 'shape' }]);
});

test('compile: zips listed by hand are left alone', () => {
  const r = compile([{ id: 1, counties: ['06001'], shapes: [square(0, 0)] }], [zip('94601', 0.5, 0.5, '06001')], new Set(['94601']));
  assert.deepEqual(r.rows, []);
});

test('compile: two territories claiming a zip is a conflict, given to neither', () => {
  const shapes = compile([{ id: 1, counties: [], shapes: [square(0, 0, 2)] }, { id: 2, counties: [], shapes: [square(1, 1, 2)] }],
    [zip('00001', 1.5, 1.5)], new Set());
  assert.deepEqual(shapes.rows, []);
  assert.deepEqual(shapes.conflicts, [{ zip: '00001', territories: [1, 2], source: 'shape' }]);
  const counties = compile([{ id: 1, counties: ['06001'], shapes: [] }, { id: 2, counties: ['06001'], shapes: [] }],
    [zip('94601', null, null, '06001')], new Set());
  assert.deepEqual(counties.conflicts, [{ zip: '94601', territories: [1, 2], source: 'county' }]);
});

test('compile: a zip with no point and no county is in nothing', () => {
  assert.deepEqual(compile([{ id: 1, counties: ['06001'], shapes: [square(0, 0)] }], [zip('99999', null, null)], new Set()), { rows: [], conflicts: [] });
});
