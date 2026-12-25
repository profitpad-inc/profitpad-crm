import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../db.js';
import { syncTriggers } from './engine.js';

// Publishing needs the read scope of a trigger's object (access.ts); one
// published before that keeps running until its next publish.
test('a live automation without the read scope of its trigger object keeps its triggers', async (t) => {
  const done: string[] = [];
  const answer = async (sql: string, args: unknown[] = []) => {
    if (sql.includes('from crm.pc_0065')) {
      const config = { scopes: ['tasks:create'], triggers: [{ type: 'record', object: 'deals', events: ['created'] }, { type: 'criteria', object: 'deals', filter_groups: [], check_every_minutes: 15 }] };
      return { rows: [{ id: 'a', key: 'a', name: 'A', config: JSON.stringify(config) }] };
    }
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) return { rows: [{ api_name: 'deals', object_type_id: 'pc_0012', associates_with: [] }] };
    if (sql.startsWith('insert into auth.')) done.push(`${sql.split(' ')[2]} ${args[0]} ${args[1]}`);
    return { rows: [] };
  };
  t.mock.method(pool, 'query', answer);
  t.mock.method(pool, 'connect', async () => ({ query: answer, release: () => undefined }));
  await syncTriggers();
  assert.deepEqual(done, ['auth.automation_watch a pc_0012', 'auth.automation_timers a 1']);
});
