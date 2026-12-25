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

const MINUTE = 60_000;
// the service stops an update after 60 minutes; anything older is a leftover
const STALE = 65 * MINUTE;
// the service starts within seconds of the note
const PICKUP = 3 * MINUTE;

export type UpdateState = 'unavailable' | 'ready' | 'requested' | 'running' | 'ok' | 'error';
export interface UpdateStatus {
  version: string | null;
  state: UpdateState;
  // what the server is doing now, in words
  step: string | null;
  started_at: string | null;
  finished_at: string | null;
  from: string | null;
  to: string | null;
  error: string | null;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v ? v.slice(0, 1000) : null);

export async function updateStatus(now = Date.now()): Promise<UpdateStatus> {
  const none: UpdateStatus = { version: RELEASE, state: 'unavailable', step: null, started_at: null, finished_at: null, from: null, to: null, error: null };
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(await readFile(statusFile(), 'utf8')) as Record<string, unknown>;
  } catch {
    return none;
  }
  if (!raw || typeof raw !== 'object' || !['ready', 'running', 'ok', 'error'].includes(String(raw.state))) return none;
  const out: UpdateStatus = {
    version: RELEASE, state: raw.state as UpdateState, step: text(raw.step), started_at: text(raw.started_at), finished_at: text(raw.finished_at),
    from: text(raw.from), to: text(raw.to), error: text(raw.error)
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
  if (cur.state === 'running' || cur.state === 'requested') throw new ApiError(409, 'An update is already running.', 'conflict');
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
    return updateStatus();
  });
  app.post('/v1/system/update', async (req) => requestUpdate(req.principal!, req));
}
