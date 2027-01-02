import { readFile, writeFile } from 'node:fs/promises';
import { pool } from '../db.js';
import { queueChannelNotice } from '../notifications/emails.js';
import { SANDBOX_MODE } from '../sandbox-mode.js';
import { STRICT_MODE } from '../strict-mode.js';
import { featuresFile, signalNote } from '../update.js';
import { loadChannel, signalUrl } from './channels.js';
import { onSignalTooOld, rpc } from './signal.js';

// signal-cli is not made by Signal, whose servers stop taking versions after
// some months (docs/sms.md, "Keeping signal-cli new enough"). ProfitPad tries
// each new version and names it in deploy/install/signal.txt. Once a day the
// CRM compares the one that runs here with it. When that is older, it leaves a
// note for the service on the server (install.sh, setup_updates), which swaps
// signal-cli alone: the CRM keeps running.

const WANTED_URL = 'https://raw.githubusercontent.com/profitpad-inc/profitpad-crm/main/deploy/install/signal.txt';
const DAY = 86_400_000;
const HOUR = 3_600_000;

const VERSION = /^\d+\.\d+\.\d+$/;
export function newer(a: string, b: string): boolean {
  const [x, y] = [a.split('.').map(Number), b.split('.').map(Number)];
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i]! > (y[i] ?? 0);
}

const runningVersion = async (): Promise<string | null> => {
  const v = (await rpc('version', {}) as { version?: unknown } | null)?.version;
  return typeof v === 'string' && VERSION.test(v) ? v : null;
};

async function wantedVersion(): Promise<string> {
  const res = await fetch(process.env.PCRM_SIGNAL_WANTED_URL ?? WANTED_URL, { signal: AbortSignal.timeout(15_000) });
  const v = res.ok ? (await res.text()).trim() : '';
  if (!VERSION.test(v)) throw new Error(`GitHub did not say which signal-cli to use (${res.status})`);
  return v;
}

// Whether the service on the server can change signal-cli (it says so itself)
export async function updatesItself(): Promise<boolean> {
  try {
    return (JSON.parse(await readFile(featuresFile(), 'utf8')) as { signal?: unknown }).signal === 1;
  } catch {
    return false;
  }
}

export async function checkSignalVersion(): Promise<void> {
  if (!signalUrl() || STRICT_MODE || SANDBOX_MODE || !(await loadChannel('signal')).enabled) return;
  const running = await runningVersion();
  if (!running) return;
  // another version ends what was refused
  await pool.query(
    `update auth.message_channels set client_version = $1, client_checked_at = now(), client_refused = case when client_refused = $1 then client_refused end where channel = 'signal'`, [running]);
  const wanted = await wantedVersion();
  await pool.query("update auth.message_channels set client_newest = $1 where channel = 'signal'", [wanted]);
  if (newer(wanted, running) && (await updatesItself())) await writeFile(signalNote(), '');
}

// Signal answered that this signal-cli is too old: a newer one at once, if
// there is one, and the Super Admins hear of it once for each version
let lastTry = 0;
export async function noteTooOld(): Promise<void> {
  const version = await runningVersion().catch(() => null) ?? (await loadChannel('signal')).client_version ?? 'unknown';
  const { rowCount } = await pool.query("update auth.message_channels set client_refused = $1 where channel = 'signal' and client_refused is distinct from $1", [version]);
  if (Date.now() - lastTry > HOUR) {
    lastTry = Date.now();
    await checkSignalVersion().catch(() => undefined);
  }
  if (!rowCount) return;
  const wanted = (await loadChannel('signal')).client_newest;
  const fixing = wanted && VERSION.test(version) && newer(wanted, version) && (await updatesItself());
  await queueChannelNotice('signal', 'Signal refused a message from the CRM',
    `Signal no longer takes signal-cli ${version}, the app the CRM uses for Signal, because it is too old. `
    + (fixing ? `The CRM is installing version ${wanted} now. Send the message again in a few minutes, and contact ProfitPad if it fails again.`
      : 'Messages do not go out until it is updated. Update the CRM in Settings > ProfitPad, and contact ProfitPad if that does not help.'));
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
