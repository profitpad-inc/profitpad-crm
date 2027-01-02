import { pool } from '../db.js';
import { queueChannelNotice } from '../notifications/emails.js';
import { SANDBOX_MODE } from '../sandbox-mode.js';
import { STRICT_MODE } from '../strict-mode.js';
import { loadChannel, signalUrl } from './channels.js';
import { onSignalTooOld, rpc } from './signal.js';

// signal-cli is not made by Signal, whose servers stop taking versions after
// some months (docs/sms.md, "Signal"). The version is named in the install's
// docker-compose.yml, so updating the CRM brings a newer one. Once a day the
// CRM asks signal-cli which version runs and GitHub which ones there are, and
// tells the Super Admins when it is getting old, or at once when Signal refuses it.

const RELEASES_URL = 'https://api.github.com/repos/AsamK/signal-cli/releases?per_page=100';
// this long after a newer release came out
export const OLD_DAYS = 30;
const DAY = 86_400_000;

export interface Release { version: string; at: Date }
const parts = (v: string) => v.split('.').map(Number);
export function newer(a: string, b: string): boolean {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
const VERSION = /^\d+(\.\d+){1,3}$/;

export function readReleases(raw: unknown): Release[] {
  return (Array.isArray(raw) ? raw : []).flatMap((r: { tag_name?: unknown; published_at?: unknown; draft?: unknown; prerelease?: unknown } | null) => {
    const version = String(r?.tag_name ?? '').replace(/^v/, '');
    const at = new Date(String(r?.published_at ?? ''));
    return r && !r.draft && !r.prerelease && VERSION.test(version) && !Number.isNaN(at.getTime()) ? [{ version, at }] : [];
  });
}

// The newest version, and when the first one after the running one came out (null: it is the newest)
export function standing(running: string, releases: Release[]): { newest: string; behindSince: Date | null } {
  const after = releases.filter((r) => newer(r.version, running));
  return {
    newest: after.reduce((a, r) => (newer(r.version, a) ? r.version : a), running),
    behindSince: after.length ? new Date(Math.min(...after.map((r) => r.at.getTime()))) : null
  };
}

const HOW = 'A Super Admin can update the CRM in Settings > ProfitPad, which brings the signal-cli version that goes with it.';

// told once about each
async function tell(what: string, subject: string, text: string): Promise<void> {
  const { rowCount } = await pool.query("update auth.message_channels set client_told = $1 where channel = 'signal' and client_told is distinct from $1", [what]);
  if (rowCount) await queueChannelNotice('signal', subject, text);
}

const runningVersion = async (): Promise<string | null> => {
  const v = (await rpc('version', {}) as { version?: unknown } | null)?.version;
  return typeof v === 'string' && VERSION.test(v) ? v : null;
};

// Signal answered that this signal-cli is too old
export async function noteTooOld(): Promise<void> {
  const version = await runningVersion().catch(() => null) ?? (await pool.query("select client_version as v from auth.message_channels where channel = 'signal'")).rows[0]?.v ?? 'unknown';
  await pool.query("update auth.message_channels set client_refused = $1 where channel = 'signal'", [version]);
  await tell(`refused ${version}`, 'Signal no longer takes messages from the CRM',
    `Signal refuses signal-cli ${version}, the app the CRM uses for Signal, because it is too old. Messages do not go out until it is updated, and ones that come in may be missing. ${HOW}`);
}

export async function checkSignalVersion(): Promise<void> {
  if (!signalUrl() || STRICT_MODE || SANDBOX_MODE || !(await loadChannel('signal')).enabled) return;
  const running = await runningVersion();
  if (!running) return;
  // an update ends what was refused
  await pool.query(
    `update auth.message_channels set client_version = $1, client_checked_at = now(), client_refused = case when client_refused = $1 then client_refused end,
       client_newest = case when client_version = $1 then client_newest end, client_behind_since = case when client_version = $1 then client_behind_since end
     where channel = 'signal'`, [running]);
  const res = await fetch(process.env.SIGNAL_RELEASES_URL ?? RELEASES_URL, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'pcrm' }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const releases = readReleases(await res.json());
  if (!releases.length) throw new Error('GitHub named no signal-cli releases');
  const { newest, behindSince } = standing(running, releases);
  await pool.query("update auth.message_channels set client_newest = $1, client_behind_since = $2 where channel = 'signal'", [newest, behindSince]);
  if (behindSince && Date.now() - behindSince.getTime() > OLD_DAYS * DAY) {
    await tell(`old ${running}`, 'The CRM\u2019s Signal app is getting old',
      `The CRM uses signal-cli ${running} for Signal, and ${newest} is out. Signal stops taking old versions after a while, and messages would then stop. ${HOW}`);
  }
}

export function startSignalVersionCheck(log: { error: (o: unknown, m: string) => void }): () => void {
  onSignalTooOld(() => void noteTooOld().catch((err) => log.error(err, 'noting that signal-cli is too old failed')));
  const run = () => void checkSignalVersion().catch((err) => log.error(err, 'checking the signal-cli version failed'));
  const first = setTimeout(run, 90_000);
  const every = setInterval(run, DAY);
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}
