import { pool } from '../db.js';
import { call, TwilioError } from '../sms/twilio.js';
import { vendorAllowed } from '../strict-mode.js';
import { fillRecordingUrls, finish, sendNotices, type Session } from './calls.js';
import { loadCallSettings } from './settings.js';

// Twilio says once that a call ended. When the CRM is down for that moment (a
// deploy) the call would stay in progress for ever, so calls going on for a
// while are asked about here. Also sends the missed call emails and clears
// calls that ended two days ago from auth.call_sessions.

const EVERY_MS = 60_000;
const OVER = new Set(['completed', 'busy', 'failed', 'no-answer', 'canceled']);

export async function checkCalls(): Promise<void> {
  await pool.query("delete from auth.call_sessions where state = 'ended' and noticed and ended_at < now() - interval '2 days'");
  await pool.query("update auth.call_sessions set noticed = true where state = 'ended' and direction = 'outbound' and not noticed");
  const { rows } = await pool.query(
    "select * from auth.call_sessions where state <> 'ended' and started_at < now() - interval '3 minutes' order by started_at limit 20");
  if (rows.length) {
    const account = (await loadCallSettings()).account;
    const ask = !!account && (await vendorAllowed('twilio'));
    for (const s of rows as Session[]) {
      // never reached Twilio (the tab was closed), or longer than Twilio lets a call go on
      if (!s.twilio_sid || Date.now() - s.started_at.getTime() > 26 * 3600_000) await finish(s, 'canceled');
      else if (ask) {
        const status = await call(account!, 'GET', `/Calls/${encodeURIComponent(s.twilio_sid)}.json`).then((r) => String(r.status))
          .catch((err) => (err instanceof TwilioError && err.status === 404 ? 'completed' : null));
        if (status && OVER.has(status)) await finish(s, status);
      }
    }
  }
  await sendNotices();
}

export function startCallCheck(log: { error: (o: unknown, m: string) => void }): () => void {
  let busy = false;
  let first = true;
  const go = async () => {
    if (busy) return;
    busy = true;
    try {
      if (first) await fillRecordingUrls();
      first = false;
      await checkCalls();
    } catch (err) {
      log.error(err, 'checking phone calls failed');
    } finally {
      busy = false;
    }
  };
  const every = setInterval(go, EVERY_MS);
  return () => clearInterval(every);
}
