import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = await mkdtemp(path.join(tmpdir(), 'pcrm-maintenance-'));
const notes = path.join(root, 'notes');
await mkdir(notes);
process.env.PCRM_UPDATE_DIR = notes;
process.env.PCRM_UPDATE_STATUS_FILE = path.join(root, 'status.json');

// No database: ui.settings is this map, and the rest is recorded
const { pool } = await import('./db.js');
const settings = new Map<string, unknown>();
let busy: string | null = null;
let userZone: string | null = 'America/New_York';
const wrote: { sql: string; params: unknown[] }[] = [];
(pool as unknown as { query: unknown }).query = async (sql: string, params: unknown[] = []) => {
  if (/^select value from ui.settings/.test(sql)) return { rows: settings.has(String(params[0])) ? [{ value: settings.get(String(params[0])) }] : [] };
  if (/^insert into ui.settings/.test(sql)) settings.set(String(params[0]), JSON.parse(String(params[1])));
  else if (/select timezone/.test(sql)) return { rows: userZone ? [{ timezone: userZone }] : [] };
  else if (/as what/.test(sql)) return { rows: [{ what: busy }] };
  else if (/^select distinct u/.test(sql.trim())) return { rows: [{ id: 'u1', name: 'A', email: 'a@example.com' }] };
  else wrote.push({ sql, params });
  return { rows: [], rowCount: 0 };
};
const { maintenanceDue, maintenanceEnabled, maintenanceOut, maintenanceSummary, maintenanceTick, nextMaintenance, noteTimeZone } = await import('./maintenance.js');

const at = (s: string) => Date.parse(s);
const NY = 'America/New_York';
const quiet = async () => true;
const status = (s: unknown) => writeFile(path.join(root, 'status.json'), JSON.stringify(s));

test('maintenance: due from Monday 1:00 to 5:00 local time, then on later nights until it ran', () => {
  const before = at('2026-12-20T12:00:00Z');
  // Monday 2026-12-21 in New York (UTC-5)
  assert.equal(maintenanceDue(at('2026-12-21T05:59:00Z'), NY, before), false);
  assert.equal(maintenanceDue(at('2026-12-21T06:00:00Z'), NY, before), true);
  assert.equal(maintenanceDue(at('2026-12-21T09:59:00Z'), NY, before), true);
  assert.equal(maintenanceDue(at('2026-12-21T10:00:00Z'), NY, before), false);
  // missed on Monday: Tuesday night
  assert.equal(maintenanceDue(at('2026-12-22T07:00:00Z'), NY, before), true);
  // done on Monday: not again until the next one
  assert.equal(maintenanceDue(at('2026-12-22T07:00:00Z'), NY, at('2026-12-21T06:30:00Z')), false);
  assert.equal(maintenanceDue(at('2026-12-28T06:00:00Z'), NY, at('2026-12-21T06:30:00Z')), true);
});

test('maintenance: when the next one can start', () => {
  assert.equal(new Date(nextMaintenance(at('2026-12-25T17:00:30Z'), NY, at('2026-12-25T16:00:00Z'))).toISOString(), '2026-12-28T06:00:00.000Z');
  // missed this week: the coming night
  assert.equal(new Date(nextMaintenance(at('2026-12-22T17:00:00Z'), NY, at('2026-12-20T00:00:00Z'))).toISOString(), '2026-12-23T06:00:00.000Z');
});

test('maintenance: on unless turned off', async () => {
  assert.equal(await maintenanceEnabled(), true);
  process.env.PCRM_WEEKLY_MAINTENANCE = 'off';
  assert.equal(await maintenanceEnabled(), false);
  delete process.env.PCRM_WEEKLY_MAINTENANCE;
});

