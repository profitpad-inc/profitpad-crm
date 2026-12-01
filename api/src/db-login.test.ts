import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkDbLogin, dbSsl, type Db } from './db.js';
import { backupStatus } from './routes/security.js';

const fakeDb = (row: Record<string, unknown>) => ({ query: async () => ({ rows: [row] }) }) as unknown as Db;

test('dbSsl is off unless asked for', () => {
  assert.equal(dbSsl({}), undefined);
  assert.equal(dbSsl({ PCRM_DB_SSL: 'off' }), undefined);
  assert.deepEqual(dbSsl({ PCRM_DB_SSL: 'require' }), { rejectUnauthorized: false });
  assert.deepEqual(dbSsl({ PCRM_DB_SSL: 'verify-full' }), { rejectUnauthorized: true });
  assert.throws(() => dbSsl({ PCRM_DB_SSL: 'maybe' }), /PCRM_DB_SSL/);
});

test('dbSsl verify-full reads the CA file', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pcrm-ca-'));
  const ca = path.join(dir, 'ca.pem');
  await writeFile(ca, 'PEM');
  assert.deepEqual(dbSsl({ PCRM_DB_SSL: 'verify-full', PCRM_DB_SSL_CA: ca }), { rejectUnauthorized: true, ca: 'PEM' });
});

test('checkDbLogin accepts a login that is only pc_api', async () => {
  const s = await checkDbLogin(fakeDb({ login: 'pc_api_login', superuser: false, migrator: false, owner: false }));
  assert.deepEqual(s, { login: 'pc_api_login', problems: [] });
});

test('checkDbLogin flags pc_migrator and superusers', async () => {
  const m = await checkDbLogin(fakeDb({ login: 'pc_migrator', superuser: false, migrator: true, owner: false }));
  assert.equal(m.problems.length, 1);
  assert.match(m.problems[0], /pc_migrator/);
  const s = await checkDbLogin(fakeDb({ login: 'postgres', superuser: true, migrator: true, owner: true }));
  assert.match(s.problems[0], /superuser/);
});

test('backupStatus reads the status file and ignores what is missing or broken', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pcrm-backup-'));
  const file = path.join(dir, 'status.json');
  assert.equal(await backupStatus(file), null);
  await writeFile(file, 'not json');
  assert.equal(await backupStatus(file), null);
  await writeFile(file, JSON.stringify({
    state: 'ok', started_at: '2026-12-01T02:00:00Z', finished_at: '2026-12-01T02:03:00Z', last_success_at: '2026-12-01T02:03:00Z',
    target: 's3://bucket/crm', retention_days: 30, database: { file: 'db.dump.gpg', bytes: 1234 }, files: null, warning: null, error: null, extra: 'x'
  }));
  const s = await backupStatus(file);
  assert.equal(s?.state, 'ok');
  assert.deepEqual(s?.database, { file: 'db.dump.gpg', bytes: 1234 });
  assert.equal(s?.files, null);
  assert.equal((s as Record<string, unknown>).extra, undefined);
});
