import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { pool } from '../db.js';
import { seal } from '../secret-box.js';
import { executeRun, type RunRow } from './runtime.js';
import { stopSandboxes } from './sandbox.js';

after(() => stopSandboxes());

test('automation fetch and webhook post take HTTP authority from the URL', async (t) => {
  const originalKey = process.env.MASTER_ENCRYPTION_KEY;
  process.env.MASTER_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString('base64');
  t.after(() => {
    if (originalKey === undefined) delete process.env.MASTER_ENCRYPTION_KEY;
    else process.env.MASTER_ENCRYPTION_KEY = originalKey;
  });
  const mockSecret = seal('test token');
  const mockWebhook = seal('https://example.org/test-webhook');
  let source = '';
  t.mock.method(pool, 'query', async (sql: string, args?: unknown[]) => {
    if (sql.includes('from crm.pc_0065')) return { rows: [{ id: 'automation', key: 'test' }] };
    if (sql.includes('from ui.automation_versions')) {
      return { rows: [{ source, config: { scopes: ['fetch:example.org', 'connection:token', 'connection:hook', 'connection:custom'] } }] };
    }
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from crm.pc_0000 where user_type')) return { rows: [{ id: 'automation-user' }] };
    if (sql.includes('max(seq)')) return { rows: [{ seq: 0 }] };
    if (sql.includes('from auth.automation_connections')) {
      const config = args?.[0] === 'hook' ? { type: 'webhook_url', settings: {}, secret: mockWebhook }
        : args?.[0] === 'custom' ? { type: 'header', settings: { header_name: 'HoSt' }, secret: mockSecret }
        : { type: 'bearer', settings: {}, secret: mockSecret };
      return { rows: [{ name: args?.[0], allowed_hosts: ['example.org'], ...config }] };
    }
    if (sql.includes('from auth.outbound_domains')) return { rows: [{ domain: 'example.org' }] };
    return { rows: [] };
  });
  // Stop at the transport boundary; no outbound traffic or real secrets.
  const request = t.mock.method(https, 'request', (_url: URL, _options: https.RequestOptions) => {
    throw new Error('request observed');
  });
  const run: RunRow = {
    id: '1', automation_id: 'automation', version_id: '1', draft: false, dry_run: false,
    trigger: 'manual', trigger_detail: {}, object_type_id: null, record_id: null, acts_as: 'automation',
    person_scopes: null, child_history_scopes: [], started_by: null, status: 'running', attempt: 1, chain_depth: 0, parent_run_id: null,
    enrollment_id: null, input: null, state: {}, created_at: new Date(), lease: null, database_lost: 0
  };
  const invoke = async (expression: string, error: RegExp) => {
    source = `import { connection, fetch, step } from '@pcrm/automation';
      export default async function run() { return step('Request', async () => ${expression}); }`;
    const { outcome } = await executeRun(run);
    assert.equal(outcome.status, 'failed');
    assert.match(outcome.error, error);
  };
  await invoke("fetch('https://example.org/', { headers: { host: 'other.org' } })", /another Host header/);
  await invoke("connection('token').fetch('https://example.org/', { headers: { HoSt: 'other.org' } })", /another Host header/);
  await invoke("connection('hook').post({}, { headers: { HOST: 'other.org' } })", /another Host header/);
  await invoke("connection('custom').fetch('https://example.org/')", /cannot use Host as its secret header/);
  assert.equal(request.mock.callCount(), 0);

  await invoke("connection('token').fetch('https://example.org:8443/', { headers: { Host: 'example.org:8443', 'X-Request-ID': 'test' } })", /request observed/);
  assert.equal(request.mock.callCount(), 1);
  const [url, options] = request.mock.calls[0].arguments;
  assert.ok(url instanceof URL);
  assert.equal(url.host, 'example.org:8443');
  assert.deepEqual(options.headers, { 'accept-encoding': 'gzip, deflate, br', 'x-request-id': 'test', authorization: 'Bearer test token' });
});