test('maintenance: with no time zone on any user, the first Super Admin browser decides, and nothing runs before', async () => {
  const p = (over: object) => ({ keyId: null, name: 's', scopes: new Set(['read', 'write']), userId: 'u1', actor: 'user:u1', permissions: null, session: { id: '1', signedInAt: new Date() }, ...over }) as never;
  userZone = null;
  await writeFile(path.join(root, 'features.json'), '{"maintenance": 1}');
  await status({ state: 'ready' });
  settings.set('maintenance_state', { since: '2026-12-01T00:00:00Z' });
  for (let h = 0; h < 24; h++) await maintenanceTick(at('2026-12-21T00:05:00Z') + h * 3_600_000, quiet);
  assert.deepEqual(await readdir(notes), []);
  await noteTimeZone(p({}), 'not/a-zone');
  await noteTimeZone(p({ permissions: {} }), 'Asia/Tokyo');
  assert.equal((await maintenanceOut()).time_zone, null);
  await noteTimeZone(p({}), NY);
  assert.equal((await maintenanceOut(at('2026-12-25T17:33:00Z'))).next_run_at, '2026-12-26T06:00:00.000Z');
  settings.clear();
  settings.set('maintenance_state', { since: '2026-12-25T17:33:00Z' });
  settings.set('maintenance_zone', { time_zone: NY });
  assert.equal((await maintenanceOut(at('2026-12-25T17:33:00Z'))).next_run_at, '2026-12-28T06:00:00.000Z');
  settings.clear();
  userZone = NY;
  await unlink(path.join(root, 'features.json'));
});

test('maintenance: waits for quiet, leaves one empty note, and runs once a week', async () => {
  const night = at('2026-12-21T06:05:00Z');
  await status({ state: 'ready' });
  // the service on the server cannot do it yet
  await maintenanceTick(night, quiet);
  assert.equal(settings.size, 0);
  await writeFile(path.join(root, 'features.json'), '{"maintenance": 1}');
  // first seen: nothing until its Monday
  await maintenanceTick(at('2026-12-19T07:00:00Z'), quiet);
  assert.deepEqual(await readdir(notes), []);
  await maintenanceTick(night, async () => false);
  busy = 'a phone call';
  await maintenanceTick(night, quiet);
  assert.deepEqual(await readdir(notes), []);
  busy = null;
  settings.set('maintenance', { enabled: false });
  await maintenanceTick(night, quiet);
  assert.deepEqual(await readdir(notes), []);
  settings.set('maintenance', { enabled: true });
  await maintenanceTick(night, quiet);
  assert.deepEqual(await readdir(notes), ['maintenance']);
  assert.equal(await readFile(path.join(notes, 'maintenance'), 'utf8'), '');
  assert.equal((settings.get('maintenance_state') as { last_run_at: string }).last_run_at, new Date(night).toISOString());
});

test('maintenance: a note nobody picks up is taken back and reported once', async () => {
  const old = new Date(Date.now() - 10 * 60_000);
  await utimes(path.join(notes, 'maintenance'), old, old);
  wrote.length = 0;
  await maintenanceTick(Date.now(), quiet);
  assert.deepEqual(await readdir(notes), []);
  assert.ok(wrote.some((w) => /notification_emails/.test(w.sql) && /needs a look/.test(String(w.params[0]))));
});

test('maintenance: a finished run is emailed once, and only when something changed', async () => {
  settings.set('maintenance', { enabled: false });
  wrote.length = 0;
  const done = { kind: 'maintenance', state: 'ok', started_at: '2026-12-21T06:05:02Z', finished_at: '2026-12-21T06:07:00Z', from: '0.4.1', to: '0.4.2', server: 'restarted' };
  await status(done);
  await maintenanceTick(Date.now(), quiet);
  await maintenanceTick(Date.now(), quiet);
  assert.equal(wrote.filter((w) => /notification_emails/.test(w.sql)).length, 1);
  assert.equal(wrote.filter((w) => /security_events/.test(w.sql)).length, 1);
  wrote.length = 0;
  await status({ ...done, started_at: '2026-12-28T06:05:02Z', from: '0.4.2', to: '0.4.2', server: 'none' });
  await maintenanceTick(Date.now(), quiet);
  // an update a person asked for is not this one's to report
  await status({ ...done, kind: 'update', started_at: '2026-12-29T06:05:02Z' });
  await maintenanceTick(Date.now(), quiet);
  assert.equal(wrote.length, 0);
  assert.match(maintenanceSummary({ state: 'error', from: '0.4.1', to: '0.4.2', server: 'skipped', error: 'Disk full.' })!.text, /^Disk full\. The CRM was updated/);
});
