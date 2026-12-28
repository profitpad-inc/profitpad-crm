// The queue in front of view queries (views.ts). Reports can keep the database
// busy for seconds: only a few run at once, so the rest of the connections stay
// free for record pages. When a place comes free, the next one is of whoever
// has the fewest running, then the one that waited longest, so one dashboard
// with many charts does not hold up everyone else's.
//
// Someone who asks for a run that still waits shares it. It has not started, so
// it sees everything saved before they asked. A run that has started is never
// shared: it may have missed their last save.

export class QueueTimeout extends Error {}

interface Waiting {
  key: string;
  who: string;
  // until when the caller who waits longest will wait
  deadline: number;
  callers: number;
  // more than one caller: each gets rows of their own to change
  shared: boolean;
  start: () => void;
}

export interface QueueOptions<T> {
  // same key, same result: the query, its values and the caller's access
  key: string;
  who: string;
  // how long this caller waits for the run to start (Infinity: as long as it
  // takes); rejects with QueueTimeout after it
  waitMs: number;
  signal?: AbortSignal;
  // deadline: what is left of the wait (a Date.now() time), for a run that
  // waits for something more, a connection, before it really starts
  run: (deadline: number) => Promise<T>;
}

export function createQueue(limit: number) {
  const waiting: (Waiting & { result: Promise<unknown>; started: Promise<void> })[] = [];
  const running = new Map<string, number>();
  let active = 0;

  const remove = (w: (typeof waiting)[number]) => {
    const i = waiting.indexOf(w);
    if (i >= 0) waiting.splice(i, 1);
  };

  const next = () => {
    while (active < limit && waiting.length) {
      let pick = waiting[0];
      for (const w of waiting) if ((running.get(w.who) ?? 0) < (running.get(pick.who) ?? 0)) pick = w;
      remove(pick);
      pick.start();
    }
  };

  function add<T>(o: QueueOptions<T>): Promise<T> {
    const deadline = Date.now() + o.waitMs;
    let w = waiting.find((x) => x.key === o.key);
    if (w) {
      w.shared = true;
      w.deadline = Math.max(w.deadline, deadline);
    } else {
      let resolve!: (v: T) => void;
      let stop!: (err: Error) => void;
      let begin!: () => void;
      const result = new Promise<T>((res, rej) => { resolve = res; stop = rej; });
      // whoever waits hears of an error through their own promise below
      result.catch(() => undefined);
      const entry: (typeof waiting)[number] = {
        key: o.key, who: o.who, deadline, callers: 0, shared: false, result,
        started: new Promise<void>((r) => { begin = r; }),
        start: () => {
          begin();
          active++;
          running.set(o.who, (running.get(o.who) ?? 0) + 1);
          // never throws here: a run that fails at once is a rejected result
          void Promise.resolve().then(() => o.run(entry.deadline)).then(resolve, stop).finally(() => {
            active--;
            const n = running.get(o.who)! - 1;
            if (n) running.set(o.who, n);
            else running.delete(o.who);
            next();
          });
        }
      };
      waiting.push(entry);
      w = entry;
    }
    const entry = w;
    entry.callers++;
    const { signal } = o;
    const mine = new Promise<T>((resolve, reject) => {
      const leave = (err: Error) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', gone);
        // the last one to leave takes the run out of the queue; one that runs goes on
        if (--entry.callers === 0) remove(entry);
        reject(err);
      };
      const gone = () => leave(signal!.reason as Error);
      // each caller has a time of their own, so nobody waits less for sharing
      const timer = Number.isFinite(o.waitMs) ? setTimeout(() => leave(new QueueTimeout()), o.waitMs) : undefined;
      if (signal?.aborted) return gone();
      signal?.addEventListener('abort', gone, { once: true });
      void entry.started.then(() => clearTimeout(timer));
      (entry.result as Promise<T>).then(resolve, reject).finally(() => signal?.removeEventListener('abort', gone));
    });
    next();
    return mine.then((r) => (entry.shared ? structuredClone(r) : r));
  }

  return { add, size: () => ({ active, waiting: waiting.length }) };
}
