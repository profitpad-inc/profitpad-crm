import type { Principal } from '../auth.js';
import { pool } from '../db.js';
import { ApiError } from '../errors.js';
import { createSend, type SendResult } from '../mailbox/send.js';
import { listSenders } from '../mailbox/senders.js';
import { queueApiEmail } from '../notifications/emails.js';
import { once } from '../request-ids.js';
import { personById } from './access.js';
import { writeId } from './write-ids.js';

// sendEmail() and notify() in an automation: each goes out at most once per
// run, however often its step or the run is tried again. An error before
// anything was handed over (bad input, no mailbox, turned off) sent nothing,
// so it may be tried again, and so may an email the provider clearly refused.
// Once it may have gone out it is not sent again: a later attempt gets the
// same answer, or an error saying nobody knows. sendText() does the same with
// ids of its own (text.ts).

// What they send with. Tests put their own here.
export const outbound = { createSend, listSenders, queueApiEmail, personById };

// "Ana@x.com, bo@x.com" or a list, always the same text for the same people
export const people = (v: unknown): string => {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,;]/) : v === undefined || v === null ? [] : [v];
  return list.map((x) => String(x).trim().toLowerCase()).filter(Boolean).sort().join(',');
};

type Kind = 'email' | 'notify';
export interface OnceKey {
  runId: string;
  principal: Principal;
  // the step's key, and the how manieth send to these people it is in one attempt
  step: string;
  target: string;
  nth: number;
  // what history says an older run already sent here (pastSends)
  past: () => Promise<string | null>;
}
type Kept<T> = { done: T } | { unconfirmed: string };

class Refused<T> extends Error {
  constructor(public answer: T) {
    super('refused');
  }
}

async function sendOnce<T>(kind: Kind, k: OnceKey, unconfirmed: (why: string) => ApiError, send: (handingOver: () => void) => Promise<Kept<T>>): Promise<T> {
  let r: Kept<T>;
  try {
    r = await once(k.principal, `automation_${kind}`, writeId(k.runId, k.step, `${kind} ${k.target}`, k.nth), async (): Promise<Kept<T>> => {
      let handed = false;
      try {
        return await send(() => {
          handed = true;
        });
      } catch (err) {
        if (!handed || err instanceof Refused) throw err;
        return { unconfirmed: (err as Error).message };
      }
    }) as Kept<T>;
  } catch (err) {
    if (err instanceof Refused) return err.answer as T;
    // an earlier attempt of this run stopped (a crash) while it was sending
    if (err instanceof ApiError && ['request_in_progress', 'outcome_unknown'].includes(err.code)) throw unconfirmed('an earlier attempt did not finish sending it');
    throw err;
  }
  if ('unconfirmed' in r) throw unconfirmed(r.unconfirmed);
  return r.done;
}

// 409, so the run is not tried again by itself
const emailUnconfirmed = (mailbox: string) => (why: string) => new ApiError(409,
  `the email may or may not have been sent (${why}), so it is not tried again. Check the Sent folder of ${mailbox} before sending it another way.`, 'email_unconfirmed');
const notifyUnconfirmed = (why: string) => new ApiError(409,
  `the notification may or may not have been sent (${why}), so it is not tried again. Check the log in Settings > Notification emails before sending it another way.`, 'notification_unconfirmed');

export function emailOnce(k: OnceKey, mailbox: string, send: (opts: { handingOver: () => void }) => Promise<SendResult>): Promise<SendResult> {
  return sendOnce<SendResult>('email', k, emailUnconfirmed(mailbox), async (handingOver) => {
    const before = await k.past();
    if (before === 'sent') return { done: { email_id: '', status: 'sent', scheduled_at: null, error: null } };
    if (before) return { unconfirmed: 'an earlier attempt failed while sending it' };
    const r = await send({ handingOver });
    if (r.maybe_sent) return { unconfirmed: r.error ?? 'no answer' };
    // the provider said no: nothing went out, so the id is not kept
    if (r.status === 'failed') throw new Refused(r);
    return { done: r };
  });
}

type Queued = Awaited<ReturnType<typeof queueApiEmail>>;
export function notifyOnce(k: OnceKey, send: (opts: { handingOver: () => void }) => Promise<Queued>): Promise<Queued> {
  return sendOnce<Queued>('notify', k, notifyUnconfirmed, async (handingOver) => {
    if (await k.past()) return { done: { ids: [], status: 'queued' } };
    return { done: await send({ handingOver }) };
  });
}

// ---- runs that began before 2026-12-22 ----
// Their emails and notifications have no ids, so what an unfinished step sent
// is read from history (rows without summary.once). Can go once no run from
// before is left.

export interface PastRow { seq: number; name: string; kind: string; status: string; summary: { step?: number; status?: string; once?: boolean } | null; to: unknown }

const stepName = (key: string) => key.replace(/^step:/, '').replace(/#\d+$/, '').slice(0, 300);

export class PastSends {
  private left = new Map<string, string[]>();
  constructor(rows: PastRow[]) {
    const steps = rows.filter((r) => r.kind === 'step');
    const attempts = new Map<string, Map<number, string[]>>();
    for (const r of rows) {
      if ((r.kind !== 'email' && r.kind !== 'notify') || r.status !== 'ok' || r.summary?.once || !r.summary?.step) continue;
      const parent = r.summary.step;
      const step = steps.find((s) => s.seq === parent);
      // sent by a step that finished, then or on a later attempt. A step that
      // was cut off has no row, so no name: any later finished step counts
      if (step?.status === 'ok' || steps.some((s) => s.status === 'ok' && s.seq > parent && (!step || s.name === step.name))) continue;
      const key = JSON.stringify([step?.name ?? null, r.kind, people(r.to)]);
      const by = attempts.get(key) ?? attempts.set(key, new Map()).get(key)!;
      by.set(parent, [...(by.get(parent) ?? []), r.kind === 'email' ? r.summary.status ?? 'unknown' : 'sent']);
    }
    // each attempt sent the same ones again: the longest list has them all
    for (const [key, by] of attempts) this.left.set(key, [...by.values()].reduce((a, b) => (b.length > a.length ? b : a)));
  }
  // the outcome of one earlier send to these people in this step, once each
  take(step: string, kind: Kind, to: unknown): string | null {
    for (const name of [stepName(step), null]) {
      const found = this.left.get(JSON.stringify([name, kind, people(to)]))?.shift();
      if (found) return found;
    }
    return null;
  }
}

export async function loadPastSends(runId: string): Promise<PastSends> {
  const { rows } = await pool.query<PastRow>(
    `select seq, name, kind, status, summary, detail -> 'to' as to from auth.automation_steps
     where run_id = $1 and kind in ('step', 'email', 'notify') order by seq`,
    [runId]
  );
  return new PastSends(rows);
}
