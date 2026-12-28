import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startBulkJobWorker } from './bulk-jobs.js';
import { pool } from './db.js';
import { BULK_MAX } from './records.js';

for (const scenario of ['inactive', 'demoted between chunks', 'demoted during retries', 'restricted key', 'revoked key', 'reduced key'] as const) {
  test(`bulk worker stops pending writes: ${scenario}`, async (t) => {
    const job = {
      id: '1', object_type_id: 'pc_0003', status: 'running', user_id: 'starter',
      action: scenario === 'inactive' ? 'update' : 'permanently_delete',
      scopes: scenario === 'restricted key' ? ['read', 'write'] : ['admin'],
      key_id: scenario === 'revoked key' || scenario === 'reduced key' ? 7 : null,
      changes: { properties: { name: 'New name' } }, done: 0, skipped: 0, last_id: null, errors: []
    };
    const firstCount = scenario === 'demoted during retries' ? 2 : BULK_MAX;
    const first = Array.from({ length: firstCount }, (_, i) => ({ record_id: String(i).padStart(4, '0') }));
    const deleted: string[] = [];
    const progress: unknown[][] = [];
    const finished: unknown[][] = [];
    const workerErrors: string[] = [];
    let tick!: () => Promise<void>;
    t.mock.method(globalThis, 'setInterval', (fn: typeof tick) => { tick = fn; });
    t.mock.method(pool, 'query', async (sql: string, args: unknown[] = []) => {
      if (sql.includes('from meta.bulk_jobs where status in')) return { rows: [job] };
      if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
      if (sql.includes('from meta.pc_0001 o')) return { rows: [{ api_name: 'companies', object_type_id: job.object_type_id, associates_with: [] }] };
      if (sql.startsWith('select 1 from crm.pc_0000 u')) {
        assert.deepEqual(args, [job.user_id]);
        assert.match(sql, /record_status = 'active'.*deactivated.*automation/);
        return { rows: scenario === 'inactive' ? [] : [{}] };
      }
      if (/from (meta\.(pc_0002|pc_0003|option_list_members)|crm\.pc_0000)\b/.test(sql)) return { rows: [] };
      if (sql.includes('from auth.api_keys')) {
        assert.deepEqual(args, [7]);
        assert.match(sql, /revoked_at is null.*expires_at/);
        return { rows: scenario === 'revoked key' ? [] : [{ scopes: ['read', 'write'] }] };
      }
      if (sql.includes('from auth.roles r')) return { rows: [deleted.length === 0 ? { roles: [{ is_admin: true }], rest: null } : { roles: [], rest: { objects: [], defaults: [], properties: [], team_users: null, rules: [] } }] };
      if (sql.startsWith('select status from meta.bulk_jobs')) return { rows: [{ status: 'running' }] };
      if (sql.startsWith('select record_id from meta.bulk_job_items')) {
        return { rows: args[1] === '' ? first : [{ record_id: 'remaining' }] };
      }
      if (sql.startsWith('update meta.bulk_jobs set last_id')) { progress.push(args); return {}; }
      if (sql.startsWith('update meta.bulk_jobs set status')) { finished.push(args); return {}; }
      if (sql.startsWith('delete from meta.bulk_job_items')) return {};
      assert.fail(`Unexpected query: ${sql}`);
    });
    t.mock.method(pool, 'connect', async () => ({
      release() {},
      async query(sql: string, args: [string[]] | [string, string]) {
        if (sql.includes('pg_try_advisory_lock')) return { rows: [{ ok: true }] };
        if (sql.includes('pg_advisory_unlock')) return {};
        assert.ok(scenario.startsWith('demoted'), 'unauthorized job started a write transaction');
        if (/^(begin|commit|rollback|select set_config)/.test(sql)) return {};
        if (sql.startsWith('select count(*)')) {
          const ids = args[0] as string[];
          return { rows: [{ n: scenario === 'demoted during retries' && ids.length > 1 ? 1 : ids.length }] };
        }
        if (sql.startsWith('select meta.delete_record')) { deleted.push(args[1]!); return {}; }
        assert.fail(`Unexpected transaction query: ${sql}`);
      }
    }));

    startBulkJobWorker({ error: (_details, message) => workerErrors.push(message) });
    await tick();

    const expected = scenario === 'demoted between chunks' ? first : scenario === 'demoted during retries' ? first.slice(0, 1) : [];
    assert.deepEqual(deleted, expected.map((r) => r.record_id));
    assert.deepEqual(progress, expected.length ? [[job.id, expected.at(-1)!.record_id, expected.length, 0, '[]']] : []);
    assert.deepEqual(workerErrors, ['bulk job failed']);
    assert.equal(finished.length, 1);
    assert.deepEqual(finished[0].slice(0, 2), [job.id, 'failed']);
    assert.match(String(finished[0][2]), scenario === 'inactive' ? /can no longer act/ : scenario === 'revoked key' ? /was revoked/ : /needs the "admin" scope/);
  });
}
