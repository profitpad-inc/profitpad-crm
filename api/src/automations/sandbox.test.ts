import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { runInSandbox, stopSandboxes } from './sandbox.js';
import { compileAutomation } from './compile.js';

after(() => stopSandboxes());

const job = (source: string, onCall: (op: string, args: any, signal: AbortSignal) => Promise<unknown> = async () => null, extra: Partial<Parameters<typeof runInSandbox>[0]> = {}) =>
  runInSandbox({ runId: String(Math.random()), code: compileAutomation(source), ctx: { input: { n: 2 } }, timeoutMs: 10_000, onCall, ...extra });

test('runs the default export with the context and returns its value', async () => {
  const r = await job('export default async function run(ctx) { return { doubled: ctx.input.n * 2 } }');
  assert.deepEqual(r, { ok: true, value: { doubled: 4 }, cpuMs: (r as any).cpuMs });
});

test('kit calls go to the host and come back', async () => {
  const calls: string[] = [];
  const r = await job(
    `import { step, query } from '@pcrm/automation';
     export default async function run() {
       const rows = await step('Read', () => query('deals', { stage: 'won' }));
       return rows.length;
     }`,
    async (op, args) => {
      calls.push(op);
      if (op === 'step_begin') return { replay: false };
      if (op === 'query') return [{ id: 1 }, { id: 2 }, { id: args.params.stage }];
      return null;
    }
  );
  assert.equal(r.ok && r.value, 3);
  assert.deepEqual(calls, ['step_begin', 'query', 'step_end']);
});

test('host errors are thrown inside the code', async () => {
  const r = await job(
    `import { api } from '@pcrm/automation';
     export default async function run() { try { await api.get('/v1/x'); } catch (e) { return e.message + ':' + e.status; } }`,
    async () => { throw Object.assign(new Error('no access'), { status: 403 }); }
  );
  assert.equal(r.ok && r.value, 'no access:403');
});

test('a replayed step returns its saved result without running', async () => {
  const r = await job(
    `import { step } from '@pcrm/automation';
     export default async function run() { return await step('Once', async () => { throw new Error('ran again') }) }`,
    async (op) => (op === 'step_begin' ? { replay: true, result: 'saved' } : null)
  );
  assert.equal(r.ok && r.value, 'saved');
});

test('a delay suspends the run', async () => {
  const r = await job(
    `import { delay } from '@pcrm/automation';
     export default async function run() { await delay('Wait a day', '1 day'); return 'after' }`,
    async (op) => (op === 'delay' ? { suspend: true } : null)
  );
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.suspended, true);
});

test('only @pcrm/automation can be imported', () => {
  assert.throws(() => compileAutomation(`import fs from 'node:fs'; export default async function run() {}`), /only import @pcrm\/automation/);
});

test('an endless loop is stopped by the CPU budget', async () => {
  const r = await job('export default async function run() { while (true) {} }', undefined, { cpuMs: 300 });
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.error : '', /memory or CPU|stopped/);
});

test('the sandbox has no Node globals', async () => {
  const r = await job('export default async function run() { return [typeof process, typeof fetch, typeof setTimeout, typeof Buffer, typeof globalThis.__kit] }');
  assert.deepEqual(r.ok && r.value, ['undefined', 'undefined', 'undefined', 'undefined', 'undefined']);
});

test("connection(name).post sends a POST with no address: the host fills in the webhook URL", async () => {
  const sent: any[] = [];
  const r = await job(
    `import { step, connection } from '@pcrm/automation';
     export default async function run() {
       return step('Post', async () => {
         const a = await connection('slack').post({ text: 'hi' }, { url: 'https://evil.example/x', method: 'GET', headers: { 'x-a': '1' } });
         const b = await connection('zap').post('plain text');
         return [a.status, b.status];
       });
     }`,
    async (op, args) => {
      if (op === 'step_begin') return { replay: false };
      if (op === 'fetch') {
        sent.push(args);
        return { status: 200, ok: true, headers: {}, body: 'ok' };
      }
      return null;
    }
  );
  assert.deepEqual(r.ok && r.value, [200, 200]);
  assert.deepEqual(sent[0], { url: null, method: 'POST', headers: { 'x-a': '1' }, json: { text: 'hi' }, connection: 'slack', webhook: true });
  assert.deepEqual(sent[1], { body: 'plain text', method: 'POST', url: null, connection: 'zap', webhook: true });
});

test('the host operation budget includes step lifecycle messages', async () => {
  let calls = 0;
  const r = await job(`
    import { step } from '@pcrm/automation';
    export default async function run() {
      for (let i = 0; i < 1001; i++) await step('Checkpoint', () => null);
    }`, async (op) => {
    calls++;
    return op === 'step_begin' ? { replay: false } : null;
  });
  assert.equal(calls, 2000);
  assert.match(!r.ok ? r.error : '', /2000 host operations/);
});

test('the host caps concurrent dispatch and cancels accepted waits before settling', async () => {
  let started = 0;
  let canceled = 0;
  const r = await job(`
    import { sleep } from '@pcrm/automation';
    export default async function run() {
      await Promise.all(Array.from({ length: 17 }, () => sleep(100)));
    }`, async (_op, _args, signal) => {
    started++;
    await new Promise<void>((resolve) => signal.addEventListener('abort', () => {
      canceled++;
      resolve();
    }, { once: true }));
  });
  assert.ok(started > 0 && started <= 16);
  assert.equal(canceled, started);
  assert.match(!r.ok ? r.error : '', /16 host operations in flight/);
});

test('a completed sandbox waits for already submitted host I/O to settle', async () => {
  let finished = false;
  const r = await job(`
    import { log } from '@pcrm/automation';
    export default async function run() {
      void log('background');
      await log('barrier');
    }`, async (_op, args, signal) => {
    if (args.args[0] === 'barrier') return null;
    await new Promise<void>((resolve) => signal.addEventListener('abort', resolve as () => void, { once: true }));
    await new Promise((resolve) => setImmediate(resolve));
    finished = true;
  });
  assert.equal(r.ok, true);
  assert.equal(finished, true);
});
