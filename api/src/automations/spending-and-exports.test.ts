import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { after, test } from 'node:test';
import type { Principal } from '../auth.js';

// Needs PCRM_TEST_DB=1 and a throwaway migrated database (db/test-local.sh):
// it leaves rows behind.
const skip = process.env.PCRM_TEST_DB !== '1';
process.env.MASTER_ENCRYPTION_KEY ||= randomBytes(32).toString('base64');
const { pool } = await import('../db.js');
const { seal } = await import('../secret-box.js');
const { monthSpend, reserve, settle } = await import('./ai.js');
const { exportDue, retentionSweep } = await import('./history.js');
const { deleteSpareConnection } = await import('./connections.js');
const { sourceOut } = await import('./webhook-sources.js');
after(() => pool.end());

const admin: Principal = { keyId: 1, name: 'Admin', scopes: new Set(['admin']), userId: null, actor: 'api:test', permissions: null };

const automation = async (key: string, config: object, draftSource = '') => (await pool.query(
  `insert into crm.pc_0065 (name, key, config, draft_config, draft_source) values ($1, $1, $2, $2, $3) returning pc_0065_id as id`,
  [key, JSON.stringify(config), draftSource])).rows[0].id as string;

test('the AI cap counts calls still going and is not lowered by history cleanup', { skip }, async () => {
  await pool.query('delete from auth.ai_spending');
  await pool.query('update auth.automation_settings set ai_monthly_cap_usd = 1');
  const tries = await Promise.allSettled(Array.from({ length: 5 }, () => reserve(0.4)));
  // 0, 0.4 and 0.8 are under the cap; 1.2 is not
  assert.equal(tries.filter((x) => x.status === 'fulfilled').length, 3);
  for (const x of tries) if (x.status === 'rejected') assert.equal(x.reason.code, 'ai_cap_reached');
  for (const x of tries) if (x.status === 'fulfilled') await settle(x.value, 0.1);
  assert.equal(Math.round((await monthSpend()) * 100), 30);
  await pool.query('delete from auth.automation_runs');
  await retentionSweep();
  assert.equal(Math.round((await monthSpend()) * 100), 30);
  await pool.query('update auth.automation_settings set ai_monthly_cap_usd = null');
});

test('a run that finished after its day was exported is exported again before it is cleaned up', { skip }, async () => {
  const id = await automation('export-test', { scopes: [] });
  const { rows: [conn] } = await pool.query(
    `insert into auth.automation_connections (name, type, settings, secret) values ('archive', 's3', '{"bucket":"b","region":"r","access_key_id":"k"}', $1) returning destination_revision as r`, [seal('s')]);
  const { rows: [{ d }] } = await pool.query('select (current_date - 11)::text as d');
  await pool.query(`update auth.automation_settings set export_enabled = true, export_connection = 'archive', export_destination_revision = $1,
    last_export_day = $2, full_days = 0, partial_days = 0, summary_days = 1`, [conn.r, d]);
  const { rows: [run] } = await pool.query(
    `insert into auth.automation_runs (automation_id, trigger, acts_as, status, created_at) values ($1, 'manual', 'automation', 'waiting', current_date - 10) returning id::text as id`, [id]);
  const files: { key: string; text: string }[] = [];
  const put = async (_c: unknown, key: string, body: Buffer) => void files.push({ key, text: gunzipSync(body).toString('utf8') });
  const left = async () => (await pool.query('select 1 from auth.automation_runs where id = $1', [run.id])).rows.length;

  await exportDue(put as never);
  assert.equal(files.filter((f) => f.text.includes('"waiting"')).length, 1);
  await pool.query(`update auth.automation_runs set status = 'succeeded', output = '{"value":"at the end"}', finished_at = now() where id = $1`, [run.id]);
  await retentionSweep();
  assert.equal(await left(), 1);

  files.length = 0;
  await exportDue(put as never);
  assert.equal(files.length, 1);
  assert.match(files[0].key, /-late-\d+\.jsonl\.gz$/);
  assert.match(files[0].text, /at the end/);
  await exportDue(put as never);
  assert.equal(files.length, 1);
  await retentionSweep();
  assert.equal(await left(), 0);
  await pool.query('update auth.automation_settings set export_enabled = false, export_connection = null');
});

test('an AI key a published automation may use is not deleted over the MCP', { skip }, async () => {
  const add = (name: string, type: string, secret: Buffer | null) => pool.query('insert into auth.automation_connections (name, type, secret) values ($1, $2, $3)', [name, type, secret]);
  await add('claude-main', 'anthropic', seal('k'));
  await add('gpt-spare', 'openai', seal('k'));
  await add('crm-other', 'bearer', seal('k'));
  await add('no-key', 'openai', null);
  // only a draft that names one keeps it
  await pool.query(`insert into crm.pc_0065 (name, key, draft_config, draft_source) values ('d', 'ai-draft', '{"scopes":["ai"]}', 'ai(p, { connection: "gpt-spare" })')`);
  await assert.rejects(deleteSpareConnection(admin, 'gpt-spare'), /ai-draft/);
  await automation('ai-published', { scopes: ['ai'] });
  await assert.rejects(deleteSpareConnection(admin, 'claude-main'), /ai-published/);
  await deleteSpareConnection(admin, 'crm-other');
  await deleteSpareConnection(admin, 'no-key');
});

test('a short inbound webhook secret has no hint, also one saved before', () => {
  const row = (secret: string) => sourceOut({ secret: seal(secret), secret_hint: `…${secret.slice(-4)}`, key: 'k' } as never).secret_hint;
  assert.equal(row('abcd'), '…');
  assert.equal(row('12345678'), '…');
  assert.equal(row('123456789'), '…6789');
});
