import { AsyncLocalStorage } from 'node:async_hooks';
import type pg from 'pg';
import { withTx, type TxContext } from './db.js';
import { ApiError } from './errors.js';

// Address lookups (Google, up to 10 seconds) for a transaction that may need
// them, without a database connection waiting for the answer. Which address a
// record has is only known inside, so: a transaction that needs an answer it
// does not have is undone, the question is asked with no connection held, and
// it starts again with the answer in hand. The first round of an import says
// all addresses its rows need. A lookup that fails fails the same
// way inside, once, and is not asked again.

type Answer = { value: unknown } | { error: unknown };

class LookupNeeded extends Error {
  constructor() {
    super('an outside lookup is needed first');
  }
}
export const isLookupNeeded = (err: unknown): boolean => err instanceof LookupNeeded;

interface Round { answers: Map<string, Answer>; needs: Map<string, () => Promise<unknown>>; inPlace: boolean }
const rounds = new AsyncLocalStorage<Round>();

// Asks now, or in withTxAndLookups gives the known answer or notes what is
// needed and stops. Code between the two that catches errors must let this
// one through (isLookupNeeded); whoever swallows it may go on, so that one
// round finds the lookups of many records, since nothing of it is kept.
export async function lookUp<T>(key: string, ask: () => Promise<T>): Promise<T> {
  const round = rounds.getStore();
  const known = round?.answers.get(key);
  if (known) {
    if ('error' in known) throw known.error;
    return known.value as T;
  }
  if (!round || round.inPlace) return ask();
  round.needs.set(key, ask);
  throw new LookupNeeded();
}

// After this many rounds the rest is asked in place.
const MOST_ROUNDS = 5;
// Lookups at once, and the time they get together: a big import of new
// addresses fits, and one that Google no longer answers ends. What is left
// then counts as not answered.
const AT_ONCE = 8;
const TOGETHER_MS = 5 * 60_000;
// so many in a row that failed: the others are not asked either
const GIVE_UP_AFTER = 24;

// withTx for work that may look up addresses. fn can run more than once, so it
// must do nothing outside the transaction before `settled` is called; after
// that call it is not started again and asks in place.
export async function withTxAndLookups<T>(ctx: TxContext, fn: (client: pg.PoolClient, settled: () => void) => Promise<T>): Promise<T> {
  const answers = new Map<string, Answer>();
  const until = Date.now() + TOGETHER_MS;
  for (let n = 1; ; n++) {
    const round: Round = { answers, needs: new Map(), inPlace: n > MOST_ROUNDS };
    const stopIfNeeded = () => { if (round.needs.size) throw new LookupNeeded(); };
    try {
      return await rounds.run(round, () => withTx(ctx, async (client) => {
        const result = await fn(client, () => {
          stopIfNeeded();
          round.inPlace = true;
        });
        stopIfNeeded();
        return result;
      }));
    } catch (err) {
      if (!round.needs.size) throw err;
    } finally {
      // what fn left running asks by itself
      round.inPlace = true;
    }
    await askAll(round.needs, answers, until);
  }
}

async function askAll(needs: Map<string, () => Promise<unknown>>, answers: Map<string, Answer>, until: number): Promise<void> {
  const queue = needs.entries();
  let failures = 0;
  let last: unknown;
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, needs.size) }, async () => {
    for (const [key, ask] of queue) {
      if (last !== undefined && (failures >= GIVE_UP_AFTER || Date.now() > until)) { answers.set(key, { error: last }); continue; }
      if (Date.now() > until) { answers.set(key, { error: new ApiError(502, 'Google Geocoding did not answer. Try again.', 'geocoding_failed') }); continue; }
      answers.set(key, await ask().then(
        (value) => { failures = 0; return { value }; },
        (error: unknown) => { failures++; last = error; return { error }; }));
    }
  }));
}
