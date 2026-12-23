import { createHash } from 'node:crypto';
import { pool } from '../db.js';

// The retry ids of an automation's writes to the CRM API (request-ids.ts
// `once`, tool automation_api): a run that is tried again, or wakes inside a
// step, gets the first answer back instead of writing twice.

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 40);

// Made from the step (its key: name and occurrence, the same on every pass)
// and the how manieth write to that path it is in one attempt of that step.
// Counted within the step, because finished steps are skipped on a retry.
export const writeId = (runId: string, step: string, name: string, nth: number) => `run:${runId}:step:${hash(JSON.stringify([step, name, nth]))}`;

// Before 2026-12-22: counted over the whole run, so a skipped step shifted it.
export const oldWriteId = (runId: string, name: string, nth: number) => `run:${runId}:${hash(`${name}#${nth}`)}`;

export interface PastStep { seq: number; name: string; kind: string; status: string; summary: { step?: number } | null }

// Whether a run that began with the old ids has to go on with them: only when
// a write of an unfinished step went through (or may have), since the new id
// would make it again. Unsure counts as yes. Every other run gets the new ids.
// ids: the run's kept retry ids. A run only ever makes one kind.
export function needsOldWriteIds(ids: { id: string; finished: boolean }[], steps: PastStep[]): boolean {
  if (!ids.length || ids.some((i) => /^run:\d+:step:/.test(i.id))) return false;
  if (ids.some((i) => !i.finished)) return true;
  const writes = steps.filter((s) => s.kind === 'api' && s.status === 'ok' && !s.name.startsWith('GET '));
  // a write that went through just before the server stopped, not in history yet
  if (ids.length > writes.length) return true;
  const done = new Set(steps.filter((s) => s.kind === 'step' && s.status === 'ok').map((s) => s.seq));
  // history names the wrong step for some writes of steps side by side, so
  // after a failed step no write is taken as another step's
  const failed = Math.min(...steps.filter((s) => s.kind === 'step' && s.status === 'failed').map((s) => s.seq));
  return writes.some((s) => !done.has(s.summary?.step ?? 0) || s.seq > failed);
}

// Old ids are forgotten after 24 hours (request-ids.ts), so this can go once
// no run from before the change is left.
export async function keepsOldWriteIds(actor: string, runId: string): Promise<boolean> {
  const { rows: ids } = await pool.query<{ id: string; finished: boolean }>(
    `select client_request_id as id, finished_at is not null as finished from ui.mcp_request_ids
     where actor = $1 and tool = 'automation_api' and client_request_id like 'run:' || $2 || ':%'`,
    [actor, runId]
  );
  if (!ids.length || ids.some((i) => /^run:\d+:step:/.test(i.id))) return false;
  const { rows: steps } = await pool.query<PastStep>('select seq, name, kind, status, summary from auth.automation_steps where run_id = $1 order by seq', [runId]);
  return needsOldWriteIds(ids, steps);
}
