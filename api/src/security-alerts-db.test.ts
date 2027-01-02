import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';

// Needs PCRM_TEST_DB=1 and a throwaway migrated database (db/test-local.sh).
const skip = process.env.PCRM_TEST_DB !== '1';
const { pool } = await import('./db.js');
const { checkSecurityAlerts, deviceName, EXPORTED_RECORDS, FAILED_SIGN_INS, noteDevice } = await import('./security-alerts.js');
const run = `${process.pid}${Date.now().toString(36)}`;
let admin: string;
let boss: string;
let plain: string;
const mails = async () => (await pool.query<{ to_address: string; subject: string; html: string }>(
  'select to_address, subject, html from auth.notification_emails where to_address like $1 order by id', [`%-${run}@corp.org`])).rows;
const user = async (name: string) => (await pool.query(
  `insert into crm.pc_0000 (name, first_name, last_name, email) values ($1, $1, 'Test', jsonb_build_array(jsonb_build_object('value', $2::text))) returning pc_0000_id as id`,
  [name, `${name.toLowerCase()}-${run}@corp.org`])).rows[0].id as string;
const give = (role: string, to: string) => pool.query('insert into auth.role_assignments (role_id, user_id) values ($1, $2)', [role, to]);
const fail = (n: number, email: string | null, ip: string) => pool.query(
  `insert into auth.security_events (event, actor, ip, details) select 'sign_in.failed', 'public', $2::inet, jsonb_strip_nulls(jsonb_build_object('email', $1::text)) from generate_series(1, $3)`, [email, ip, n]);
const exported = (rows: number, who: string) => pool.query(
  `insert into meta.export_jobs (object_type_id, row_count, created_by, user_id) values ('pc_0010', $1, 'user:' || $2::text, $2)`, [rows, who]);

before(async () => {
  if (skip) return;
  await pool.query(`insert into auth.notification_sender (provider, mailbox, from_address, from_name, enabled) values ('postmark', 'n@corp.org', 'n@corp.org', 'CRM', true) on conflict (id) do update set enabled = true`);
  admin = (await pool.query('select id from auth.roles where is_admin order by id limit 1')).rows[0].id;
  [boss, plain] = [await user('Boss'), await user('Plain')];
  await give(admin, boss);
});
beforeEach(async () => { if (!skip) await pool.query('delete from auth.notification_emails'); });
after(() => pool.end());

test('a new Super Admin is told to all of them once, and the ones there at the start are not', { skip }, async () => {
  await checkSecurityAlerts(false);
  assert.deepEqual(await mails(), []);
  await give(admin, plain);
  await pool.query(`insert into auth.security_events (event, actor, user_id, target_type, target_id) values ('role.assigned', 'user:' || $1, $2, 'role', $3)`, [boss, plain, admin]);
  await checkSecurityAlerts(true); // the sandbox
  assert.deepEqual(await mails(), []);
  await Promise.all([checkSecurityAlerts(false), checkSecurityAlerts(false)]);
  await checkSecurityAlerts(false);
  const sent = await mails();
  assert.deepEqual(sent.map((m) => m.to_address).sort(), [`boss-${run}@corp.org`, `plain-${run}@corp.org`]);
  assert.match(sent[0].subject, /^New Super Admin: Plain/);
  assert.match(sent[0].html, /given by Boss/);
  // taken away, and given again
  await pool.query('delete from auth.role_assignments where user_id = $1 and role_id = $2', [plain, admin]);
  await checkSecurityAlerts(false);
  assert.equal((await mails()).length, 2);
  await give(admin, plain);
  await checkSecurityAlerts(false);
  assert.equal((await mails()).length, 4);
  await pool.query('delete from auth.role_assignments where user_id = $1 and role_id = $2', [plain, admin]);
  await checkSecurityAlerts(false);
});

test('refused sign-ins are told once they repeat for one address or IP, at most once an hour', { skip }, async () => {
  await fail(FAILED_SIGN_INS - 1, 'Eve@corp.org', '203.0.113.1');
  await checkSecurityAlerts(false);
  assert.deepEqual(await mails(), []);
  await fail(1, 'eve@corp.org', '203.0.113.2');
  await fail(FAILED_SIGN_INS, null, '203.0.113.3');
  await checkSecurityAlerts(false);
  const [mail, ...more] = await mails();
  assert.equal(more.length, 0);
  assert.match(mail.html, /10 for eve@corp\.org/);
  assert.match(mail.html, /10 from the IP address 203\.0\.113\.3/);
  assert.doesNotMatch(mail.html, /203\.0\.113\.1/);
  await fail(50, 'eve@corp.org', '203.0.113.1');
  await checkSecurityAlerts(false);
  assert.equal((await mails()).length, 1);
  // over an hour later, and they go on
  await pool.query("update auth.security_alerts set sent_at = now() - interval '61 minutes' where kind = 'failed_sign_ins'");
  await checkSecurityAlerts(false);
  assert.equal((await mails()).length, 2);
});

test('exports are told when one person passes the limit within a day, in one or several', { skip }, async () => {
  await exported(EXPORTED_RECORDS, plain);
  await exported(EXPORTED_RECORDS, boss);
  await checkSecurityAlerts(false);
  assert.deepEqual(await mails(), []);
  await exported(1, plain);
  await checkSecurityAlerts(false);
  await checkSecurityAlerts(false);
  const sent = await mails();
  assert.equal(sent.length, 1);
  assert.match(sent[0].html, /Plain.* exported 300,001 records in 2 exports/);
  await exported(EXPORTED_RECORDS + 1, plain);
  await checkSecurityAlerts(false);
  assert.equal((await mails()).length, 2);
});

test('a new device is told to its user, not their first one or one they use again', { skip }, async () => {
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
  const from = { ip: '203.0.113.9', userAgent: mac };
  const first = await noteDevice(plain, null, from, false);
  assert.ok(first);
  assert.equal(await noteDevice(plain, first, from, false), first);
  assert.deepEqual(await mails(), []);
  const second = await noteDevice(plain, 'not a token', from, false);
  assert.notEqual(second, first);
  const sent = await mails();
  assert.deepEqual(sent.map((m) => m.to_address), [`plain-${run}@corp.org`]);
  assert.match(sent[0].html, /Chrome on macOS[\s\S]*203\.0\.113\.9/);
  // a browser someone else uses too is new to this user
  await noteDevice(boss, null, from, false);
  await noteDevice(boss, first, from, false);
  assert.equal((await mails()).length, 2);
  assert.equal(await noteDevice(plain, null, from, true), null); // the sandbox
});

test('device names', () => {
  assert.equal(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605 (KHTML, like Gecko) CriOS/140.0 Mobile Safari/604.1'), 'Chrome on iOS');
  assert.equal(deviceName('Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36 Edg/140.0'), 'Edge on Windows');
  assert.equal(deviceName(undefined), 'an unknown device');
});
