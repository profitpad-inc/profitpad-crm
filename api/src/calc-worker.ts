import { cpus, loadavg } from 'node:os';
import { pool } from './db.js';

// Calculations are recomputed from meta.calc_queue in the background, and
// every 30 s the running record counts fold their changes in (migration 0147).
// Exchange rate changes only leave a note; each tick first turns waiting
// notes into queued records (migration 0158). Records two and three
// associations away from a change are noted too and queued every 30 s, and
// every calculation is queued once a night at the time picked in Settings >
// Calculations, checked every 5 minutes (migration 0168). Both go in at
// priority 2, worked on only when no first-hop work (priority 1) waits.
//
// After a bulk load there is a lot of it, and people are using the CRM
// meanwhile (migration 0251). So a tick works until nothing waits or its time
// is up, in batches sized to take about BATCH_MS (a save that changes a record
// of the running batch waits for it), and after each batch it rests as long as
// the batch took, or four times as long while the server is busy: at most half
// a processor, or a fifth. One process works at a time (advisory locks in
// meta.work_calc_queue and meta.advance_calc_chains), and in it one tick.

const TICK_MS = 2000;
const WORK_MS = 20_000;
const BATCH_MS = 200;
const MIN_BATCH = 1;

// The next batch size: grows while batches are quick, shrinks when slow.
export function nextSize(size: number, tookMs: number, max: number): number {
  if (tookMs > BATCH_MS * 2) return Math.max(MIN_BATCH, Math.floor(size * Math.max(0.1, BATCH_MS / tookMs)));
  if (tookMs < BATCH_MS / 2) return Math.min(max, size * 2);
  return size;
}

export const restFor = (tookMs: number, load: number, cores: number): number => Math.min(5000, tookMs * (load >= cores ? 4 : 1));

export interface CalcSteps {
  // records worked out; null while another process works
  calculate(limit: number): Promise<number | null>;
  // one step for records further away; false when nothing is left
  spread(limit: number): Promise<boolean>;
  rest(tookMs: number): Promise<void>;
  now(): number;
}

const TIMED_OUT = '57014';
// the batch gave way to somebody's save
const GAVE_WAY = new Set(['40P01', '55P03']);

// Batch sizes carry over from one tick to the next.
export interface CalcSizes { batch: number; notes: number }
const MAX_BATCH = 5000;
const MAX_NOTES = 2000;

// One tick's calculations. chains: whether it is time to look at the records
// further away; once begun, that goes on over the next ticks until nothing is
// left. Returns whether some still are.
export async function workCalculations(steps: CalcSteps, sizes: CalcSizes, chains: boolean, workMs = WORK_MS): Promise<boolean> {
  const until = steps.now() + workMs;
  // tries once more with a smaller batch: nothing was changed or lost
  const timed = async <T>(kind: keyof CalcSizes, max: number, step: (limit: number) => Promise<T>): Promise<T | 'again'> => {
    const from = steps.now();
    let result: T | 'again' = 'again';
    try {
      result = await step(sizes[kind]);
      sizes[kind] = nextSize(sizes[kind], steps.now() - from, max);
    } catch (err) {
      const code = (err as { code?: string }).code;
      const gaveWay = GAVE_WAY.has(code ?? '');
      if (!gaveWay && (code !== TIMED_OUT || sizes[kind] === MIN_BATCH)) throw err;
      sizes[kind] = Math.max(MIN_BATCH, Math.floor(sizes[kind] / (gaveWay ? 2 : 10)));
    }
    await steps.rest(steps.now() - from);
    return result;
  };
  for (;;) {
    // a step for these comes first, so constant saves cannot hold them up
    if (chains) chains = (await timed('notes', MAX_NOTES, steps.spread)) !== false;
    if (steps.now() >= until) break;
    const n = await timed('batch', MAX_BATCH, steps.calculate);
    if (n === null || (n === 0 && !chains) || steps.now() >= until) break;
  }
  return chains;
}

export function startCalcWorker(log: { error: (o: unknown, m: string) => void }): NodeJS.Timeout {
  let running = false;
  let ticks = 0;
  let chains = false;
  const sizes: CalcSizes = { batch: 500, notes: 200 };
  const steps: CalcSteps = {
    calculate: async (limit) => (await pool.query<{ n: number | null }>('select meta.work_calc_queue($1) as n', [limit])).rows[0]!.n,
    spread: async (limit) => (await pool.query<{ n: number | null }>('select meta.advance_calc_chains($1) as n', [limit])).rows[0]!.n !== null,
    rest: (tookMs) => new Promise((resolve) => setTimeout(resolve, restFor(tookMs, loadavg()[0]!, cpus().length || 1))),
    now: () => Date.now()
  };
  return setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await pool.query('select meta.expand_currency_calcs()');
      ++ticks;
      if (ticks % 150 === 1) await pool.query('select meta.nightly_enqueue_calcs()');
      const due = ticks % 15 === 0;
      if (due) await pool.query('select meta.compact_record_counts()');
      chains = await workCalculations(steps, sizes, chains || due);
    } catch (err) {
      // tried again at the next 30 s; until then the plain calculations go on
      chains = false;
      log.error(err, 'calculation worker failed');
    } finally {
      running = false;
    }
  }, TICK_MS);
}
