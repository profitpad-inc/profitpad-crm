import { pool, withTx } from '../db.js';
import { SANDBOX_MODE } from '../sandbox-mode.js';
import { vendorAllowed } from '../strict-mode.js';
import { handleStatus, statusFor, UNSURE_IF_SENT } from './send.js';
import { accountOf, loadSmsSettings } from './settings.js';
import { messageStatus } from './twilio.js';

// Twilio tells the CRM once what became of a text. When the CRM is down for
// that moment (a deploy), the text would stay queued or sent for ever, so
// texts without an end are asked about here: a while after they went out,
// again now and then, and back three days when the API starts.

const EVERY_MS = 2 * 60_000;
const AT_ONCE = 50;
// Older texts than this are not asked about while running. A carrier that
// never reports leaves a text on sent, so those are given up on first.
const RUNNING = { queued: '6 hours', sent: '30 minutes' };
const STARTING = { queued: '3 days', sent: '3 days' };

export async function checkStatuses(look: { queued: string; sent: string }): Promise<number> {
  if (SANDBOX_MODE) return 0;
  // the CRM stopped between saving the text and hearing Twilio's answer
  await withTx({ actor: 'system:sms', source: 'sms' }, (c) => c.query(
    `update crm.pc_0069 set status = '{failed}', error = $1
     where direction[1] = 'outbound' and status[1] = 'queued' and twilio_sid is null and record_status in ('active', 'archived')
       and sent_at < now() - interval '15 minutes'`,
    [UNSURE_IF_SENT]
  ));
  const { rows } = await pool.query<{ sid: string; status: string }>(
    `select twilio_sid as sid, status[1] as status from crm.pc_0069
     where direction[1] = 'outbound' and twilio_sid is not null and record_status in ('active', 'archived')
       and sent_at < now() - interval '1 minute'
       and ((status[1] = 'queued' and sent_at > now() - $1::interval) or (status[1] = 'sent' and sent_at > now() - $2::interval))
     order by sent_at desc limit ${AT_ONCE}`,
    [look.queued, look.sent]
  );
  if (!rows.length) return 0;
  const account = accountOf(await loadSmsSettings());
  if (!account || !(await vendorAllowed('twilio'))) return 0;
  let changed = 0;
  for (const r of rows) {
    const m = await messageStatus(account, r.sid);
    if (!m || statusFor(m.status) === r.status) continue;
    if (await handleStatus({ MessageSid: r.sid, MessageStatus: m.status, ErrorCode: m.errorCode, ErrorMessage: m.errorMessage }, null, m.at)) changed++;
  }
  return changed;
}

export function startSmsStatusCheck(log: { error: (o: unknown, m: string) => void }): () => void {
  let busy = false;
  let started = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try {
      await checkStatuses(started ? RUNNING : STARTING);
      started = true;
    } catch (err) {
      log.error(err, 'checking text message statuses failed');
    } finally {
      busy = false;
    }
  };
  const first = setTimeout(run, 20_000);
  const every = setInterval(run, EVERY_MS);
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}
