import { readFile, stat, unlink, writeFile } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { pool } from './db.js';
import { badRequest } from './errors.js';
import { isSuperAdmin, requireRecentSignIn, requireScope, type Principal } from './auth.js';
import { logEvent } from './audit.js';
import { tellSuperAdmins } from './break-glass.js';
import { quietFor } from './idle.js';
import { requireNotSandbox, SANDBOX_MODE } from './sandbox-mode.js';
import { STRICT_MODE } from './strict-mode.js';
import { backupStatus } from './routes/security.js';
import { featuresFile, maintenanceNote, requireUpdater, updateStatus, type UpdateStatus } from './update.js';

// Weekly maintenance: on the night after Sunday, once nobody uses the CRM, it
// leaves the "maintenance" note for the service on the server (install.sh,
// setup_updates), which installs the server's own updates and the release
// ProfitPad marked stable. The API decides only when; see update.ts for why it
// can do no more than that. A night that never gets quiet moves it to the next.
//
// It is on unless turned off: by a Super Admin (ui.settings "maintenance"
// {enabled}), by PCRM_WEEKLY_MAINTENANCE=off in .env, or by Strict mode, where a
// Super Admin has to turn it on. ui.settings also holds "maintenance_state"
// {since, last_run_at, reported} and "maintenance_zone" {time_zone}.

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const QUIET = 15 * MINUTE;
// the night's hours, in the CRM's time zone: from 1:00 until 5:00
const FROM_HOUR = 1;
const TO_HOUR = 5;
// the service picks a note up within seconds
const PICKUP = 5 * MINUTE;

interface State { since?: string; last_run_at?: string; reported?: string }

// Minutes since the last Monday 1:00 in the zone, and the hour there now
function local(now: number, zone: string): { sinceMonday: number; hour: number } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(now).map((p) => [p.type, p.value]));
  const day = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts.weekday);
  const minutes = day * 1440 + Number(parts.hour) * 60 + Number(parts.minute) - FROM_HOUR * 60;
  return { sinceMonday: (minutes + 7 * 1440) % (7 * 1440), hour: Number(parts.hour) };
}

// Whether this week's run is still to come and it is night. last: the last run,
// or when maintenance was first seen on (so a new install waits for its Monday).
export function maintenanceDue(now: number, zone: string, last: number): boolean {
  const { sinceMonday, hour } = local(now, zone);
  return last < now - sinceMonday * MINUTE && hour >= FROM_HOUR && hour < TO_HOUR;
}

// When the next run may start at the earliest
export function nextMaintenance(now: number, zone: string, last: number): number {
  if (maintenanceDue(now, zone, last)) return now;
  const { sinceMonday } = local(now, zone);
  const intoNight = sinceMonday % 1440;
  const start = now - (now % MINUTE);
  return last < now - sinceMonday * MINUTE ? start + (1440 - intoNight) * MINUTE : start + (7 * 1440 - sinceMonday) * MINUTE;
}

async function setting<T>(key: string): Promise<T | null> {
  const { rows } = await pool.query('select value from ui.settings where key = $1', [key]);
  return (rows[0]?.value as T | undefined) ?? null;
}
const saveSetting = (key: string, value: unknown, by: string) => pool.query(
  `insert into ui.settings (key, value, updated_by) values ($1, $2, $3)
   on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`,
  [key, JSON.stringify(value), by]);

export async function maintenanceEnabled(): Promise<boolean> {
  const s = await setting<{ enabled?: unknown }>('maintenance');
  if (typeof s?.enabled === 'boolean') return s.enabled;
  return !STRICT_MODE && (process.env.PCRM_WEEKLY_MAINTENANCE ?? '').trim() !== 'off';
}

// The service on the server is new enough (it says so in a file of its own)
async function supported(): Promise<boolean> {
  try {
    return (JSON.parse(await readFile(featuresFile(), 'utf8')) as { maintenance?: unknown }).maintenance === 1;
  } catch {
    return false;
  }
}

const validZone = (v: unknown): string | null => {
  if (typeof v !== 'string' || !v || v.length > 64) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: v }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
};

// The first zone a Super Admin's browser reported (GET /v1/me), for CRMs whose
// users have no time zone on their record
let zoneKnown = false;
export async function noteTimeZone(p: Principal, value: unknown): Promise<void> {
  const tz = validZone(value);
  if (zoneKnown || !tz || !p.session || p.session.impersonatedBy || !isSuperAdmin(p)) return;
  await pool.query(
    `insert into ui.settings (key, value, updated_by) values ($1, $2, $3) on conflict (key) do nothing`,
    ['maintenance_zone', JSON.stringify({ time_zone: tz }), p.actor]);
  zoneKnown = true;
}

// The zone most users have, else that one. null: not known yet, and then
// nothing runs, since night in UTC is the working day somewhere
async function zone(): Promise<string | null> {
  const { rows } = await pool.query(
    "select timezone from crm.pc_0000 where record_status = 'active' and timezone <> '' group by timezone order by count(*) desc, timezone limit 1");
  return validZone(rows[0]?.timezone) ?? validZone((await setting<{ time_zone?: unknown }>('maintenance_zone'))?.time_zone);
}

export async function maintenanceOut(now = Date.now()) {
  const [enabled, can, state, tz] = await Promise.all([maintenanceEnabled(), supported(), setting<State>('maintenance_state'), zone()]);
  const last = Date.parse(state?.last_run_at ?? state?.since ?? '');
  return {
    supported: can,
    enabled,
    time_zone: tz,
    last_run_at: state?.last_run_at ?? null,
    next_run_at: enabled && can && tz ? new Date(nextMaintenance(now, tz, Number.isNaN(last) ? now : last)).toISOString() : null
  };
}

