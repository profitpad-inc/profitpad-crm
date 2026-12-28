import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// A pool of sandbox processes (sandbox-child.ts). Each runs one automation at
// a time; a crash, an out-of-memory stop or a timeout costs only that process,
// which is replaced. The API process answers the sandbox's calls (onCall)
// with the run's own identity and checks.
//
// docs/automations.md planned a separate container; a child process gives the
// same isolation from the API process (its own heap, no secrets, no database)
// without changing the install. Moving it out later only changes the transport.

export interface SandboxJob {
  runId: string;
  code: string;
  ctx: unknown;
  timeoutMs: number;
  memoryMb?: number;
  cpuMs?: number;
  // signal: aborted once the run is over, for calls nobody waits for anymore
  onCall: (op: string, args: unknown, signal: AbortSignal) => Promise<unknown>;
}

export type SandboxResult =
  | { ok: true; value: unknown; cpuMs: number }
  | { ok: false; error: string; suspended?: boolean; stack?: string; crashed?: boolean; timedOut?: boolean };

// compiled in the image (compile.mjs), as it is in development
const COMPILED = import.meta.url.endsWith('.js');
export const CHILD = fileURLToPath(new URL(COMPILED ? './sandbox-child.js' : './sandbox-child.ts', import.meta.url));
const BASE_SIZE = Math.max(1, Number(process.env.AUTOMATION_SANDBOXES ?? 2));
// nested runs (an automation calling another and waiting) may borrow more
const MAX_SIZE = Math.max(BASE_SIZE, Number(process.env.AUTOMATION_SANDBOXES_MAX ?? 8));
const DEFAULT_MEMORY_MB = Number(process.env.AUTOMATION_MEMORY_MB ?? 128);
const DEFAULT_CPU_MS = Number(process.env.AUTOMATION_CPU_MS ?? 30_000);

// What one run may ask of the API process. Calls over the first two limits
// wait their turn; code that keeps calling past the last one gets errors.
const MAX_AT_ONCE = 16;
const MAX_AT_ONCE_ALL_RUNS = 128;
const MAX_MESSAGES = 20_000;
// bookkeeping, not work: never waits in line
const LIGHT = new Set(['log', 'wait', 'step_begin', 'step_end', 'branch', 'delay']);
// how long a finished run waits for calls it started without awaiting them
const SETTLE_MS = 30_000;

interface ActiveJob {
  job: SandboxJob;
  resolve: (r: SandboxResult) => void;
  timer: NodeJS.Timeout;
  abort: AbortController;
  messages: number;
  running: number;
  // calls waiting their turn; dropped when the run is stopped
  queue: { start: () => void; drop: () => void }[];
  // calls that must be done before the run's outcome is written
  pending: Set<Promise<void>>;
}

interface Slot {
  child: ChildProcess;
  ready: Promise<void>;
  active: ActiveJob | null;
  idleTimer: NodeJS.Timeout | null;
}

const slots: Slot[] = [];
// running, or finished and waiting for its last calls
const active = new Set<ActiveJob>();
let runningCalls = 0;
const waiting: { job: SandboxJob; resolve: (r: SandboxResult) => void; nested: boolean }[] = [];
let stopped = false;

function spawn(): Slot {
  const child = fork(CHILD, [], {
    execArgv: [...(COMPILED ? [] : ['--import', 'tsx']), '--no-node-snapshot'],
    // nothing secret: no database URL, no keys
    env: { PATH: process.env.PATH ?? '', NODE_ENV: process.env.NODE_ENV ?? 'production' },
    serialization: 'json',
    stdio: ['ignore', 'inherit', 'inherit', 'ipc']
  });
  let markReady: () => void = () => undefined;
  const slot: Slot = { child, ready: new Promise((r) => (markReady = r)), active: null, idleTimer: null };
  child.on('message', (m: { type: string; runId?: string; callId?: number; op?: string; args?: unknown; ok?: boolean; value?: unknown; error?: string; suspended?: boolean; stack?: string; cpuMs?: number }) => {
    if (m.type === 'ready') return markReady();
    const run = slot.active;
    if (!run || m.runId !== run.job.runId) return;
    if (m.type === 'call') return handleCall(slot, run, m.callId!, m.op!, m.args);
    if (m.type === 'done') {
      settle(slot, m.ok ? { ok: true, value: m.value, cpuMs: m.cpuMs ?? 0 } : { ok: false, error: m.error ?? 'failed', suspended: m.suspended, stack: m.stack }, false);
    }
  });
  child.on('exit', () => {
    const i = slots.indexOf(slot);
    if (i >= 0) slots.splice(i, 1);
    settle(slot, { ok: false, error: 'the sandbox stopped unexpectedly (usually too much memory)', crashed: true }, true);
    pump();
  });
  slots.push(slot);
  return slot;
}

