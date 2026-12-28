import { databaseLost } from './db.js';

// For a save whose answer is only in memory (what an email provider said, how
// a run ended): while the database is away it is tried again instead of lost.
// The first try may have gone through before the connection ended, so fn must
// be safe to run twice; again says that this is not the first try. Any other
// error comes out at once.
export async function whenDatabaseIsBack<T>(fn: (again: boolean) => Promise<T>, forMs: number, stop?: AbortSignal, waiting?: () => void): Promise<T> {
  const until = Date.now() + forMs;
  for (let wait = 100, again = false; ; again = true) {
    try {
      return await fn(again);
    } catch (err) {
      if (!databaseLost(err) || stop?.aborted || Date.now() + wait > until) throw err;
      waiting?.();
      await new Promise((r) => setTimeout(r, wait));
      wait = Math.min(wait * 2, 2000);
    }
  }
}
