import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError, forbidden } from './errors.js';
import { isSuperAdmin, requireRecentSignIn, requireScope, type Principal } from './auth.js';
import { logEvent } from './audit.js';
import { requireNotSandbox } from './sandbox-mode.js';
import { RELEASE } from './version.js';

// Installing the newest release from inside the CRM: Settings > ProfitPad, and
// the MCP tools restart_and_update_crm and get_update_status. The API cannot update
// anything itself. It leaves an empty note in UPDATE_DIR, a service on the
// server (deploy/install/install.sh, setup_updates) sees it, backs up the
// database, installs ProfitPad's newest release and writes the result to
// STATUS_FILE, which the API can only read. Nothing the API writes reaches the
// server's shell: the service looks only at whether the note is there.
//
// Super Admins only, as themselves: no API keys, no automations, not while
// signed in as someone else.

const dir = () => process.env.PCRM_UPDATE_DIR ?? '/data/update';
const statusFile = () => process.env.PCRM_UPDATE_STATUS_FILE ?? '/data/update-status/status.json';
const requestFile = () => path.join(dir(), 'request');
// for weekly maintenance (maintenance.ts): its note, and what the service can do
export const maintenanceNote = () => path.join(dir(), 'maintenance');
// for signal-cli (sms/signal-version.ts)
export const signalNote = () => path.join(dir(), 'signal');
export const featuresFile = () => path.join(path.dirname(statusFile()), 'features.json');

const MINUTE = 60_000;
// the service stops itself after two hours; anything older is a leftover
const STALE = 125 * MINUTE;
// the service starts within seconds of the note
const PICKUP = 3 * MINUTE;

export type UpdateState = 'unavailable' | 'ready' | 'requested' | 'running' | 'ok' | 'error';
export interface UpdateStatus {
  version: string | null;
  // update: asked for by a Super Admin. maintenance: the weekly run
  kind: 'update' | 'maintenance';
  state: UpdateState;
  // what the server is doing now, in words
  step: string | null;
  started_at: string | null;
  finished_at: string | null;
  from: string | null;
  to: string | null;
  // maintenance: the server's own updates (none, updated, restarted, skipped)
  server: string | null;
  error: string | null;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v ? v.slice(0, 1000) : null);

export async function updateStatus(now = Date.now()): Promise<UpdateStatus> {
  const none: UpdateStatus = { version: RELEASE, kind: 'update', state: 'unavailable', step: null, started_at: null, finished_at: null, from: null, to: null, server: null, error: null };
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(await readFile(statusFile(), 'utf8')) as Record<string, unknown>;
  } catch {
    return none;
  }
  if (!raw || typeof raw !== 'object' || !['ready', 'running', 'ok', 'error'].includes(String(raw.state))) return none;
  const out: UpdateStatus = {
    version: RELEASE, kind: raw.kind === 'maintenance' ? 'maintenance' : 'update', state: raw.state as UpdateState, step: text(raw.step), started_at: text(raw.started_at), finished_at: text(raw.finished_at),
    from: text(raw.from), to: text(raw.to), server: text(raw.server), error: text(raw.error)
  };
  if (out.state === 'running') {
    if (now - Date.parse(out.started_at ?? '') < STALE) return out;
    return { ...out, state: 'error', step: null, error: 'The last update never finished. Update on the server instead: sudo bash install.sh in the install folder.' };
  }
  const note = await stat(requestFile()).catch(() => null);
  if (note) {
    const clean = { ...none, version: RELEASE };
    return now - note.mtimeMs < PICKUP
      ? { ...clean, state: 'requested', step: 'Starting', started_at: note.mtime.toISOString() }
      : { ...clean, state: 'error', error: 'The server did not start the update. Update on the server instead: sudo bash install.sh in the install folder.' };
  }
  return out;
}

// ProfitPad's newest release, from the address GitHub sends "latest" to. Kept for
// a minute; null when GitHub does not answer. Strict mode asks too: nothing from
// the CRM is sent, and the server already gets its updates from there.
const LATEST_URL = 'https://github.com/profitpad-inc/profitpad-crm/releases/latest';
let newest: { version: string | null; at: number } | null = null;
export function forgetNewest(): void { newest = null; }
export async function newestRelease(): Promise<string | null> {
  if (newest && Date.now() - newest.at < MINUTE) return newest.version;
  let version: string | null = null;
  try {
    const res = await fetch(LATEST_URL, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(5000) });
    version = /\/tag\/v(\d+\.\d+\.\d+)$/.exec(res.headers.get('location') ?? '')?.[1] ?? null;
  } catch {
    // no answer: unknown
  }
  newest = { version, at: Date.now() };
  return version;
}

