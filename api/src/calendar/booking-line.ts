import type { ServerResponse } from 'node:http';
import { pool } from '../db.js';
import { ApiError } from '../errors.js';

// Booking, moving and cancelling a meeting keep a database connection, and
// the people's locks, while Google, Microsoft or Zoom answer, which can take
// a minute. So only a few of them run at once in this process and the rest of
// the CRM always has connections left. The others wait in line here, in
// order, before they take a connection or a lock.
const MOST_AT_ONCE = 8;
const LONGEST_WAIT_MS = 45_000;

// Never more than half of the pool.
export const bookingPlaces = (poolMax: number): number => Math.max(1, Math.min(MOST_AT_ONCE, Math.floor(poolMax / 2)));

type Gone = Pick<ServerResponse, 'once' | 'off' | 'destroyed'>;

export function bookingLine(places: number, longestWaitMs = LONGEST_WAIT_MS) {
  let running = 0;
  const waiting = new Set<() => void>();

  const place = (answer: Gone, nothing: string) => new Promise<void>((resolve, reject) => {
    if (answer.destroyed) return reject(new ApiError(503, 'the browser is gone', 'unavailable'));
    if (running < places) {
      running++;
      return resolve();
    }
    const leave = (err: ApiError | null) => {
      waiting.delete(mine);
      clearTimeout(timer);
      answer.off('close', gone);
      if (err) reject(err);
      else resolve();
    };
    const mine = () => leave(null);
    const gone = () => leave(new ApiError(503, 'the browser is gone', 'unavailable'));
    const timer = setTimeout(() => leave(new ApiError(503, `Many people are booking right now, so ${nothing}. Please try again in a minute.`, 'busy')), longestWaitMs);
    answer.once('close', gone);
    waiting.add(mine);
  });

  // answer: the reply being written, which closes early when the browser leaves
  return async function inLine<T>(answer: Gone, nothing: string, fn: () => Promise<T>): Promise<T> {
    await place(answer, nothing);
    try {
      return await fn();
    } finally {
      const next = waiting.values().next().value;
      if (next) next(); // takes over this place
      else running--;
    }
  };
}

export const inBookingLine = bookingLine(bookingPlaces(pool.options.max));
