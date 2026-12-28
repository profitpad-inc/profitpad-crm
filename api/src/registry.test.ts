import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pool } from './db.js';
import { getRegistry, onlyReads, readingRequest } from './registry.js';

test('a request that only reads asks for the schema version once, others every time', async (t) => {
  let versions = 0;
  let reads = 0;
  let v = 'registry-test-1';
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('from meta.schema_changes')) { versions++; return { rows: [{ v }] }; }
    if (sql.includes('from meta.pc_0001 o')) { reads++; await new Promise((r) => setTimeout(r, 10)); }
    return { rows: [] };
  });
  const inRequest = (readsOnly: boolean, work: (end: () => void) => Promise<void>) => new Promise<void>((resolve, reject) => {
    let end = () => {};
    end = readingRequest(readsOnly, () => { setTimeout(() => work(() => end()).then(resolve, reject), 0); });
  });

  // many at once after a schema change: read once
  await Promise.all(Array.from({ length: 5 }, () => getRegistry()));
  assert.equal(reads, 1);

  versions = 0;
  await inRequest(true, async (end) => {
    const first = await getRegistry();
    v = 'registry-test-2';
    const [a, b] = await Promise.all([getRegistry(), getRegistry()]);
    assert.equal(a, first);
    assert.equal(b, first);
    assert.equal(versions, 1);
    // work it leaves running after its answer sees changes again
    end();
    assert.equal((await getRegistry()).version, 'registry-test-2');
  });
  // the next request sees the change
  await inRequest(true, async () => assert.equal((await getRegistry()).version, 'registry-test-2'));

  await inRequest(false, async () => {
    versions = 0;
    await getRegistry();
    v = 'registry-test-3';
    assert.equal((await getRegistry()).version, 'registry-test-3');
    assert.equal(versions, 2);
  });
  // a write inside a request that only reads (an automation calling the API) is on its own
  await inRequest(true, async () => {
    await getRegistry();
    v = 'registry-test-4';
    await inRequest(false, async () => assert.equal((await getRegistry()).version, 'registry-test-4'));
  });
});

test('which requests only read', () => {
  for (const [method, route] of [['GET', '/v1/me'], ['QUERY', '/v1/objects/:object/search'], ['POST', '/v1/objects/:object/search'], ['POST', '/v1/views/:slug/queries/:name']]) {
    assert.equal(onlyReads(method!, route), true, `${method} ${route}`);
  }
  for (const [method, route] of [['POST', '/v1/schema/:object/properties'], ['PATCH', '/v1/objects/:object/:id'], ['POST', '/mcp'], ['DELETE', '/v1/objects/:object/:id'], ['POST', undefined]]) {
    assert.equal(onlyReads(method!, route), false, `${method} ${route}`);
  }
});
