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
  onCall: (op: string, args: unknown, signal: AbortSignal) => Promise<unknown>;
}

export type SandboxResult =
  | { ok: true; value: unknown; cpuMs: number }
  | { ok: false; error: string; suspended?: boolean; stack?: string; crashed?: boolean; timedOut?: boolean };

const CHILD = fileURLToPath(new URL('./sandbox-child.ts', import.meta.url));
const BASE_SIZE = Math.max(1, Number(process.env.AUTOMATION_SANDBOXES ?? 2));
// nested runs (an automation calling another and waiting) may borrow more
const MAX_SIZE = Math.max(BASE_SIZE, Number(process.env.AUTOMATION_SANDBOXES_MAX ?? 8));
const DEFAULT_MEMORY_MB = Number(process.env.AUTOMATION_MEMORY_MB ?? 128);
const DEFAULT_CPU_MS = Number(process.env.AUTOMATION_CPU_MS ?? 30_000);

const MAX_OPERATIONS = 2000;
const MAX_IN_FLIGHT = 16;
const MAX_HOST_IN_FLIGHT = 128;
let hostInFlight = 0;

interface ActiveJob {
  job: SandboxJob;
  resolve: (r: SandboxResult) => void;
  timer: NodeJS.Timeout;
  abort: AbortController;
  calls: number;
  pending: Set<Promise<void>>;
}

interface Slot {
  child: ChildProcess;
  ready: Promise<void>;
  active: ActiveJob | null;
  idleTimer: NodeJS.Timeout | null;
}

const slots: Slot[] = [];
const waiting: { job: SandboxJob; resolve: (r: SandboxResult) => void; nested: boolean }[] = [];
let stopped = false;

function spawn(): Slot {
  const child = fork(CHILD, [], {
    execArgv: ['--import', 'tsx', '--no-node-snapshot'],
    // nothing secret: no database URL, no keys
    env: { PATH: process.env.PATH ?? '', NODE_ENV: process.env.NODE_ENV ?? 'production' },
    serialization: 'json',
    stdio: ['ignore', 'inherit', 'inherit', 'ipc']
  });
  let markReady: () => void = () => undefined;
  const slot: Slot = { child, ready: new Promise((r) => (markReady = r)), active: null, idleTimer: null };
  child.on('message', (m: { type: string; runId?: string; callId?: number; op?: string; args?: unknown; ok?: boolean; value?: unknown; error?: string; suspended?: boolean; stack?: string; cpuMs?: number }) => {
    if (m.type === 'ready') return markReady();
    const active = slot.active;
    if (!active || m.runId !== active.job.runId) return;
    if (m.type === 'call') {
      const error = ++active.calls > MAX_OPERATIONS
        ? `a run can make at most ${MAX_OPERATIONS} host operations`
        : active.pending.size >= MAX_IN_FLIGHT
          ? `a run can have at most ${MAX_IN_FLIGHT} host operations in flight`
          : hostInFlight >= MAX_HOST_IN_FLIGHT ? 'too many automation host operations in flight' : null;
      if (error) {
        child.kill('SIGKILL');
        settle(slot, { ok: false, error });
        return;
      }
      hostInFlight++;
      const reply = (msg: Record<string, unknown>) => {
        if (slot.active === active && child.connected) child.send({ type: 'reply', callId: m.callId, ...msg }, () => {});
      };
      const work = Promise.resolve().then(() => {
        active.abort.signal.throwIfAborted();
        return active.job.onCall(m.op!, m.args, active.abort.signal);
      }).then(
        (value) => reply({ ok: true, value: value ?? null }),
        (err: Error & { code?: string; status?: number; details?: unknown }) => reply({
          ok: false, error: { message: err?.message ?? String(err), code: err?.code, status: err?.status, details: err?.details }
        })
      ).finally(() => {
        hostInFlight--;
        active.pending.delete(work);
      });
      active.pending.add(work);
      return;
    }
    if (m.type === 'done') {
      settle(slot, m.ok ? { ok: true, value: m.value, cpuMs: m.cpuMs ?? 0 } : { ok: false, error: m.error ?? 'failed', suspended: m.suspended, stack: m.stack });
    }
  });
  child.on('exit', () => {
    const i = slots.indexOf(slot);
    if (i >= 0) slots.splice(i, 1);
    settle(slot, { ok: false, error: 'the sandbox stopped unexpectedly (usually too much memory)', crashed: true });
    pump();
  });
  slots.push(slot);
  return slot;
}

function settle(slot: Slot, r: SandboxResult) {
  const active = slot.active;
  if (!active) return;
  clearTimeout(active.timer);
  slot.active = null;
  active.abort.abort();
  // Cancel queued work and waits. Already submitted I/O must settle before the
  // engine records the outcome, so a late checkpoint cannot restore cleared state.
  void Promise.allSettled(active.pending).then(() => active.resolve(r));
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
    slot.child.kill('SIGKILL');
    settle(slot, { ok: false, error: `the run took longer than ${Math.round(job.timeoutMs / 1000)} seconds and was stopped`, timedOut: true });
  }, job.timeoutMs);
  const active = { job, resolve, timer, abort: new AbortController(), calls: 0, pending: new Set<Promise<void>>() };
  slot.active = active;
  void slot.ready.then(() => {
    if (slot.active !== active) return;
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