function handleCall(slot: Slot, run: ActiveJob, callId: number, op: string, args: unknown) {
  const reply = (msg: Record<string, unknown>) => {
    if (slot.active === run && slot.child.connected) slot.child.send({ type: 'reply', callId, ...msg }, () => undefined);
  };
  if (++run.messages > MAX_MESSAGES) {
    reply({ ok: false, error: { message: `a run can make at most ${MAX_MESSAGES} calls, steps and log lines together`, status: 400 } });
    return;
  }
  const answer = () => run.job.onCall(op, args, run.abort.signal).then(
    (value) => reply({ ok: true, value: value ?? null }),
    (err: Error & { code?: string; status?: number; details?: unknown }) => reply({
      ok: false, error: { message: err?.message ?? String(err), code: err?.code, status: err?.status, details: err?.details }
    })
  );
  let work: Promise<void>;
  if (LIGHT.has(op)) work = answer();
  else {
    // a run waiting for another one does not hold a place the other may need
    const counts = op === 'run_automation' ? 0 : 1;
    work = new Promise((done) => {
      run.queue.push({
        start: () => {
          run.running++;
          runningCalls += counts;
          void answer().finally(() => {
            run.running--;
            runningCalls -= counts;
            done();
            startCalls();
          });
        },
        drop: done
      });
    });
    startCalls();
  }
  if (op === 'wait' || op === 'run_automation') return;
  run.pending.add(work);
  void work.finally(() => run.pending.delete(work));
}

function startCalls() {
  for (const run of active) {
    while (run.queue.length && run.running < MAX_AT_ONCE && runningCalls < MAX_AT_ONCE_ALL_RUNS) run.queue.shift()!.start();
  }
}

// The run is over. Its outcome is given once the calls it made are done, so a
// late checkpoint cannot come after it. stop: the run was cut off, so calls
// still in line are dropped. Runs it started are not waited for.
function settle(slot: Slot, r: SandboxResult, stop: boolean) {
  const run = slot.active;
  if (!run) return;
  clearTimeout(run.timer);
  slot.active = null;
  if (stop) for (const q of run.queue.splice(0)) q.drop();
  let limit: NodeJS.Timeout | undefined;
  const late = new Promise<void>((done) => (limit = setTimeout(done, stopped ? 1000 : SETTLE_MS)));
  void Promise.race([Promise.all(run.pending), late]).then(() => {
    clearTimeout(limit);
    for (const q of run.queue.splice(0)) q.drop();
    active.delete(run);
    run.abort.abort();
    run.resolve(r);
  });
  if (!slot.child.killed && slot.child.connected) scheduleIdle(slot);
  pump();
}

// extra processes (above BASE_SIZE) go away after a minute unused
function scheduleIdle(slot: Slot) {
  if (slot.idleTimer) clearTimeout(slot.idleTimer);
  slot.idleTimer = setTimeout(() => {
    if (!slot.active && slots.length > BASE_SIZE) slot.child.kill();
  }, 60_000);
  slot.idleTimer.unref();
}

function start(slot: Slot, job: SandboxJob, resolve: (r: SandboxResult) => void) {
  if (slot.idleTimer) clearTimeout(slot.idleTimer);
  const timer = setTimeout(() => {
    // over its time: the process is killed and replaced
    slot.child.kill('SIGKILL');
    settle(slot, { ok: false, error: `the run took longer than ${Math.round(job.timeoutMs / 1000)} seconds and was stopped`, timedOut: true }, true);
  }, job.timeoutMs);
  const run: ActiveJob = { job, resolve, timer, abort: new AbortController(), messages: 0, running: 0, queue: [], pending: new Set() };
  slot.active = run;
  active.add(run);
  void slot.ready.then(() => {
    if (slot.active !== run) return;
    slot.child.send({ type: 'run', runId: job.runId, code: job.code, ctx: job.ctx, memoryMb: job.memoryMb ?? DEFAULT_MEMORY_MB, cpuMs: job.cpuMs ?? DEFAULT_CPU_MS });
  });
}

function pump() {
  while (!stopped && waiting.length) {
    let slot = slots.find((s) => !s.active && !s.child.killed && s.child.connected);
    const next = waiting[0];
    if (!slot && slots.length < (next.nested ? MAX_SIZE : BASE_SIZE)) slot = spawn();
    if (!slot) return;
    waiting.shift();
    start(slot, next.job, next.resolve);
  }
}

// nested: a run waiting on this one holds a process, so this may borrow one
// beyond the usual pool size rather than wait behind it
export function runInSandbox(job: SandboxJob, nested = false): Promise<SandboxResult> {
  if (stopped) return Promise.resolve({ ok: false, error: 'the server is shutting down' });
  return new Promise((resolve) => {
    waiting.push({ job, resolve, nested });
    if (nested) waiting.sort((a, b) => Number(b.nested) - Number(a.nested));
    pump();
  });
}

export const sandboxBusy = () => slots.filter((s) => s.active).length;
export const sandboxCapacity = () => BASE_SIZE;

export function stopSandboxes() {
  stopped = true;
  for (const s of slots) s.child.kill();
  for (const w of waiting.splice(0)) w.resolve({ ok: false, error: 'the server is shutting down' });
}
