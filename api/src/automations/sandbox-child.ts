import ivm from 'isolated-vm';

// The sandbox process (sandbox.ts forks it): runs one automation at a time in
// a fresh V8 isolate with a memory limit and a CPU budget. It has no database
// credentials and no secrets in its environment, and the isolate has no
// network, files, timers or Node APIs: its only way out is __host, which
// sends each call to the API process over IPC and waits for the answer.

interface RunMessage { type: 'run'; runId: string; code: string; ctx: unknown; memoryMb: number; cpuMs: number }
interface ReplyMessage { type: 'reply'; callId: number; ok: boolean; value?: unknown; error?: { message: string; code?: string; status?: number; details?: unknown } }

const pending = new Map<number, (r: ReplyMessage) => void>();
let nextCall = 1;

const send = (m: unknown) => process.send!(m);

function call(runId: string, op: string, argsJson: string): Promise<string> {
  const callId = nextCall++;
  return new Promise((resolve) => {
    pending.set(callId, (r) => resolve(JSON.stringify(r.ok ? { value: r.value ?? null } : { error: r.error })));
    send({ type: 'call', runId, callId, op, args: JSON.parse(argsJson) });
  });
}

// Runs inside the isolate. __call is the only bridge; the kit is what
// `import ... from '@pcrm/automation'` gives the code.
const BOOTSTRAP = String.raw`
const __call = (op, args) => __host.apply(undefined, [op, JSON.stringify(args === undefined ? null : args)], { result: { promise: true } })
  .then((s) => {
    const r = JSON.parse(s);
    if (r.error) {
      const e = new Error(r.error.message);
      if (r.error.code) e.code = r.error.code;
      if (r.error.status) e.status = r.error.status;
      if (r.error.details) e.details = r.error.details;
      throw e;
    }
    return r.value;
  });
const __SUSPEND = '__PCRM_SUSPEND__';
const __text = (v) => { try { return typeof v === 'string' ? v : JSON.stringify(v); } catch (e) { return String(v); } };
const __counts = new Map();
const __key = (kind, name) => { const k = kind + ':' + name; const n = (__counts.get(k) || 0) + 1; __counts.set(k, n); return k + '#' + n; };
const __kit = {
  async step(name, fn, opts) {
    if (typeof name !== 'string' || !name) throw new Error('step needs a name: step("Find owner", async () => ...)');
    if (typeof fn !== 'function') throw new Error('step("' + name + '") needs a function');
    const o = opts || {};
    const key = __key('step', name);
    const begin = await __call('step_begin', { key, name });
    if (begin.replay) return begin.result;
    const attempts = Math.max(1, Math.min(5, (o.retry && o.retry.attempts) || 1));
    let lastError;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const value = await fn();
        let kept;
        if (typeof o.keep === 'function') {
          try { kept = o.keep(value); } catch (e) { kept = { keep_failed: String(e && e.message || e) }; }
        }
        await __call('step_end', { key, name, ok: true, value: value === undefined ? null : value, kept: kept === undefined ? null : kept, attempt });
        return value;
      } catch (e) {
        if (e && e.message === __SUSPEND) throw e;
        lastError = e;
        if (attempt < attempts) await __call('wait', { ms: Math.min(30000, ((o.retry && o.retry.wait_ms) || 2000) * attempt) });
      }
    }
    await __call('step_end', { key, name, ok: false, error: String(lastError && lastError.message || lastError), code: lastError && lastError.code || null, status: lastError && lastError.status || null, attempt: attempts });
    throw lastError;
  },
  async delay(name, wait) {
    const key = __key('delay', name);
    const r = await __call('delay', { key, name, wait });
    if (r && r.suspend) throw new Error(__SUSPEND);
  },
  async branch(name, cond, paths) {
    const key = __key('branch', name);
    const value = typeof cond === 'function' ? await cond() : cond;
    const taken = await __call('branch', { key, name, value: !!value });
    const p = paths || {};
    const fn = taken ? p.yes : p.no;
    return typeof fn === 'function' ? await fn() : taken;
  },
  query: (name, params) => __call('query', { name, params: params || {} }),
  api: {
    get: (path, query) => __call('api', { method: 'GET', path, query: query || null }),
    post: (path, body) => __call('api', { method: 'POST', path, body: body === undefined ? null : body }),
    patch: (path, body) => __call('api', { method: 'PATCH', path, body: body === undefined ? null : body }),
    put: (path, body) => __call('api', { method: 'PUT', path, body: body === undefined ? null : body }),
    delete: (path) => __call('api', { method: 'DELETE', path })
  },
  connection: (name) => ({
    fetch: (url, o) => __call('fetch', Object.assign({}, o || {}, { url, connection: name })),
    // a webhook_url connection: the stored address is the secret, so none is given
    post: (data, o) => __call('fetch', Object.assign({}, o || {}, typeof data === 'string' ? { body: data } : { json: data === undefined ? {} : data }, { method: 'POST', url: null, connection: name, webhook: true }))
  }),
  fetch: (url, o) => __call('fetch', Object.assign({}, o || {}, { url })),
  ai: (prompt, o) => __call('ai', Object.assign({}, o || {}, { prompt })),
  notify: (o) => __call('notify', o || {}),
  sendEmail: (o) => __call('send_email', o || {}),
  sendText: (o) => __call('send_text', o || {}),
  runAutomation: (key, input, o) => __call('run_automation', Object.assign({}, o || {}, { key, input: input === undefined ? null : input })),
  scheduleRun: (at, payload) => __call('schedule_run', { at, payload: payload === undefined ? null : payload }),
  sleep: (ms) => __call('wait', { ms }),
  log: (...args) => __call('log', { level: 'log', args: args.map(__text) })
};
const console = {
  log: (...a) => { __call('log', { level: 'log', args: a.map(__text) }).catch(() => {}); },
  info: (...a) => { __call('log', { level: 'info', args: a.map(__text) }).catch(() => {}); },
  warn: (...a) => { __call('log', { level: 'warn', args: a.map(__text) }).catch(() => {}); },
  error: (...a) => { __call('log', { level: 'error', args: a.map(__text) }).catch(() => {}); }
};
const __require = (name) => {
  if (name === '@pcrm/automation') return __kit;
  throw new Error('automations can only import @pcrm/automation');
};
`;

