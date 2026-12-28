import { randomUUID } from 'node:crypto';
import { open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { requireObjectPermission, type Principal } from '../auth.js';
import { pool, withTx } from '../db.js';
import { ApiError, badRequest, notFound } from '../errors.js';
import { visibleProperties } from '../records.js';
import { getObject } from '../registry.js';
import { crmIdle } from '../idle.js';
import { SANDBOX_MODE } from '../sandbox-mode.js';
import { mediaStream, type TwilioAccount } from '../sms/twilio.js';
import { vendorAllowed } from '../strict-mode.js';
import { notify, recordingOf, SYSTEM } from './calls.js';
import { watchCpu } from './pace.js';
import { loadCallSettings } from './settings.js';
import { queueSummary } from './summaries.js';
import { audioInfo, downloadNow, engineHere, ensureModel, freeMemoryMb, listen, MEMORY_NEEDED_MB, modelFailedAt, modelHere, modelState, type Said } from './speech.js';
import { markVoicemail, reachedVoicemail } from './voicemail.js';

// Transcripts of recorded calls and voicemails (Settings > Calling, on
// unless turned off; docs/calling.md). A finished recording is queued in
// auth.call_transcripts; one at a time is fetched from Twilio, listened to on
// this server (speech.ts) and written on the call's Transcript property. Calls
// somebody has open go first, then the newest.

const EVERY_MS = 10_000;
const TRIES = 3;
const MAX_SOUND_BYTES = 200 * 1024 * 1024; // about six hours
const MAX_TRANSCRIPT = 500_000;

// ---- the text ---------------------------------------------------------------------------------

const clock = (s: number) => {
  const t = Math.floor(s);
  const two = (n: number) => String(n).padStart(2, '0');
  return t >= 3600 ? `${two(Math.floor(t / 3600))}:${two(Math.floor(t / 60) % 60)}:${two(t % 60)}` : `${two(Math.floor(t / 60))}:${two(t % 60)}`;
};

// Both sides in the order they spoke, as the meeting transcripts are written
// (calendar/media.ts): "**Name** (mm:ss): text", a blank line between turns
export function transcriptOf(sides: { who: string; said: Said[] }[]): string {
  const all = sides.flatMap((s, side) => s.said.map((x) => ({ ...x, side, who: s.who }))).sort((a, b) => a.start - b.start);
  const turns: typeof all = [];
  for (const x of all) {
    const last = turns[turns.length - 1];
    if (last?.side === x.side) last.text += ` ${x.text}`;
    else turns.push({ ...x });
  }
  return turns.map((x) => `**${x.who.replace(/[*\s]+/g, ' ').trim()}** (${clock(x.start)}): ${x.text}`).join('\n\n').slice(0, MAX_TRANSCRIPT);
}

// Who is on each track. Twilio puts the call that dialled on the first: ours
// for a call out, the caller for a call in. A voicemail has only the caller.
export const sidesOf = (direction: 'inbound' | 'outbound', tracks: number, us: string, them: string): string[] =>
  (tracks < 2 ? [them] : direction === 'outbound' ? [us, them] : [them, us]);

// ---- the queue --------------------------------------------------------------------------------

export async function queueTranscript(callId: string): Promise<void> {
  await pool.query(
    `insert into auth.call_transcripts (call_id) values ($1)
     on conflict (call_id) do update set state = 'waiting', attempts = 0, error = null, run_after = now(), created_at = now(), updated_at = now()
       where call_transcripts.state in ('done', 'failed')`, [callId]);
}

// Calls opened lately, by when (one API process does the transcripts and answers
// the call's page)
const OPEN_MS = 10 * 60_000;
const opened = new Map<string, number>();
export function noteOpened(callId: string, now = Date.now()): void {
  opened.set(callId, now);
}
export function openedLately(now = Date.now()): string[] {
  for (const [id, at] of opened) if (now - at > OPEN_MS) opened.delete(id);
  return [...opened.keys()];
}

let short = false; // the last look found too little free memory

async function save(account: TwilioAccount, sid: string, file: string): Promise<void> {
  // as it was recorded: both tracks of a call, the one of a voicemail
  const res = await mediaStream(account, `https://api.twilio.com/2010-04-01/Accounts/${account.accountSid}/Recordings/${sid}.mp3`);
  const f = await open(file, 'w', 0o600);
  try {
    let size = 0;
    for await (const c of res) {
      size += c.length;
      if (size > MAX_SOUND_BYTES) throw new Error('the recording is too long');
      await f.write(c);
    }
  } finally {
    await f.close();
  }
}

interface CallRow { id: string; sid: string | null; direction: 'inbound' | 'outbound'; us: string | null; them: string | null; contact_id: string | null; transcript: string | null }

async function transcribe(callId: string, account: TwilioAccount): Promise<void> {
  const { rows } = await pool.query(
    `select t.pc_0030_id as id, t.recording_sid as sid, t.direction[1] as direction, t.transcript,
       (select nullif(btrim(u.name), '') from crm.pc_0000 u where u.pc_0000_id = coalesce(s.user_id, t.owner[1])) as us,
       coalesce(c.name, case when t.direction[1] = 'outbound' then t.to_number else t.from_number end) as them, coalesce(s.contact_id, c.id) as contact_id
     from crm.pc_0030 t left join auth.call_sessions s on s.call_id = t.pc_0030_id
     left join lateral (
       select p.pc_0010_id as id, nullif(btrim(p.name), '') as name from crm.associations_both a join crm.pc_0010 p on p.pc_0010_id = a.other_record_id
       where a.object_type_id = 'pc_0030' and a.record_id = t.pc_0030_id and a.other_object_type_id = 'pc_0010' and p.record_status = 'active'
       order by (p.pc_0010_id = s.contact_id) desc nulls last, p.created_at limit 1) c on true
     where t.pc_0030_id = $1 and t.record_status in ('active', 'archived')`, [callId]);
  const call = rows[0] as CallRow | undefined;
  if (!call?.sid || call.transcript) return;
  const file = path.join(tmpdir(), `pcrm-call-${randomUUID()}.mp3`);
  let text: string;
  let machine = false;
  try {
    await save(account, call.sid, file);
    const { channels, seconds } = await audioInfo(file);
    const who = sidesOf(call.direction, channels, call.us ?? 'Our side', call.them ?? 'Hidden number');
    const said = await listen(file, who.length, seconds);
    const sides = who.map((name, track) => ({ who: name, said: said[track]! }));
    text = transcriptOf(sides);
    machine = call.direction === 'outbound' && sides.length === 2 && reachedVoicemail(sides[0]!.said, sides[1]!.said);
  } finally {
    await rm(file, { force: true });
  }
  await withTx(SYSTEM, async (c) => {
    // not over one written meanwhile, nor for a recording deleted meanwhile
    if (text) {
      const saved = await c.query('update crm.pc_0030 set transcript = $2 where pc_0030_id = $1 and transcript is null and recording_sid = $3', [callId, text, call.sid]);
      if (saved.rowCount && machine) await markVoicemail(c, callId);
      if (saved.rowCount && (await loadCallSettings()).summaries) await queueSummary(c, callId);
    }
    await notify(c, { call_id: callId, contact_id: call.contact_id });
  });
}

// Whether there was one to do
export async function nextTranscript(log: { error: (o: unknown, m: string) => void }): Promise<boolean> {
  const s = await loadCallSettings();
  if (!s.transcripts || SANDBOX_MODE || !engineHere()) return false;
  const usable = !!s.account && (await vendorAllowed('twilio'));
  const waiting = await pool.query("select 1 from auth.call_transcripts where state = 'waiting' and run_after <= now() limit 1");
  if (!modelHere()) {
    // before calling is even set up, so it is here by the first recording
    const start = downloadNow({ state: modelState().state, failedAt: modelFailedAt(), waiting: usable && !!waiting.rows[0], idle: await crmIdle(), now: Date.now() });
    if (start) ensureModel().catch((err) => log.error(err, 'downloading the speech model failed'));
    return false;
  }
  if (!usable) return false;
  const free = await freeMemoryMb();
  short = free !== null && free < MEMORY_NEEDED_MB;
  if (!waiting.rows[0] || short) return false;
  const { rows } = await pool.query(
    `update auth.call_transcripts set state = 'working', attempts = attempts + 1, updated_at = now()
     where call_id = (select call_id from auth.call_transcripts where state = 'waiting' and run_after <= now()
       order by call_id = any($1) desc, created_at desc limit 1) returning call_id, attempts`, [openedLately()]);
  const job = rows[0] as { call_id: string; attempts: number } | undefined;
  if (!job) return false;
  let error: string | null = null;
  try {
    await transcribe(job.call_id, s.account!);
  } catch (err) {
    error = (err as Error).message.slice(0, 300);
    log.error(err, 'a call transcript failed');
  }
  await pool.query(
    `update auth.call_transcripts set state = $2, error = $3, updated_at = now(), run_after = now() + interval '5 minutes' * attempts where call_id = $1`,
    [job.call_id, !error ? 'done' : job.attempts < TRIES ? 'waiting' : 'failed', error]);
  return true;
}

export function startTranscripts(log: { error: (o: unknown, m: string) => void }): () => void {
  const unwatch = watchCpu();
  let busy = false;
  let first = true;
  let stopped = false;
  const go = async () => {
    if (busy) return;
    busy = true;
    try {
      // a restart stops the one being made: it starts again
      if (first) await pool.query("update auth.call_transcripts set state = 'waiting' where state = 'working'");
      first = false;
      await pool.query("delete from auth.call_transcripts where state in ('done', 'failed') and updated_at < now() - interval '7 days'");
      while (!stopped && await nextTranscript(log)); // the next one at once
    } catch (err) {
      log.error(err, 'call transcripts failed');
    } finally {
      busy = false;
    }
  };
  const every = setInterval(go, EVERY_MS);
  return () => {
    stopped = true;
    clearInterval(every);
    unwatch();
  };
}

// ---- Settings and the call --------------------------------------------------------------------------

export async function transcriptsOut() {
  const { rows } = await pool.query("select count(*)::int as n from auth.call_transcripts where state in ('waiting', 'working')");
  return { available: engineHere(), model: modelState(), waiting: rows[0].n as number, low_memory: short };
}

// Before the switch goes on: whether this server can do it
export async function checkCanTranscribe(): Promise<void> {
  if (!engineHere()) throw badRequest('This server does not have the speech program. Update the CRM first.');
  const free = await freeMemoryMb();
  if (free !== null && free < MEMORY_NEEDED_MB) {
    throw badRequest(`Transcripts need ${MEMORY_NEEDED_MB / 1000} GB of free memory, and this server has ${(free / 1000).toFixed(1)} GB. Use a larger server, or stop something else on it.`);
  }
}

export type TranscriptState = 'none' | 'waiting' | 'working' | 'done' | 'failed';
export async function transcriptState(p: Principal, callId: string): Promise<{ state: TranscriptState; can_start: boolean }> {
  await recordingOf(p, callId, 'read');
  noteOpened(callId);
  const [s, { rows }] = await Promise.all([loadCallSettings(), pool.query('select state from auth.call_transcripts where call_id = $1', [callId])]);
  const calls = await getObject('calls');
  const may = !p.permissions || p.permissions.objects.get(calls.object_type_id)?.edit === true;
  return { state: rows[0]?.state ?? 'none', can_start: s.transcripts && !SANDBOX_MODE && engineHere() && may };
}

// By hand: a call recorded before transcripts were on, or one that failed
export async function startTranscript(p: Principal, callId: string): Promise<void> {
  await recordingOf(p, callId, 'edit');
  const calls = await getObject('calls');
  requireObjectPermission(p, calls, 'edit');
  if (!visibleProperties(calls, p).some((x) => x.api_name === 'transcript')) throw notFound('This call has no transcript.');
  if (!(await loadCallSettings()).transcripts) throw new ApiError(503, 'Transcripts are off (Settings > Calling).', 'calling_not_configured');
  if ((await pool.query('select transcript is not null as has from crm.pc_0030 where pc_0030_id = $1', [callId])).rows[0]?.has) throw badRequest('This call already has a transcript.');
  await queueTranscript(callId);
}