// Work a restart would cut off, or null. Queues that pick up where they stopped
// (texts, notification emails) are left out.
async function busyWith(): Promise<string | null> {
  const { rows } = await pool.query(
    `select case
       when exists (select 1 from auth.call_sessions where state <> 'ended' and started_at > now() - interval '6 hours') then 'a phone call'
       when exists (select 1 from auth.automation_runs where status = 'running' and locked_until > now()) then 'an automation'
       when exists (select 1 from meta.bulk_jobs where status in ('queued', 'collecting', 'running')) then 'a bulk change'
       when exists (select 1 from auth.email_outbox where status = 'queued' and lease_until > now()) then 'an email campaign'
       when exists (select 1 from auth.call_transcripts where state = 'working' and updated_at > now() - interval '1 hour') then 'a call transcript'
     end as what`);
  if (rows[0]?.what) return rows[0].what as string;
  const backup = await backupStatus();
  if (backup?.state === 'running' && Date.now() - Date.parse(String(backup.started_at)) < DAY / 2) return 'a backup';
  return null;
}

// What a finished run did, in words; null when there is nothing to tell
export function maintenanceSummary(s: Pick<UpdateStatus, 'state' | 'from' | 'to' | 'server' | 'error'>): { subject: string; text: string } | null {
  const did: string[] = [];
  if (s.from && s.to && s.from !== s.to) did.push(`The CRM was updated from version ${s.from} to ${s.to}.`);
  if (s.server === 'updated') did.push('The server\u2019s own updates were installed.');
  if (s.server === 'restarted') did.push('The server\u2019s own updates needed a restart, and the server was restarted.');
  if (s.state === 'error') return { subject: 'Weekly CRM maintenance needs a look', text: [s.error ?? 'It did not finish.', ...did].join(' ') };
  return did.length ? { subject: 'Weekly CRM maintenance is done', text: did.join(' ') } : null;
}

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function report(state: State, id: string, s: Parameters<typeof maintenanceSummary>[0]): Promise<void> {
  // saved first, so a problem with the email never sends it every minute
  await saveSetting('maintenance_state', { ...state, reported: id }, 'system:maintenance');
  const sum = maintenanceSummary(s);
  if (!sum) return;
  await pool.query(
    "insert into auth.security_events (event, actor, target_type, target_id, details) values ('system.maintenance', 'system:maintenance', 'setting', 'maintenance', $1)",
    [JSON.stringify({ state: s.state, from: s.from, to: s.to, server: s.server, error: s.error })]
  );
  await tellSuperAdmins(sum.subject, `<p style="margin:0">${esc(sum.text)}</p>`, 'system:maintenance');
}

export async function maintenanceTick(now = Date.now(), quiet: (ms: number) => Promise<boolean> = quietFor): Promise<void> {
  if (SANDBOX_MODE || !(await supported())) return;
  const state = (await setting<State>('maintenance_state')) ?? {};
  const s = await updateStatus(now);
  // a finished run, reported once (also after the restart it caused)
  if (s.kind === 'maintenance' && (s.state === 'ok' || s.state === 'error') && s.started_at && s.started_at !== state.reported) {
    return report(state, s.started_at, s);
  }
  const note = await stat(maintenanceNote()).catch(() => null);
  if (note) {
    if (now - note.mtimeMs < PICKUP) return;
    await unlink(maintenanceNote()).catch(() => undefined);
    return report(state, `note:${note.mtime.toISOString()}`, { state: 'error', from: null, to: null, server: null, error: 'The server did not start it. Run sudo bash install.sh on the server once.' });
  }
  if (s.state === 'running' || s.state === 'requested' || !(await maintenanceEnabled())) return;
  if (!state.last_run_at && !state.since) {
    await saveSetting('maintenance_state', { ...state, since: new Date(now).toISOString() }, 'system:maintenance');
    return;
  }
  const tz = await zone();
  if (!tz || !maintenanceDue(now, tz, Date.parse(state.last_run_at ?? state.since!))) return;
  if (!(await quiet(QUIET)) || (await busyWith())) return;
  // saved before the note: a run that cannot be saved never repeats all night
  await saveSetting('maintenance_state', { ...state, last_run_at: new Date(now).toISOString() }, 'system:maintenance');
  await writeFile(maintenanceNote(), '');
}

export function startMaintenance(log: { error: (o: unknown, m: string) => void }): () => void {
  let running = false;
  const every = setInterval(() => {
    if (running) return;
    running = true;
    maintenanceTick().catch((err) => log.error(err, 'weekly maintenance failed')).finally(() => { running = false; });
  }, MINUTE);
  return () => clearInterval(every);
}

export async function maintenanceRoutes(app: FastifyInstance) {
  app.put<{ Body: { enabled?: unknown } }>('/v1/system/maintenance', async (req) => {
    const p = req.principal!;
    requireUpdater(p);
    requireScope(p, 'write');
    requireRecentSignIn(p);
    requireNotSandbox('update');
    const enabled = req.body?.enabled;
    if (typeof enabled !== 'boolean') throw badRequest('enabled must be true or false', { property: 'enabled' });
    await saveSetting('maintenance', { enabled }, p.actor);
    await logEvent(req, 'settings.updated', { target: { type: 'setting', id: 'maintenance' }, details: { enabled } });
    return maintenanceOut();
  });
}
