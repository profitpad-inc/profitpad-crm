import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';

// Notification emails sent a few side by side, against a real database and a
// stand-in for Postmark on this machine. Needs PCRM_TEST_DB=1 and a throwaway
// migrated database (db/test-local.sh): it leaves rows behind.
const skip = process.env.PCRM_TEST_DB !== '1';
process.env.MASTER_ENCRYPTION_KEY ??= randomBytes(32).toString('base64');
process.env.NOTIFICATION_EMAIL_WORKER_MS = '50';

let limited = 0;
let inFlight = 0;
let most = 0;
const sent: string[] = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    most = Math.max(most, ++inFlight);
    setTimeout(() => {
      inFlight--;
      if (limited > 0) {
        limited--;
        return void res.writeHead(429).end(JSON.stringify({ ErrorCode: 429, Message: 'slow down' }));
      }
      sent.push((JSON.parse(body) as { Subject: string }).Subject);
      res.writeHead(200).end(JSON.stringify({ ErrorCode: 0, Message: 'OK', MessageID: `m${sent.length}` }));
    }, 20);
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
process.env.POSTMARK_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const { pool } = await import('../db.js');
const { seal } = await import('../secret-box.js');
const { sendsAtOnce, startNotificationEmailWorker } = await import('./emails.js');
after(async () => {
  server.close();
  await pool.end();
});
const run = `z${process.pid}${Date.now().toString(36)}`;
const left = async () => (await pool.query(`select status, attempts from auth.notification_emails where status in ('queued', 'sending') and dedupe_key like $1`, [`${run}%`])).rows;
const queue = (tag: string, n: number) => pool.query(
  `insert into auth.notification_emails (kind, to_address, subject, html, dedupe_key) select 'api', 'p' || g || '@corp-${run}.org', $1 || g, '<p>x</p>', $2 || g from generate_series(1, $3) g`, [tag, `${run}${tag}`, n]);
const until = async (done: () => Promise<boolean>) => { for (let i = 0; i < 200 && !(await done()); i++) await new Promise((r) => setTimeout(r, 25)); };

before(async () => {
  if (skip) return;
  await pool.query(`update auth.email_settings set enabled = true, server_token = $1, from_name = 'T', from_address = 'n@example.org', mailing_address = 'x', webhook_secret = $2`, [seal('t'), seal('w')]);
  await pool.query('delete from auth.notification_emails');
  await pool.query(`insert into auth.notification_sender (provider, mailbox, from_address, from_name, enabled) values ('postmark', 'n@corp.org', 'n@corp.org', 'CRM', true) on conflict (id) do update set provider = 'postmark', enabled = true`);
});
beforeEach(() => { sent.length = 0; most = 0; });

test('up to five at a time, each once; fewer after a 429, and none lost', { skip }, async () => {
  const errors: string[] = [];
  const stop = startNotificationEmailWorker({ error: (_, m) => void errors.push(m) });
  try {
    await queue('a', 40);
    await until(async () => !(await left()).length);
    assert.equal(sent.length, 40);
    assert.equal(new Set(sent).size, 40);
    assert.equal(most, 5);

    limited = 3;
    await queue('b', 12);
    await until(async () => sent.length === 49);
    const waiting = await left();
    assert.deepEqual(waiting.map((r) => [r.status, r.attempts]), [['queued', 1], ['queued', 1], ['queued', 1]]);
    assert.ok(sendsAtOnce() < 3, String(sendsAtOnce()));
    await pool.query(`update auth.notification_emails set next_attempt_at = now() where status = 'queued'`);
    most = 0;
    await until(async () => !(await left()).length);
    assert.equal(new Set(sent).size, 52);
    assert.equal(sent.length, 52);
    assert.ok(most < 3, String(most));
    assert.deepEqual(errors, []);
  } finally {
    stop();
  }
});