const newer = (a: string, b: string): boolean => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

// The status with whether there is something to install (null: unknown)
export async function updateOverview(): Promise<UpdateStatus & { newest: string | null; update_available: boolean | null }> {
  const [s, latest] = await Promise.all([updateStatus(), newestRelease()]);
  const known = latest && s.version && /^\d+\.\d+\.\d+$/.test(s.version);
  return { ...s, newest: latest, update_available: known ? newer(latest, s.version!) : null };
}

// What an AI assistant says and does next, so "restart the CRM" gets one short
// answer and not a list of what could happen
export function updateNextStep(o: Awaited<ReturnType<typeof updateOverview>>): string {
  if (o.state === 'running' || o.state === 'requested') return 'An update is running. Call get_update_status again in about 30 seconds.';
  if (o.state === 'unavailable') return 'This CRM cannot update itself yet. Tell the user to run the installer on the server once (sudo bash install.sh in the install folder); after that you can do it.';
  if (o.update_available === false) {
    return `If the user asked to restart or update: reply only that the CRM is running and already on the newest version (${o.version}), so there is nothing to install. Do not call restart_and_update_crm, offer SSH or explain how restarts work.`;
  }
  // the update itself starts by asking GitHub the same thing
  if (!o.newest) return 'If the user asked to restart or update: reply only that GitHub, where updates come from, is not answering, so they should try again in a few minutes. Do not call restart_and_update_crm or offer SSH.';
  return `If the user asked to restart or update: ask one short question, whether to ${o.update_available ? `install version ${o.newest}` : 'install the newest version'} now, with the CRM unavailable to everyone for about a minute. On a yes, call restart_and_update_crm. Do not offer SSH or explain how restarts work.`;
}

export function requireUpdater(p: Principal): void {
  if (!p.userId || p.keyId !== null || p.automation || p.session?.impersonatedBy || !isSuperAdmin(p)) {
    throw forbidden('only Super Admins can update the CRM, signed in as themselves');
  }
}

export async function requestUpdate(p: Principal, req: FastifyRequest): Promise<UpdateStatus> {
  requireUpdater(p);
  requireScope(p, 'write');
  requireRecentSignIn(p);
  requireNotSandbox('update');
  const cur = await updateStatus();
  if (cur.state === 'unavailable') {
    throw new ApiError(409, 'This server cannot update from inside the CRM yet. Run the installer on the server once (sudo bash install.sh in the install folder); after that it works from here.', 'not_configured');
  }
  if (cur.state === 'running' || cur.state === 'requested' || (await stat(maintenanceNote()).catch(() => null))) throw new ApiError(409, 'An update is already running.', 'conflict');
  const pin = (process.env.PCRM_VERSION ?? '').trim();
  if (process.env.PCRM_RELEASE && /^v?\d+\.\d+(\.\d+)?$/.test(pin)) {
    throw new ApiError(409, `This server is set to stay on version ${pin} (PCRM_VERSION in .env), so it cannot update from here.`, 'conflict');
  }
  // before the note: an update that is not in the log never starts
  await logEvent(req, 'system.update_requested', { userId: p.userId, details: { from: cur.version, via: p.oauth ? p.oauth.clientName : 'crm' } });
  try {
    await writeFile(requestFile(), '');
  } catch (err) {
    throw new ApiError(500, `The update could not be started: ${(err as Error).message}`, 'internal');
  }
  return updateStatus();
}

export async function updateRoutes(app: FastifyInstance) {
  app.get('/v1/system/update', async (req) => {
    if (!isSuperAdmin(req.principal!)) throw forbidden('only Super Admins can see updates');
    const { maintenanceOut } = await import('./maintenance.js');
    return { ...(await updateOverview()), maintenance: await maintenanceOut() };
  });
  app.post('/v1/system/update', async (req) => requestUpdate(req.principal!, req));
}
