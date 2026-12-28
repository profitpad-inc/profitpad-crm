import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { Readable } from 'node:stream';
import { after, test } from 'node:test';
import { pool } from '../db.js';
import { executeRun, type RunRow } from './runtime.js';
import { stopSandboxes } from './sandbox.js';

after(() => stopSandboxes());

test('a redirect only goes to a host the automation has a fetch scope for', async (t) => {
  let scopes = ['fetch:example.org'];
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('from crm.pc_0065')) return { rows: [{ id: 'automation', key: 'test' }] };
    if (sql.includes('from ui.automation_versions')) {
      return { rows: [{ source: "import { fetch } from '@pcrm/automation'; export default async function run() { return (await fetch('https://example.org/')).status; }", config: { scopes } }] };
    }
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from crm.pc_0000 where user_type')) return { rows: [{ id: 'automation-user' }] };
    if (sql.includes('max(seq)')) return { rows: [{ seq: 0 }] };
    return { rows: [] };
  });
  const asked: string[] = [];
  t.mock.method(https, 'request', ((url: URL, _o: unknown, cb: (res: unknown) => void) => {
    asked.push(url.host);
    const redirect = url.host === 'example.org';
    const req = Object.assign(new EventEmitter(), {
      write: () => true, destroy: () => undefined,
      end: () => setImmediate(() => cb(Object.assign(Readable.from([Buffer.from('ok')]), {
        statusCode: redirect ? 302 : 200, headers: redirect ? { location: 'https://other.example.net/x' } : {}
      })))
    });
    return req;
  }) as never);
  const run: RunRow = {
    id: '1', automation_id: 'automation', version_id: '1', draft: false, dry_run: false,
    trigger: 'manual', trigger_detail: {}, object_type_id: null, record_id: null, acts_as: 'automation',
    person_scopes: null, child_history_scopes: [], started_by: null, status: 'running', attempt: 1, chain_depth: 0, parent_run_id: null,
    enrollment_id: null, input: null, state: {}, created_at: new Date(), lease: null, database_lost: 0
  };
  const refused = (await executeRun(run)).outcome;
  assert.equal(refused.status, 'failed');
  assert.match((refused as { error: string }).error, /redirected to https:\/\/other\.example\.net.*fetch:other\.example\.net/);
  assert.deepEqual(asked, ['example.org']);
  scopes = ['fetch:example.org', 'fetch:other.example.net'];
  assert.deepEqual((await executeRun(run)).outcome, { status: 'succeeded', output: 200 });
});
