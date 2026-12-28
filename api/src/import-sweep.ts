import { pool } from './db.js';

// An import saves its rows and its "completed" in one transaction. When the
// API or the database stopped in the middle, nothing of it was saved, and
// nobody was left to say so: it stayed "running" in the import history. Only
// ones far older than an import can take, since another API process may be
// working on one right now. One that ends after all still becomes "completed".
const MINUTE = 60_000;
export const LEFT_AFTER_MINUTES = 60;
const WHY = 'The CRM was interrupted during this import, so none of these rows were saved. Import them again.';

export async function sweepImports(): Promise<number> {
  const { rowCount } = await pool.query(
    `update meta.import_jobs set status = 'failed', errors = $1, finished_at = now()
     where status = 'running' and created_at < now() - make_interval(mins => $2)`,
    [JSON.stringify([{ error: WHY }]), LEFT_AFTER_MINUTES]
  );
  return rowCount ?? 0;
}

export function startImportSweep(log: { error: (o: unknown, m: string) => void }): () => void {
  const run = () => void sweepImports().catch((err) => log.error(err, 'could not tidy up interrupted imports'));
  const first = setTimeout(run, MINUTE);
  const every = setInterval(run, 15 * MINUTE);
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}
