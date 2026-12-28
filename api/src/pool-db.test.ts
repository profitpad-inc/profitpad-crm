import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { chromium, type Browser } from 'playwright-core';

// More work at once than the pool has connections, against a real database:
// none of it may wait for ever. Needs PCRM_TEST_DB=1 and a throwaway migrated
// database (db/test-local.sh): it leaves rows behind.
const skip = process.env.PCRM_TEST_DB !== '1';
const POOL = 4;
process.env.PGPOOL_MAX = String(POOL);
process.env.PGPOOL_WAIT_MS = '3000';
process.env.RENDERER_LOCAL = '1';
delete process.env.RENDERER_WS_URL;
const dir = await mkdtemp(path.join(tmpdir(), 'pcrm-pool-'));
process.env.FILES_DIR = dir;

const { pool, withTx } = await import('./db.js');
const { fromPg } = await import('./errors.js');
const { getObject } = await import('./registry.js');
const { completeIfDone, emptyConfig, publicSign, publicView } = await import('./signing.js');
after(async () => {
  await pool.end();
  await rm(dir, { recursive: true, force: true });
});

const run = `z${process.pid}${Date.now().toString(36)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function within<T>(ms: number, what: string, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} still waits after ${ms / 1000} seconds`)), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

test('transactions that ask the pool on the side all finish, however many there are', { skip }, async () => {
  const all = Array.from({ length: POOL * 5 }, (_, i) => withTx({ actor: 'system:test' }, async (c) => {
    // every connection is taken before anyone asks for a second one
    await c.query('select pg_sleep(0.05)');
    await getObject('contacts');
    return (await c.query('select $1::int as i', [i])).rows[0].i as number;
  }));
  assert.deepEqual(await within(20_000, 'a transaction', Promise.all(all)), all.map((_, i) => i));
});

test('a side question is not part of the transaction, and work left running uses the pool again', { skip }, async () => {
  let later: Promise<unknown> = Promise.resolve();
  const pid = async () => (await pool.query('select pg_backend_pid() as pid')).rows[0].pid as number;
  const seen = await withTx({ actor: 'system:test' }, async (c) => {
    const mine = (await c.query('select pg_backend_pid() as pid')).rows[0].pid as number;
    await c.query("select set_config('pcrm.test', 'mine', true)");
    const side = (await pool.query("select pg_backend_pid() as pid, coalesce(current_setting('pcrm.test', true), '') as v, current_user as u")).rows[0];
    later = sleep(20).then(pid);
    return { mine, side };
  });
  assert.notEqual(seen.side.pid, seen.mine);
  assert.equal(seen.side.v, '');
  assert.equal(seen.side.u, 'pc_api');
  assert.notEqual(await later, seen.side.pid);
});

test('requests that hold a connection and wait for each other give up, and the CRM goes on', { skip }, async () => {
  const s = Date.now();
  const all = await Promise.allSettled(Array.from({ length: POOL }, async () => {
    const c = await pool.connect();
    try {
      await sleep(50);
      (await pool.connect()).release();
    } finally {
      c.release();
    }
  }));
  const refused = all.filter((r) => r.status === 'rejected');
  assert.ok(refused.length > 0);
  assert.equal(fromPg(refused[0]!.reason)?.status, 503);
  assert.ok(Date.now() - s < 10_000);
  assert.equal((await pool.query('select 1 as one')).rows[0].one, 1);
});

// ---- signing ---------------------------------------------------------------------

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

// signing requests with a fixed document, everyone's turn to sign
async function requests(n: number, signers = 1): Promise<{ id: string; keys: string[] }[]> {
  return withTx({ actor: 'system:test' }, async (c) => {
    const out: { id: string; keys: string[] }[] = [];
    for (let i = 0; i < n; i++) {
      const id = (await c.query(
        `insert into crm.pc_0067 (name, status, template_source, template_page, flow_config, sent_at, fixed_at)
         values ($1, '{awaiting_signatures}', '<!doctype html><html><body><p>Terms</p></body></html>', '{}', $2, now(), now()) returning pc_0067_id as id`,
        [`Agreement ${run} ${i}`, JSON.stringify({ ...emptyConfig(), save_to: [] })])).rows[0].id as string;
      const keys: string[] = [];
      for (let s = 0; s < signers; s++) {
        const key = `${run}${id}${s}`.padEnd(32, 'x');
        await c.query(
          `insert into crm.pc_0068 (name, request_id, role, role_label, kind, signing_order, status, public_key) values ($1, $2, $3, 'Customer', '{external}', 1, '{ready}', $4)`,
          [`Signer ${s}`, id, `customer${s}`, key]);
        keys.push(key);
      }
      out.push({ id, keys });
    }
    return out;
  });
}
const signAs = async (key: string) => {
  const v = await publicView(key);
  await publicSign(key, { name: 'Sam Signer', signature_png: PNG, consent: true, document_sha256: v.document_sha256 }, { ip: '127.0.0.1', userAgent: 'test' });
};
const files = async (names: string) => (await pool.query("select pc_0050_id as id from crm.pc_0050 where name like $1", [names])).rows.length;
const state = async (id: string) => (await pool.query('select status[1] as status, final_file_id as file from crm.pc_0067 where pc_0067_id = $1', [id])).rows[0] as { status: string; file: string | null };