let busy = false;

async function run(m: RunMessage) {
  busy = true;
  let isolate: ivm.Isolate | null = null;
  let cpuTimer: NodeJS.Timeout | null = null;
  try {
    isolate = new ivm.Isolate({ memoryLimit: m.memoryMb });
    const context = await isolate.createContext();
    const jail = context.global;
    await jail.set('__host', new ivm.Reference((op: string, args: string) => call(m.runId, op, args)));
    await context.eval(BOOTSTRAP, { timeout: 1000 });
    const iso = isolate;
    cpuTimer = setInterval(() => {
      try {
        if (Number(iso.cpuTime) / 1e6 > m.cpuMs) iso.dispose();
      } catch {
        // already disposed
      }
    }, 100);
    const program = `(async () => {
      const module = { exports: {} };
      (function (require, exports, module) {\n${m.code}\n})(__require, module.exports, module);
      const main = module.exports.default;
      if (typeof main !== 'function') throw new Error('the default export must be a function: export default async function run(ctx) {...}');
      const out = await main(${JSON.stringify(m.ctx)});
      return JSON.stringify(out === undefined ? null : out);
    })()`;
    // CPU time is watched by cpuTimer above (the isolate runs on its own
    // thread); the API process kills this one if the run takes too long overall
    const result = await context.eval(program, { promise: true, filename: 'automation.js' });
    send({ type: 'done', runId: m.runId, ok: true, value: JSON.parse(result as string), cpuMs: Math.round(Number(isolate.cpuTime) / 1e6) });
  } catch (err) {
    const e = err as Error & { code?: string };
    let message = e?.message ?? String(err);
    if (/disposed/i.test(message)) message = 'the automation used more memory or CPU time than allowed and was stopped';
    if (/timed out/i.test(message)) message = 'the automation ran too long without waiting for anything and was stopped';
    send({ type: 'done', runId: m.runId, ok: false, error: message, suspended: message === '__PCRM_SUSPEND__', stack: e?.stack?.split('\n').slice(0, 6).join('\n') });
  } finally {
    if (cpuTimer) clearInterval(cpuTimer);
    try {
      if (isolate && !isolate.isDisposed) isolate.dispose();
    } catch {
      // ignore
    }
    busy = false;
    // replies still on their way for this run are dropped
    pending.clear();
  }
}

process.on('message', (m: RunMessage | ReplyMessage) => {
  if (m.type === 'run') {
    if (busy) send({ type: 'done', runId: m.runId, ok: false, error: 'sandbox busy' });
    else void run(m);
  } else if (m.type === 'reply') {
    const r = pending.get(m.callId);
    if (r) {
      pending.delete(m.callId);
      r(m);
    }
  }
});
process.on('disconnect', () => process.exit(0));
send({ type: 'ready' });
