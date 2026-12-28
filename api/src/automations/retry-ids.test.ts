import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { RunRow } from './runtime.js';

// Whole runs in the real sandbox, tried again the way engine.ts does it, with
// no database: the tables a run uses are the maps below, and the CRM API is
// `crm`, which writes down every record it makes.

interface IdRow { result: any; finished_at: Date | null; stale: boolean }
interface StepRow { seq: number; name: string; kind: string; status: string; summary: any; to?: unknown }
const ids = new Map<string, IdRow>();
const steps = new Map<number, StepRow>();
let state = '{}';
let saves = 0;
let mostSaves = 0;
let source = '';
const adminId = '00000000a2';
const editorId = '00000000a3';

const answer = (rows: unknown[] = []) => ({ rows, rowCount: rows.length });
const { pool } = await import('../db.js');
(pool as unknown as { query: (sql: string, params?: any[]) => Promise<{ rows: unknown[]; rowCount: number }> }).query = async (sql, params = []) => {
  if (/mcp_request_ids/.test(sql)) {
    if (/make_interval\(hours/.test(sql)) return answer();
    if (/like/.test(sql)) {
      return answer([...ids].filter(([k]) => k.startsWith(`${params[0]}|automation_api|run:${params[1]}:`))
        .map(([k, r]) => ({ id: k.split('|')[2], finished: r.finished_at !== null })));
    }
    const key = params.slice(0, 3).join('|');
    const row = ids.get(key);
    if (/^\s*insert/.test(sql)) {
      if (row) return answer();
      ids.set(key, { result: null, finished_at: null, stale: false });
      return answer([{}]);
    }
    if (/^\s*select/.test(sql)) return answer(row ? [row] : []);
    if (/^\s*update/.test(sql)) ids.set(key, { result: JSON.parse(params[3]), finished_at: new Date(), stale: false });
    if (/^\s*delete/.test(sql)) ids.delete(key);
    return answer([{}]);
  }
  if (/max\(seq\)/.test(sql)) return answer([{ seq: Math.max(0, ...steps.keys()) }]);
  if (/insert into auth\.automation_steps/.test(sql)) {
    steps.set(params[1], { seq: params[1], name: params[2], kind: params[3], status: params[4], summary: JSON.parse(params[6]), to: JSON.parse(params[7] ?? 'null')?.to ?? null });
    return answer();
  }
  if (/from auth\.automation_steps/.test(sql)) return answer([...steps.values()].sort((a, b) => a.seq - b.seq));
  if (/update auth\.automation_runs set state = jsonb_set/.test(sql)) {
    mostSaves = Math.max(mostSaves, ++saves);
    await new Promise((resolve) => setImmediate(resolve));
    saves--;
    const [, part, key, json] = params;
    const saved = JSON.parse(state);
    (saved[part] ??= {})[key] = JSON.parse(json);
    state = JSON.stringify(saved);
    return answer();
  }
  if (/from crm\.pc_0065/.test(sql)) return answer([{ id: '0000000001', key: 'test', name: 'Test' }]);
  if (/from ui\.automation_versions/.test(sql)) return answer([{ id: '1', source, queries: {}, config: { scopes: ['notify_users', 'mailbox:send:any_user', 'mailbox:send:self', 'ai'] } }]);
  // always one row: the roles, and what they allow unless one is an admin's
  if (/from auth\.roles r/.test(sql)) {
    return answer([params[0] === adminId
      ? { roles: [{ is_admin: true }], rest: null }
      : { roles: [], rest: { objects: [], defaults: [], properties: [], team_users: null, rules: [] } }]);
  }
  if (/meta\.schema_changes/.test(sql)) return answer([{ v: '1' }]);
  // the automation user, and an empty registry
  if (/pc_0000/.test(sql) && !/record_status in/.test(sql)) return answer([{ id: '00000000a1', pc_0000_id: '00000000a1' }]);
  return answer();
};

const { executeRun, setAutomationApp } = await import('./runtime.js');
const { outbound } = await import('./send-once.js');
const { ApiError } = await import('../errors.js');
const { stopSandboxes } = await import('./sandbox.js');
after(() => stopSandboxes());

// what the CRM made, and which writes it refuses (by name, that many times)
let made: string[] = [];
let failing: Record<string, number> = {};
const crm = async (req: { method: string; url: string; payload?: string }) => {
  if (req.method === 'GET') {
    // answers in an order of its own: /v1/slow/30 takes 30 ms
    await new Promise((r) => setTimeout(r, Number(/\d+$/.exec(req.url)?.[0] ?? 0)));
    return { statusCode: 200, body: '{}' };
  }
  const name = JSON.parse(req.payload ?? '{}').name ?? req.url;
  if (failing[name]) {
    failing[name]--;
    return { statusCode: 500, body: JSON.stringify({ message: `${name} failed` }) };
  }
  made.push(name);
  return { statusCode: 200, body: JSON.stringify({ id: `id of ${name}` }) };
};
setAutomationApp({ inject: crm } as unknown as FastifyInstance);

// what went out, as "email ana@x.com" or "notify sam", and what happens to a
// send instead of going out: refused before anything is sent, failed (the
// provider said no), lost (no answer: it may have gone), or down (the same,
// with an error thrown). Each is used once, in order.
let mail: string[] = [];
let answers: Record<string, ('refused' | 'failed' | 'lost' | 'down')[]> = {};
const deliverTo = (what: string, handingOver?: () => void) => {
  const how = answers[what]?.shift();
  if (how === 'refused') throw new ApiError(400, `${what} refused`, 'invalid_request');
  handingOver?.();
  if (how !== 'failed') mail.push(what);
  if (how === 'down') throw new Error('connection lost');
  return how;
};
outbound.personById = async (id) => ({ userId: id, actor: `user:${id}` }) as never;
outbound.listSenders = async () => [{ key: 'own', kind: 'own', mailbox: 'sam@example.com' }] as never;
outbound.createSend = async (_p, b, opts?: { handingOver?: () => void }) => {
  const how = deliverTo(`email ${b.to}`, opts?.handingOver);
  const id = `email ${mail.length}`;
  if (how === 'failed') return { email_id: id, status: 'failed', scheduled_at: null, error: 'Gmail: bad address' };
  if (how === 'lost') return { email_id: id, status: 'failed', scheduled_at: null, error: 'could not reach Gmail: timeout', maybe_sent: true };
  return { email_id: id, status: 'sent', scheduled_at: null, error: null };
};
outbound.queueApiEmail = async (_p, b, opts?: { handingOver?: () => void }) => {
  deliverTo(`notify ${b.to}`, opts?.handingOver);
  return { ids: [String(mail.length)], status: 'queued' };
};

beforeEach(() => {
  ids.clear();
  steps.clear();
  state = '{}';
  mostSaves = 0;
  made = [];
  failing = {};
  mail = [];
  answers = {};
});

// one attempt: the first, a retry, or waking after a delay
async function attempt(n = 1, over: Partial<RunRow> = {}) {
  const run = {
    id: '7', automation_id: '0000000001', version_id: '1', draft: false, dry_run: false, trigger: 'record', trigger_detail: {}, object_type_id: null,
    record_id: null, acts_as: 'automation', person_scopes: over.acts_as ? ['read', 'write'] : null, started_by: null, status: 'running', attempt: n, chain_depth: 0, parent_run_id: null, enrollment_id: null,
    input: null, state: JSON.parse(state), created_at: new Date(), ...over
  } as RunRow;
  return (await executeRun(run)).outcome;
}
const code = (body: string) => {
  source = `import { step, delay, branch, sleep, api, sendEmail, notify } from '@pcrm/automation';
    const task = async (name) => (await api.post('/v1/objects/tasks', { name })).id;
    export default async function run() { ${body} }`;
};
const output = (o: Awaited<ReturnType<typeof attempt>>) => {
  assert.equal(o.status, 'succeeded', JSON.stringify(o));
  return (o as { output: unknown }).output;
};
// the delay is over
const wake = () => {
  const s = JSON.parse(state);
  for (const k of Object.keys(s.delays)) s.delays[k] = new Date(Date.now() - 1000).toISOString();
  state = JSON.stringify(s);
};

test("a retried run makes the failed step's record, not the finished step's answer again", async () => {
  code(`const a = await step('A', () => task('a')); const b = await step('B', () => task('b')); return [a, b];`);
  failing = { b: 1 };
  assert.equal((await attempt()).status, 'failed');
  assert.deepEqual(output(await attempt(2)), ['id of a', 'id of b']);
  assert.deepEqual(made, ['a', 'b']);
});

test('a write that went through is not made again when its step is retried', async () => {
  code(`await step('A', () => task('a')); return await step('B', async () => [await task('b1'), await task('b2'), await task('b3')]);`);
  failing = { b3: 2 };
  assert.equal((await attempt()).status, 'failed');
  assert.equal((await attempt(2)).status, 'failed');
  assert.deepEqual(output(await attempt(3)), ['id of b1', 'id of b2', 'id of b3']);
  assert.deepEqual(made, ['a', 'b1', 'b2', 'b3']);
});

test('steps of the same name in a loop keep their own writes', async () => {
  code(`const out = []; for (const n of ['x', 'y', 'z']) out.push(await step('Task', async () => [await task(n + '1'), await task(n + '2')])); return out;`);
  failing = { y2: 1, z1: 1 };
  for (const n of [1, 2]) assert.equal((await attempt(n)).status, 'failed');
  assert.deepEqual(output(await attempt(3)), [['id of x1', 'id of x2'], ['id of y1', 'id of y2'], ['id of z1', 'id of z2']]);
  assert.deepEqual(made, ['x1', 'x2', 'y1', 'y2', 'z1', 'z2']);
});

test('steps running side by side keep their own writes', async () => {
  // each waits a different time before writing, so the steps overlap, and the
  // second run has other steps open around C than the first
  code(`const one = (n, ms) => step(n, async () => { await api.get('/v1/slow/' + ms); const first = await task(n + '1'); return [first, await api.get('/v1/slow/' + ms).then(() => task(n + '2'))]; });
    const r = await Promise.allSettled([one('A', 5), one('B', 40), one('C', 20)]);
    if (r.some((x) => x.status === 'rejected')) throw new Error('one failed');
    return r.map((x) => x.value);`);
  failing = { B2: 1, C2: 1 };
  assert.equal((await attempt()).status, 'failed');
  assert.deepEqual(output(await attempt(2)), [['id of A1', 'id of A2'], ['id of B1', 'id of B2'], ['id of C1', 'id of C2']]);
  assert.deepEqual([...made].sort(), ['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);
});

test('a step inside a step: each keeps its own writes', async () => {
  code(`return await step('Outer', async () => {
      const a = await task('a');
      const b = await step('Inner', async () => [await task('b1'), await task('b2')]);
      return [a, ...b, await task('c')];
    });`);
  failing = { b2: 1, c: 1 };
  for (const n of [1, 2]) assert.equal((await attempt(n)).status, 'failed');
  assert.deepEqual(output(await attempt(3)), ['id of a', 'id of b1', 'id of b2', 'id of c']);
  assert.deepEqual(made, ['a', 'b1', 'b2', 'c']);
});

test("a step's own retry does not repeat the writes that went through", async () => {
  code(`return await step('B', async () => [await task('b1'), await task('b2')], { retry: { attempts: 3, wait_ms: 1 } });`);
  failing = { b2: 2 };
  assert.deepEqual(output(await attempt()), ['id of b1', 'id of b2']);
  assert.deepEqual(made, ['b1', 'b2']);
});

test("a step's own retry does not repeat finished steps inside it", async () => {
  code(`const outer = (n) => step('Outer', async () => {
      const inner = []; for (const i of [1, 2]) inner.push(await step('Inner', () => task(n + i)));
      return [...inner, await task(n + '3')];
    }, { retry: { attempts: 2, wait_ms: 1 } });
    const all = [await outer('x'), await outer('y')];
    await step('Last', () => task('last'));
    return all;`);
  failing = { x3: 1, y2: 1, last: 1 };
  assert.equal((await attempt()).status, 'failed');
  assert.deepEqual(output(await attempt(2)), [['id of x1', 'id of x2', 'id of x3'], ['id of y1', 'id of y2', 'id of y3']]);
  assert.deepEqual(made, ['x1', 'x2', 'x3', 'y1', 'y2', 'y3', 'last']);
});

test('a run that wakes after a delay makes its later writes, and once', async () => {
  code(`await step('A', () => task('a')); await delay('Wait', '1 day'); return await step('B', async () => [await task('b1'), await task('b2')]);`);
  failing = { b2: 1 };
  assert.equal((await attempt()).status, 'waiting');
  wake();
  assert.equal((await attempt()).status, 'failed');
  assert.deepEqual(output(await attempt(2)), ['id of b1', 'id of b2']);
  assert.deepEqual(made, ['a', 'b1', 'b2']);
});

test('a delay inside a step: the writes before it are not made again', async () => {
  code(`await step('A', () => task('a')); return await step('B', async () => { const b = await task('b1'); await delay('Wait', '1 hour'); return [b, await task('b2')]; });`);
  assert.equal((await attempt()).status, 'waiting');
  wake();
  assert.deepEqual(output(await attempt()), ['id of b1', 'id of b2']);
  assert.deepEqual(made, ['a', 'b1', 'b2']);
});

// ---- runs that began before the ids were made from the step (write-ids.ts) ----

const ACTOR = 'user:00000000a1';
const TASKS = 'POST /v1/objects/tasks';
// a write the old code made: its id counted over the whole run
const oldWrite = (nth: number, name: string, finished = true) => {
  const sig = createHash('sha256').update(`${TASKS}#${nth}`).digest('hex').slice(0, 40);
  ids.set(`${ACTOR}|automation_api|run:7:${sig}`, { result: finished ? { status: 200, body: { id: `id of ${name}` } } : null, finished_at: finished ? new Date() : null, stale: !finished });
  made.push(name);
};
const past = (...rows: [string, string, string, number?][]) =>
  rows.forEach(([name, kind, status, step], i) => steps.set(i + 1, { seq: i + 1, name, kind, status, summary: step ? { step } : {} }));
const AB = `const a = await step('A', () => task('a')); const b = await step('B', async () => [await task('b1'), await task('b2')]); return [a, ...b];`;
const doneA = () => {
  state = JSON.stringify({ steps: { 'step:A#1': 'id of a' } });
  oldWrite(1, 'a');
};

test("an older run whose failed step wrote nothing makes that step's records", async () => {
  code(AB);
  doneA();
  past(['A', 'step', 'ok'], [TASKS, 'api', 'ok', 1], ['B', 'step', 'failed'], [TASKS, 'api', 'failed', 3]);
  failing = { b2: 1 };
  // it goes on with the new ids, on later attempts too
  assert.equal((await attempt(2)).status, 'failed');
  assert.deepEqual(output(await attempt(3)), ['id of a', 'id of b1', 'id of b2']);
  assert.deepEqual(made, ['a', 'b1', 'b2']);
});

test('an older run waiting on a delay makes its later writes', async () => {
  code(`await step('A', () => task('a')); await delay('Wait', '1 day'); return await step('B', () => task('b'));`);
  state = JSON.stringify({ steps: { 'step:A#1': 'id of a' }, delays: { 'delay:Wait#1': new Date(Date.now() - 1000).toISOString() } });
  oldWrite(1, 'a');
  past(['A', 'step', 'ok'], [TASKS, 'api', 'ok', 1], ['Wait', 'delay', 'waiting']);
  assert.equal(output(await attempt()), 'id of b');
  assert.deepEqual(made, ['a', 'b']);
});

test('an older run does not repeat a write its unfinished step made', async () => {
  code(`return await step('B', async () => [await task('b1'), await task('b2')]);`);
  oldWrite(1, 'b1');
  past(['B', 'step', 'failed'], [TASKS, 'api', 'ok', 1], [TASKS, 'api', 'failed', 1]);
  failing = { b2: 1 };
  assert.equal((await attempt(2)).status, 'failed');
  assert.deepEqual(output(await attempt(3)), ['id of b1', 'id of b2']);
  assert.deepEqual(made, ['b1', 'b2']);
});

test('an older run stopped by a restart does not repeat a write that is not in its history', async () => {
  code(`return await step('B', () => task('b'));`);
  oldWrite(1, 'b');
  assert.equal(output(await attempt(2)), 'id of b');
  assert.deepEqual(made, ['b']);

  // it stopped during the write: nobody knows, so it is not made again
  ids.clear();
  steps.clear();
  state = '{}';
  mostSaves = 0;
  oldWrite(1, 'b', false);
  const r = await attempt(2);
  assert.match((r as { error: string }).error, /whether it saved anything is unknown/);
  assert.deepEqual(made, ['b', 'b']);
});

// ---- sendEmail() and notify() (send-once.ts) ----

const MAIL = `const email = (to, subject = 'Hi') => sendEmail({ as: '00000000b1', to, subject, html: 'Hello', record: { object: 'deals', id: '00000000d1' } });
  const tell = (to) => notify({ to, subject: 'News', text: 'Hello' });`;
const failed = (o: Awaited<ReturnType<typeof attempt>>, error: RegExp) => {
  assert.equal(o.status, 'failed', JSON.stringify(o));
  assert.match((o as { error: string }).error, error);
};

test('a person-started run retains its credential write limit when it wakes', async () => {
  code(`await delay('Wait', '1 day'); return await step('Write', () => task('later'));`);
  const run: Partial<RunRow> = { acts_as: adminId, person_scopes: ['read'], trigger: 'view' };
  assert.equal((await attempt(1, run)).status, 'waiting');
  wake();
  failed(await attempt(1, run), /needs the "write" scope/);
  assert.deepEqual(await attempt(1, { ...run, person_scopes: null }), {
    status: 'canceled', reason: 'this run has no saved credential scopes; start a new run'
  });
  assert.deepEqual(made, []);
  assert.equal(output(await attempt(1, { ...run, person_scopes: ['read', 'write'] })), 'id of later');
  assert.deepEqual(made, ['later']);
});

test('a live personal draft test needs a Super Admin before switching senders', async () => {
  for (const as of ['00000000b1', 'record_owner']) {
    code(`return await step('Tell', () => sendEmail({ as: '${as}', to: 'ana@example.com', subject: 'Hi', html: 'Hello', record: { object: 'deals', id: '00000000d1' } }));`);
    failed(await attempt(1, { acts_as: editorId, draft: true, trigger: 'test' }), /sends as other people needs a Super Admin/);
  }
  assert.deepEqual(mail, []);
});

test('a personal draft dry run can preview a send as another user without dispatching email', async () => {
  code(`${MAIL} return await step('Tell', () => email('ana@example.com'));`);
  assert.deepEqual(output(await attempt(1, { acts_as: editorId, draft: true, trigger: 'test', dry_run: true })), { dry_run: true });
  assert.deepEqual(mail, []);
});

test('a Super Admin can send as another user in a personal draft test', async () => {
  code(`${MAIL} return await step('Tell', () => email('ana@example.com'));`);
  output(await attempt(1, { acts_as: adminId, draft: true, trigger: 'test' }));
  assert.deepEqual(mail, ['email ana@example.com']);
});

test('a published automation sends as another user for whoever runs it', async () => {
  code(`${MAIL} return await step('Tell', () => email('ana@example.com'));`);
  output(await attempt(1, { acts_as: editorId, draft: false, trigger: 'view' }));
  assert.deepEqual(mail, ['email ana@example.com']);
});

test('an editor can send as themselves in a personal draft test', async () => {
  code(`${MAIL.replace("as: '00000000b1'", "as: 'self'")} return await step('Tell', () => email('sam@example.com'));`);
  output(await attempt(1, { acts_as: editorId, draft: true, trigger: 'test' }));
  assert.deepEqual(mail, ['email sam@example.com']);
});

test('an email and a notification go out once when the run is tried again', async () => {
  code(`${MAIL} return await step('Tell', async () => { const e = await email('ana@x.com'); const n = await tell('sam'); return [e, n, await task('t')]; });`);
  failing = { t: 2 };
  for (const n of [1, 2]) failed(await attempt(n), /t failed/);
  assert.deepEqual(output(await attempt(3)), [{ email_id: 'email 1', status: 'sent', scheduled_at: null, error: null }, { ids: ['2'], status: 'queued' }, 'id of t']);
  assert.deepEqual(mail, ['email ana@x.com', 'notify sam']);
});

test("a step's own retry does not send again", async () => {
  code(`${MAIL} return await step('Tell', async () => { await email('ana@x.com'); await tell('sam'); return task('t'); }, { retry: { attempts: 3, wait_ms: 1 } });`);
  failing = { t: 2 };
  assert.equal(output(await attempt()), 'id of t');
  assert.deepEqual(mail, ['email ana@x.com', 'notify sam']);
});

test('later steps, loops and a second email to the same person still send', async () => {
  code(`${MAIL} for (const n of [1, 2]) await step('Tell', async () => { await email('ana@x.com'); await email('ana@x.com', 'And'); await tell('sam'); await task('t' + n); }); await step('Last', () => email('ana@x.com'));`);
  failing = { t1: 1, t2: 1 };
  for (const n of [1, 2]) failed(await attempt(n), /failed/);
  output(await attempt(3));
  const round = ['email ana@x.com', 'email ana@x.com', 'notify sam'];
  assert.deepEqual(mail, [...round, ...round, 'email ana@x.com']);
});

test('people emailed side by side in one step each get theirs once, in any order', async () => {
  code(`${MAIL} return await step('All', async () => {
      const first = !(await api.get('/v1/slow/0')).again;
      await Promise.all(['a@x.com', 'b@x.com'].map(async (to, i) => { await api.get('/v1/slow/' + (run_attempt === 1 ? i * 30 : 30 - i * 30)); await email(to); }));
      return task('t');
    });`);
  source = source.replace('async function run() {', 'async function run(ctx) { const run_attempt = ctx.run.attempt;');
  answers = { 'email b@x.com': ['refused'] };
  failed(await attempt(1), /refused/);
  assert.equal(output(await attempt(2)), 'id of t');
  assert.deepEqual([...mail].sort(), ['email a@x.com', 'email b@x.com']);
});

test('a refusal before anything was sent can be tried again', async () => {
  code(`${MAIL} return await step('Tell', async () => { const e = await email('ana@x.com'); if (e.status === 'failed') throw new Error(e.error); await tell('sam'); return e.status; });`);
  answers = { 'email ana@x.com': ['refused', 'failed'], 'notify sam': ['refused'] };
  failed(await attempt(1), /email ana@x.com refused/);
  failed(await attempt(2), /Gmail: bad address/);
  failed(await attempt(3), /notify sam refused/);
  assert.equal(output(await attempt(4)), 'sent');
  assert.deepEqual(mail, ['email ana@x.com', 'notify sam']);
});

for (const how of ['lost', 'down'] as const) {
  test(`an email that may have gone out (${how}) is not sent again, and the run says so`, async () => {
    code(`${MAIL} return await step('Tell', () => email('ana@x.com'), { retry: { attempts: 2, wait_ms: 1 } });`);
    answers = { 'email ana@x.com': [how] };
    const first = await attempt(1);
    failed(first, /email may or may not have been sent.*not tried again.*Sent folder/);
    assert.equal((first as { retryable: boolean }).retryable, false);
    failed(await attempt(2), /may or may not have been sent/);
    assert.deepEqual(mail, ['email ana@x.com']);
  });
}

test('a notification that may have gone out is not sent again, and the run says so', async () => {
  code(`${MAIL} return await step('Tell', () => tell('sam'));`);
  answers = { 'notify sam': ['down'] };
  for (const n of [1, 2]) failed(await attempt(n), /notification may or may not have been sent.*not tried again/);
  assert.deepEqual(mail, ['notify sam']);
});

test('a server that stops while sending: not sent again', async () => {
  code(`${MAIL} return await step('Tell', async () => { await email('ana@x.com'); return task('t'); });`);
  failing = { t: 1 };
  failed(await attempt(1), /t failed/);
  // as it was during the send: begun, with no outcome
  for (const [k, r] of ids) if (k.includes('|automation_email|')) ids.set(k, { ...r, result: null, finished_at: null, stale: true });
  failed(await attempt(2), /may or may not have been sent/);
  assert.deepEqual(mail, ['email ana@x.com']);
});

test('a dry run sends nothing; a replay is a new run and sends', async () => {
  code(`${MAIL} return await step('Tell', async () => { await email('ana@x.com'); await tell('sam'); });`);
  output(await attempt(1, { dry_run: true }));
  assert.deepEqual(mail, []);
  state = '{}';
  output(await attempt());
  state = '{}';
  steps.clear();
  output(await attempt(1, { id: '8', trigger: 'replay' }));
  assert.deepEqual(mail, ['email ana@x.com', 'notify sam', 'email ana@x.com', 'notify sam']);
});

// runs whose email went out before there were ids for it: only history knows
const oldSend = (seq: number, kind: 'email' | 'notify', to: unknown, step: number, status = 'sent') =>
  steps.set(seq, { seq, name: kind, kind, status: 'ok', summary: { step, ...(kind === 'email' ? { status } : { recipients: 1 }) }, to });

test('an older run does not repeat what its unfinished step sent', async () => {
  code(`${MAIL} return await step('Tell', async () => { const e = await email('ana@x.com'); await tell(['sam']); await email('bo@x.com'); await task('t'); return e.status; });`);
  past(['Tell', 'step', 'failed']);
  oldSend(2, 'email', 'ana@x.com', 1);
  oldSend(3, 'notify', ['sam'], 1);
  failing = { t: 1 };
  failed(await attempt(2), /t failed/);
  assert.equal(output(await attempt(3)), 'sent');
  assert.deepEqual(mail, ['email bo@x.com']);
});

test('an older run whose email failed without a clear answer does not send it again', async () => {
  code(`${MAIL} return await step('Tell', () => email('ana@x.com'));`);
  past(['Tell', 'step', 'failed']);
  oldSend(2, 'email', 'ana@x.com', 1, 'failed');
  failed(await attempt(2), /may or may not have been sent/);
  assert.deepEqual(mail, []);
});

test('an older run still sends in later steps what a finished step sent before', async () => {
  code(`${MAIL} for (const n of [1, 2]) await step('Tell', () => email('ana@x.com')); await step('Last', () => email('ana@x.com'));`);
  // the first Tell failed after sending, was tried again and finished
  state = JSON.stringify({ steps: { 'step:Tell#1': null } });
  past(['Tell', 'step', 'failed']);
  oldSend(2, 'email', 'ana@x.com', 1);
  steps.set(3, { seq: 3, name: 'Tell', kind: 'step', status: 'ok', summary: {} });
  oldSend(4, 'email', 'ana@x.com', 3);
  output(await attempt(3));
  assert.deepEqual(mail, ['email ana@x.com', 'email ana@x.com']);
});

test('steps side by side save one at a time and both results are kept', async () => {
  code(`return Promise.all([step('First', () => 1), step('Second', () => 2)]);`);
  assert.deepEqual(output(await attempt(1, { draft: true, dry_run: true, trigger: 'test' })), [1, 2]);
  assert.equal(mostSaves, 1);
  assert.deepEqual(JSON.parse(state).steps, { 'step:First#1': 1, 'step:Second#1': 2 });
});

test('a step result of several MB is saved and not made again', async () => {
  code(`const big = await step('Big', () => 'x'.repeat(3000000));
        for (let i = 0; i < 60; i++) await branch('Branch', true);
        return big.length;`);
  assert.equal(output(await attempt()), 3000000);
  code(`return (await step('Big', () => { throw new Error('ran again'); })).length;`);
  assert.equal(output(await attempt(2)), 3000000);
});

test('results over 20 MB together fail with a clear message and keep the earlier ones', async () => {
  code(`await step('First', () => 'x'.repeat(12000000));
        await step('Second', () => 'x'.repeat(12000000));`);
  const r = await attempt();
  assert.match(r.status === 'failed' ? r.error : '', /over 20 MB together/);
  assert.deepEqual(Object.keys(JSON.parse(state).steps), ['step:First#1']);
});
