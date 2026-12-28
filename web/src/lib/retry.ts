// When the CRM cannot be reached: how long to wait before asking again, and
// what counts as not reached. No imports here: the API's tests check this file too.

const FIRST_MS = 2_000;
export const RETRY_MAX_MS = 30_000;

// 2 s, 4 s, 8 s ... up to max, each shortened by up to half at random, so that
// everyone who lost the CRM at the same moment does not come back at the same moment
export function retryWait(tries: number, max = RETRY_MAX_MS, random: () => number = Math.random): number {
  const full = Math.min(max, FIRST_MS * 2 ** Math.min(tries, 20));
  return Math.round(full * (0.5 + random() / 2));
}

// An answer that did not come from the CRM's API: its proxy says the API is not
// there (it restarts during an update). The API's own answers are JSON.
export const isProxyDown = (status: number, contentType: string | null): boolean =>
  (status === 502 || status === 503 || status === 504) && !contentType?.includes('json');

// What an answer about the live updates' stream (lib/live-stream.ts) means: open it, ask again later, or stop
export function afterAnswer(status: number): 'open' | 'later' | 'stop' {
  if (status === 200) return 'open';
  return status === 408 || status === 429 || status >= 500 ? 'later' : 'stop';
}

// Requests that only read, so asking again can never do something twice: GET, QUERY,
// and the few reads that are a POST because of their size
const READ_POST = /^\/v1\/(objects\/[^/]+\/batch\/read|comments\/counts|views\/[^/]+\/queries\/[^/]+)$/;
export function isRead(method: string, path: string): boolean {
  if (method === 'GET' || method === 'QUERY') return true;
  return method === 'POST' && READ_POST.test(path.split('?')[0]!);
}

// Resolves when it is worth asking again: the wait is over, the connection came
// back, or someone returned to the tab. A tab nobody looks at waits until then.
export function waitToRetry(tries: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    let due = false;
    const finish = () => {
      clearTimeout(timer);
      window.removeEventListener('online', finish);
      document.removeEventListener('visibilitychange', onVisible);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const onVisible = () => { if (due && document.visibilityState === 'visible') finish(); };
    const timer = setTimeout(() => {
      due = true;
      if (document.visibilityState === 'visible') finish();
    }, retryWait(tries));
    window.addEventListener('online', finish);
    document.addEventListener('visibilitychange', onVisible);
    signal?.addEventListener('abort', finish);
  });
}
