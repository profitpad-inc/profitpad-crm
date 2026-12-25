import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyRequest } from 'fastify';
import type { Principal } from './auth.js';

const root = await mkdtemp(path.join(tmpdir(), 'pcrm-update-'));
const requests = path.join(root, 'request-dir');
const statusFile = path.join(root, 'status.json');
await mkdir(requests);
process.env.PCRM_UPDATE_DIR = requests;
process.env.PCRM_UPDATE_STATUS_FILE = statusFile;
process.env.PCRM_RELEASE = '0.3.57';
process.env.PCRM_VERSION = 'latest';

const { pool } = await import('./db.js');
const logged: unknown[][] = [];
(pool as unknown as { query: unknown }).query = async (_sql: string, params: unknown[]) => { logged.push(params); return { rows: [], rowCount: 0 }; };
const { forgetNewest, requestUpdate, updateNextStep, updateOverview, updateStatus } = await import('./update.js');

const req = { ip: '127.0.0.1', headers: {}, principal: undefined } as unknown as FastifyRequest;
const admin = (over: Partial<Principal> = {}): Principal => ({
  keyId: null, name: 'session', scopes: new Set(['read', 'write']), userId: 'u1', actor: 'user:u1', permissions: null,
  session: { id: 's1', signedInAt: new Date() }, ...over
} as Principal);
const viaClaude = admin({ session: undefined, oauth: { clientId: 'c', clientName: 'Claude', grantId: 1, expiresAt: new Date(Date.now() + 60_000) } });
const setStatus = (s: unknown) => writeFile(statusFile, JSON.stringify(s));
const clear = async () => { await rm(path.join(requests, 'request'), { force: true }); logged.length = 0; };
const status = (code: number) => (err: { status?: number }) => err.status === code;

test('update: unavailable until the installer has set it up', async () => {
  assert.equal((await updateStatus()).state, 'unavailable');
  await assert.rejects(requestUpdate(admin(), req), status(409));
  assert.deepEqual(await readdir(requests), []);
});

test('update: a Super Admin can ask, in the CRM or through a connected app; the note is empty and it is logged', async () => {
  await setStatus({ state: 'ready' });
  for (const [p, via] of [[admin(), 'crm'], [viaClaude, 'Claude']] as const) {
    await clear();
    const s = await requestUpdate(p, req);
    assert.equal(s.state, 'requested');
    assert.equal(s.version, '0.3.57');
    assert.equal(await readFile(path.join(requests, 'request'), 'utf8'), '');
    assert.equal(logged[0][0], 'system.update_requested');
    assert.match(JSON.stringify(logged[0]), new RegExp(via));
  }
  // one at a time
  await assert.rejects(requestUpdate(admin(), req), status(409));
  await clear();
});

test('update: nobody else can', async () => {
  await setStatus({ state: 'ready' });
  const role = { objects: new Map(), granted: new Set(['integrations']) } as unknown as Principal['permissions'];
  const refused: Principal[] = [
    admin({ permissions: role }),
    admin({ keyId: 5, scopes: new Set(['read', 'write', 'admin']) as Principal['scopes'] }),
    admin({ userId: null, scopes: new Set(['admin']) as Principal['scopes'] }),
    admin({ automation: { id: 'a', runId: 'r', name: 'n' } }),
    admin({ session: { id: 's', signedInAt: new Date(), impersonatedBy: 'u9' } }),
    { ...viaClaude, permissions: role },
    { ...viaClaude, scopes: new Set(['read']) as Principal['scopes'] },
    // signed in too long ago
    admin({ session: { id: 's', signedInAt: new Date(Date.now() - 48 * 3_600_000) } })
  ];
  for (const p of refused) await assert.rejects(requestUpdate(p, req), status(403));
  assert.deepEqual(await readdir(requests), []);
  assert.equal(logged.length, 0);
});

test('update: running, finished, never finished and never picked up', async () => {
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  await setStatus({ state: 'running', step: 'Backing up the database', started_at: at(2), from: '0.3.57' });
  assert.equal((await updateStatus()).step, 'Backing up the database');
  await assert.rejects(requestUpdate(admin(), req), status(409));
  await setStatus({ state: 'running', step: 'x', started_at: at(130) });
  assert.match((await updateStatus()).error ?? '', /never finished/);
  await setStatus({ state: 'ok', from: '0.3.57', to: '0.3.58', extra: 1 });
  assert.equal((await updateStatus()).to, '0.3.58');
  await requestUpdate(admin(), req);
  const old = new Date(Date.now() - 10 * 60_000);
  await utimes(path.join(requests, 'request'), old, old);
  assert.match((await updateStatus()).error ?? '', /did not start/);
  await writeFile(statusFile, 'not json');
  assert.equal((await updateStatus()).state, 'unavailable');
  await clear();
});

test('update: says whether a newer release is out, and what an assistant should reply', async () => {
  const real = globalThis.fetch;
  const latest = (v: string | null) => {
    forgetNewest();
    globalThis.fetch = (async () => {
      if (!v) throw new Error('offline');
      return new Response(null, { status: 302, headers: { location: `https://github.com/profitpad-inc/profitpad-crm/releases/tag/v${v}` } });
    }) as typeof fetch;
  };
  try {
    await setStatus({ state: 'ok', from: '0.3.56', to: '0.3.57' });
    latest('0.3.100');
    let o = await updateOverview();
    assert.equal(o.update_available, true);
    assert.match(updateNextStep(o), /install version 0\.3\.100 now/);
    for (const v of ['0.3.57', '0.3.9']) {
      latest(v);
      o = await updateOverview();
      assert.equal(o.update_available, false);
      assert.match(updateNextStep(o), /already on the newest version \(0\.3\.57\)/);
    }
    latest(null);
    o = await updateOverview();
    assert.equal(o.update_available, null);
    assert.match(updateNextStep(o), /GitHub.* is not answering.*Do not call/);
    await setStatus({ state: 'running', step: 'x', started_at: new Date().toISOString() });
    assert.match(updateNextStep(await updateOverview()), /again in about 30 seconds/);
  } finally {
    globalThis.fetch = real;
    forgetNewest();
  }
});

test('update: a server pinned to a version is left alone', async () => {
  await setStatus({ state: 'ready' });
  process.env.PCRM_VERSION = '0.3.52';
  await assert.rejects(requestUpdate(admin(), req), /stay on version 0\.3\.52/);
  process.env.PCRM_VERSION = 'latest';
  await rm(root, { recursive: true, force: true });
});
