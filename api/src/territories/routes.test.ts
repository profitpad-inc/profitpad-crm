import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import { pool } from '../db.js';
import { ApiError } from '../errors.js';
import { territoryRoutes } from './routes.js';

// A triangle with extra positions along its base, including the closing position.
const ring = (size: number, x = 0) => [
  ...Array.from({ length: size - 2 }, (_, i) => [x + i / (size - 3), 0]),
  [x, 1], [x, 0]
];

test('the lasso rejects oversized work and preserves complete results for a supported loop', async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  app.addHook('onRequest', async (req) => {
    req.principal = { keyId: null, name: 'reader', actor: 'user:0000000001', userId: '0000000001', permissions: null, scopes: new Set(['read']) };
  });
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) return reply.code(err.status).send({ message: err.message, details: err.details });
    return reply.send(err);
  });
  await app.register(territoryRoutes);

  const zip = { zip: '12345', lat: 0.2, lng: 0.2, territory_id: '7', place_id: null, city: null, state: null };
  let overflow = false;
  let candidateQueries = 0;
  t.mock.method(pool, 'query', async (sql: string, params: unknown[]) => {
    if (sql.includes('from auth.territory_maps')) return { rows: [{ id: '1', unit: 'zip' }] };
    if (/from auth\.territor(?:ies|y_routes)/.test(sql)) return { rows: [] };
    if (sql.includes('from auth.zip_reference r')) {
      candidateQueries++;
      assert.match(sql, /order by r\.zip limit \$6/);
      assert.deepEqual(params, ['1', 0, 1, 0, 1, 19934]);
      if (overflow) {
        const sentinel = { get lng(): number { return assert.fail('overflow must be rejected before testing any point'); } };
        return { rows: Array(19934).fill(sentinel) };
      }
      return { rows: [zip, { ...zip, zip: '12346', lat: 0.8, lng: 0.8 }] };
    }
    if (sql.includes('count(*)') && !overflow) return { rows: [{ points: 2 }] };
    assert.fail(`unexpected query: ${sql}`);
  });

  const within = (geojson: object) => app.inject({ method: 'POST', url: '/v1/territory-maps/1/within', payload: { geojson } });
  const oversized = await within({ type: 'MultiPolygon', coordinates: [[ring(151)], [ring(151, 2)]] });
  assert.equal(oversized.statusCode, 400, oversized.body);
  assert.match(oversized.json().message, /too many points/);
  assert.equal(candidateQueries, 0);

  const loop = { type: 'Polygon', coordinates: [ring(301)] };
  const accepted = await within(loop);
  assert.equal(accepted.statusCode, 200, accepted.body);
  assert.deepEqual(accepted.json(), { zips: [{ ...zip, territory_id: 7 }], zip_points: 2 });

  overflow = true;
  const rejected = await within(loop);
  assert.equal(rejected.statusCode, 400, rejected.body);
  assert.match(rejected.json().message, /covers too many ZIP points/);
  assert.equal(candidateQueries, 2);
});
