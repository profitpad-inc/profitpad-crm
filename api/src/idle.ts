import { cpus, loadavg } from 'node:os';
import { pool } from './db.js';

// Whether the CRM is doing nothing, for work that can wait for a quiet time
// (the speech model's download, calling/transcripts.ts).

const QUIET_MS = 10 * 60_000;
// what an open tab or the server itself asks for with nobody there
const BACKGROUND = new Set(['/health', '/v1/me/mentions', '/v1/live/records', '/v1/calls/settings/transcripts', '/v1/system/update']);

// a start counts as use: the first ten minutes are for setting up
let last = Date.now();
export function noteRequest(path: string): void {
  if (!BACKGROUND.has(path)) last = Date.now();
}

// Nobody asked for anything in ten minutes, and the whole server (the database
// and other apps on it too) uses less than half its processors
export const isQuiet = (sinceRequestMs: number, load: number, cores: number, forMs = QUIET_MS): boolean => sinceRequestMs >= forMs && load < cores / 2;

export const crmIdle = (): Promise<boolean> => quietFor(QUIET_MS);

// The same for another length of time (weekly maintenance, maintenance.ts)
export async function quietFor(ms: number): Promise<boolean> {
  if (!isQuiet(Date.now() - last, loadavg()[1], cpus().length || 1, ms)) return false;
  // nor is one of the CRM's own queries still running (an import, a report)
  const { rows } = await pool.query(
    `select 1 from pg_stat_activity where usename = current_user and datname = current_database() and pid <> pg_backend_pid()
       and state = 'active' and query_start < now() - interval '2 seconds' limit 1`);
  return !rows[0];
}