// a renderer that takes a moment, as Chromium does
const printer = { prints: 0, ms: 60, fail: false, during: null as (() => Promise<void>) | null };
function fakeRenderer(): Browser {
  const page = {
    setContent: async () => undefined,
    pdf: async () => {
      await sleep(printer.ms);
      await printer.during?.();
      if (printer.fail) throw new Error('the renderer went away');
      printer.prints++;
      return Buffer.from('%PDF-1.4 signed');
    }
  };
  const b = { on: () => b, close: async () => undefined, newContext: async () => ({ route: async () => undefined, newPage: async () => page, close: async () => undefined }) };
  return b as unknown as Browser;
}

test('more people signing at once than there are connections', { skip }, async (t) => {
  t.mock.method(chromium, 'launch', async () => fakeRenderer());
  const list = await requests(POOL * 4);
  let waited = 0;
  let going = true;
  const others = (async () => {
    while (going) {
      const s = performance.now();
      await pool.query('select 1');
      waited = Math.max(waited, performance.now() - s);
      await sleep(5);
    }
  })();
  await within(40_000, 'signing', Promise.all(list.map((r) => signAs(r.keys[0]!))));
  going = false;
  await others;
  assert.ok(waited < 5000, `another request waited ${Math.round(waited)} ms`);
  const states = await Promise.all(list.map((r) => state(r.id)));
  assert.ok(states.every((s) => s.status === 'completed' && s.file), 'every request is finished');
  assert.equal(new Set(states.map((s) => s.file)).size, list.length);
  assert.equal(await files(`Agreement-${run}-%`), list.length);
});

test('two signers who finish together, and a print that failed', { skip }, async (t) => {
  t.mock.method(chromium, 'launch', async () => fakeRenderer());
  const [both, failed] = await requests(2, 2);
  const before = printer.prints;
  // both must have read the same document, so the second signs after the first's signature
  await signAs(both!.keys[0]!);
  assert.equal((await state(both!.id)).status, 'awaiting_signatures');
  await signAs(both!.keys[1]!);
  await Promise.all([completeIfDone(both!.id), completeIfDone(both!.id)]);
  assert.equal((await state(both!.id)).status, 'completed');
  assert.equal(printer.prints - before, 1, 'printed once');

  t.mock.method(console, 'error', () => undefined);
  printer.fail = true;
  const onDisk = async () => (await readdir(dir, { recursive: true, withFileTypes: true })).filter((f) => f.isFile()).length;
  const had = [await onDisk(), await files('Agreement%')];
  for (const k of failed!.keys) await signAs(k);
  assert.deepEqual(await state(failed!.id), { status: 'awaiting_signatures', file: null });
  assert.deepEqual([await onDisk(), await files('Agreement%')], had, 'a failed print leaves no file');
  // three ask again at once: the first two prints fail, the last one works
  const asked = [1, 2, 3].map(() => completeIfDone(failed!.id));
  await assert.rejects(asked[0]!, /renderer went away/);
  printer.fail = false;
  const rest = await Promise.allSettled(asked.slice(1));
  assert.equal(rest.filter((x) => x.status === 'fulfilled' && x.value.completed).length, 1);
  assert.equal((await state(failed!.id)).status, 'completed');
});

test('a second server that prints the same request keeps no second file', { skip }, async (t) => {
  t.mock.method(chromium, 'launch', async () => fakeRenderer());
  const [r] = await requests(1);
  const had = await files('Agreement%');
  // the other server finishes the request while this one prints
  printer.during = async () => {
    await pool.query("update crm.pc_0067 set status = '{completed}', completed_at = now() where pc_0067_id = $1", [r!.id]);
  };
  const before = printer.prints;
  await signAs(r!.keys[0]!);
  printer.during = null;
  assert.equal(printer.prints, before + 1);
  assert.deepEqual(await state(r!.id), { status: 'completed', file: null });
  assert.equal(await files('Agreement%'), had);
});
