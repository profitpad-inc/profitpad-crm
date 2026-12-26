// Checks an answer against a form's custom pattern in a worker, because some
// patterns take ages on some answers and would freeze the page. null: not
// known (it took too long, or this website does not allow workers); the API
// checks every answer again when the form is sent.

const LIMIT_MS = 1000;
const SOURCE = `onmessage = (e) => {
  let ok = null;
  try { ok = new RegExp('^(?:' + e.data.pattern + ')$').test(e.data.value); } catch {}
  postMessage({ id: e.data.id, ok });
};`;

let url: string | null = null;
let worker: Worker | null = null;
let blocked = false;
let lastId = 0;
const waiting = new Map<number, (ok: boolean | null) => void>();
const slow = new Set<string>();

function stop(): void {
  worker?.terminate();
  worker = null;
  for (const done of [...waiting.values()]) done(null);
}

function start(): Worker | null {
  if (worker || blocked) return worker;
  try {
    url ??= URL.createObjectURL(new Blob([SOURCE], { type: 'text/javascript' }));
    worker = new Worker(url);
    worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean | null }>) => waiting.get(e.data.id)?.(e.data.ok);
    worker.onerror = () => {
      blocked = true;
      stop();
    };
  } catch {
    blocked = true;
  }
  return worker;
}

export function patternMatches(pattern: string, value: string): Promise<boolean | null> {
  const w = slow.has(pattern) ? null : start();
  if (!w) return Promise.resolve(null);
  return new Promise((resolve) => {
    const id = ++lastId;
    const timer = setTimeout(() => {
      slow.add(pattern);
      stop();
    }, LIMIT_MS);
    waiting.set(id, (ok) => {
      clearTimeout(timer);
      waiting.delete(id);
      resolve(ok);
    });
    w.postMessage({ id, pattern, value });
  });
}
