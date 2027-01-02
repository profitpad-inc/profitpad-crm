import { randomBytes } from 'node:crypto';
import { pool, withTx, type Db } from './db.js';
import { auditGaps, auditGapsTold } from './audit-health.js';
import { hashKey } from './auth.js';
import { layout, loadSender } from './notifications/emails.js';
import { superAdmins, tellSuperAdmins } from './break-glass.js';
import { SANDBOX_MODE } from './sandbox-mode.js';

// Security alerts (migration 0269): emails to every Super Admin when
//   - someone becomes a Super Admin, however it happened (a role, a team, a
//     role that was turned into an admin one, add-admin on the server)
//   - sign-ins keep being refused for one email address or from one IP address
//   - one person or API key exports a lot of records within a day
//   - audit logging stops: entries of the security log or the record view log
//     could not be saved (audit-health.ts), or a table's change history is
//     turned off in the database
// and to the person themself when they sign in from a new device (noteDevice).
// A check every minute reads what the CRM already records, so no code path
// can forget to report. Never in the sandbox, where everyone is an admin.
const MINUTE = 60_000;
export const FAILED_SIGN_INS = 10;
export const FAILED_WITHIN_MINUTES = 15;
// at most one email an hour about refused sign-ins, whoever keeps trying
export const FAILED_QUIET_MINUTES = 60;
// the same for audit entries that keep failing; for change history that stays off, once a day
const AUDIT_QUIET_MINUTES = 60;
const HISTORY_QUIET_MINUTES = 24 * 60;
// in one export or several
export const EXPORTED_RECORDS = 300_000;
const ACTOR = 'system:security';

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const para = (text: string) => `<p style="margin:0 0 12px">${esc(text)}</p>`;
const CHECK = 'If you did not expect this, check the security log now.';
const count = (n: number) => n.toLocaleString('en-US');

// "user:<id>" as the person's name; other actors (an API key, the server) as they are
async function actorName(db: Db, actor: string): Promise<string> {
  if (!actor.startsWith('user:')) return actor;
  const { rows } = await db.query(`select name, email -> 0 ->> 'value' as email from crm.pc_0000 where pc_0000_id = $1`, [actor.slice(5)]);
  const u = rows[0];
  return u ? [u.name, u.email && `(${u.email})`].filter(Boolean).join(' ') || actor : actor;
}

async function sent(db: Db, kind: 'failed_sign_ins' | 'exports' | 'audit_log', key = ''): Promise<void> {
  await db.query('insert into auth.security_alerts (kind, key) values ($1, $2) on conflict (kind, key) do update set sent_at = now()', [kind, key]);
}

async function newSuperAdmins(db: Db): Promise<void> {
  const now = await superAdmins(db);
  const { rows } = await db.query<{ user_id: string }>('select user_id from auth.known_super_admins');
  const known = new Set(rows.map((r) => r.user_id));
  const added = now.filter((a) => !known.has(a.id));
  // someone who stops being one and becomes one again is told about again
  await db.query('delete from auth.known_super_admins where user_id <> all ($1::text[])', [now.map((a) => a.id)]);
  if (!added.length) return;
  await db.query('insert into auth.known_super_admins (user_id) select unnest($1::text[])', [added.map((a) => a.id)]);
  // the first check of an install: these were here already
  if (!known.size) return;
  for (const a of added) {
    const { rows: by } = await db.query<{ actor: string }>(
      `select e.actor from auth.security_events e join auth.roles r on r.id::text = e.target_id and r.is_admin
       where e.event = 'role.assigned' and e.user_id = $1 and e.occurred_at > now() - interval '1 hour' order by e.occurred_at desc limit 1`, [a.id]);
    const who = [a.name, a.email && `(${a.email})`].filter(Boolean).join(' ') || a.id;
    await tellSuperAdmins(
      `New Super Admin: ${(a.name || a.email || a.id).replace(/[\r\n]+/g, ' ')}`,
      para(`${who} is now a Super Admin and can see and change everything in the CRM.`) +
        (by[0] ? para(`The role was given by ${await actorName(db, by[0].actor)}.`) : '') + para(CHECK),
      ACTOR, db);
  }
}

async function failedSignIns(db: Db): Promise<void> {
  const { rows } = await db.query<{ what: string; value: string; tries: number }>(
    `with last as (select max(sent_at) as at from auth.security_alerts where kind = 'failed_sign_ins'),
     tries as (
       select lower(e.details ->> 'email') as email, host(e.ip::inet) as ip from auth.security_events e, last
       where e.event = 'sign_in.failed' and e.occurred_at > now() - make_interval(mins => $2)
         and (last.at is null or (last.at < now() - make_interval(mins => $3) and e.occurred_at > last.at))
     )
     select 'for' as what, email as value, count(*)::int as tries from tries where email is not null group by email having count(*) >= $1
     union all
     select 'from the IP address', ip, count(*)::int from tries where ip is not null group by ip having count(*) >= $1
     order by tries desc, value limit 20`,
    [FAILED_SIGN_INS, FAILED_WITHIN_MINUTES, FAILED_QUIET_MINUTES]
  );
  if (!rows.length) return;
  await tellSuperAdmins(
    'Repeated refused sign-ins',
    para(`The CRM refused these sign-ins in the last ${FAILED_WITHIN_MINUTES} minutes. Nobody got in through them:`) +
      `<ul style="margin:0 0 12px;padding-left:20px">${rows.map((r) => `<li>${esc(`${r.tries} ${r.what} ${r.value}`)}</li>`).join('')}</ul>` +
      para('It can be someone using the wrong account. The security log says why each one was refused.'),
    ACTOR, db);
  await sent(db, 'failed_sign_ins');
}

async function largeExports(db: Db): Promise<void> {
  // counted from the last alert, so the next one comes after as many again
  const { rows } = await db.query<{ who: string; records: string; exports: number }>(
    `select x.who, sum(x.row_count)::text as records, count(*)::int as exports
     from (select coalesce('user:' || user_id, created_by) as who, row_count, created_at from meta.export_jobs where created_at > now() - interval '24 hours') x
     left join auth.security_alerts a on a.kind = 'exports' and a.key = x.who
     where a.sent_at is null or x.created_at > a.sent_at
     group by x.who having sum(x.row_count) > $1`,
    [EXPORTED_RECORDS]
  );
  for (const r of rows) {
    const who = await actorName(db, r.who);
    await tellSuperAdmins(
      'Large export of CRM records',
      para(`${who} exported ${count(Number(r.records))} records in ${count(r.exports)} ${r.exports === 1 ? 'export' : 'exports'} within the last 24 hours.`) +
        para('Settings > Imports and exports lists each one.') + para(CHECK),
      ACTOR, db);
    await sent(db, 'exports', r.who);
  }
}

const toldWithin = async (db: Db, key: string, minutes: number): Promise<boolean> => !!(await db.query(
  `select 1 from auth.security_alerts where kind = 'audit_log' and key = $1 and sent_at > now() - make_interval(mins => $2)`, [key, minutes])).rowCount;

// Returns what to do once the email is saved: forget the gaps it told of.
async function auditEntriesMissed(db: Db): Promise<(() => void) | void> {
  const gaps = auditGaps();
  if (!gaps.length || (await toldWithin(db, '', AUDIT_QUIET_MINUTES))) return;
  await tellSuperAdmins(
    'Audit logging failed',
    para('Some entries could not be saved, so the record of who did what may have a gap:') +
      `<ul style="margin:0 0 12px;padding-left:20px">${gaps.map((g) => `<li>${esc(
        `${count(g.missed)} missing from the ${g.log}, between ${g.since.toUTCString()} and ${g.last.toUTCString()}: ${g.why}`)}</li>`).join('')}</ul>` +
      para('You get another email if it goes on. The log of the CRM\u2019s server has the details.'),
    ACTOR, db);
  await sent(db, 'audit_log');
  return () => auditGapsTold(gaps);
}

// Changes to records are written down by triggers. The CRM itself cannot turn
// one off, but someone working in the database can, and nothing else would show it.
async function changeHistoryOff(db: Db): Promise<void> {
  const { rows } = await db.query<{ name: string }>(
    `select coalesce(o.label_plural, 'Associations between records') as name
     from pg_trigger t join pg_proc f on f.oid = t.tgfoid join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
     left join meta.objects o on o.object_type_id = c.relname
     where n.nspname = 'crm' and t.tgenabled = 'D' and f.proname in ('tg_object_after_write', 'tg_association_after_write') order by 1`);
  if (!rows.length || (await toldWithin(db, 'history', HISTORY_QUIET_MINUTES))) return;
  await tellSuperAdmins(
    'Change history is turned off',
    para(`Changes to these are not being written down: ${rows.map((r) => r.name).join(', ')}.`) +
      para('Someone turned it off in the database itself, which cannot be done from the CRM. Whoever looks after the server can turn it on again.'),
    ACTOR, db);
  await sent(db, 'audit_log', 'history');
}

// Each alert and the note that it went out are saved together, and only one
// API process checks at a time, so none is lost or sent twice.
export async function checkSecurityAlerts(sandbox = SANDBOX_MODE): Promise<void> {
  if (sandbox) return;
  const problems: unknown[] = [];
  for (const check of [newSuperAdmins, failedSignIns, largeExports, auditEntriesMissed, changeHistoryOff]) {
    try {
      const saved = await withTx<(() => void) | void>({ actor: ACTOR, source: 'system' }, async (c) => {
        const { rows } = await c.query("select pg_try_advisory_xact_lock(hashtext('pcrm.security_alerts')) as mine");
        if (rows[0].mine) return check(c);
      });
      saved?.();
    } catch (err) {
      problems.push(err); // one check that fails does not stop the others
    }
  }
  if (problems.length) throw problems[0];
}

// ---- new devices ---------------------------------------------------------

// A browser counts as known for this long after its last sign-in (also the
// longest a browser keeps a cookie)
export const DEVICE_DAYS = 400;

// "Chrome on macOS" from a user agent (web/src/pages/RecordPage.tsx does the same)
export function deviceName(ua: string | undefined): string {
  if (!ua) return 'an unknown device';
  const browser = /Edg(iOS|A)?\//.test(ua) ? 'Edge' : /Firefox\/|FxiOS\//.test(ua) ? 'Firefox' : /Chrome\/|CriOS\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'a browser';
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : null;
  return os ? `${browser} on ${os}` : browser;
}

// Called at every sign-in with the browser's device cookie, if it has one.
// Returns the value to keep in the cookie. A device the user never signed in
// from emails them, unless it is their first. Never throws: a sign-in must not
// fail over this.
export async function noteDevice(userId: string, cookie: string | null, from: { ip: string | undefined; userAgent: string | undefined }, sandbox = SANDBOX_MODE): Promise<string | null> {
  if (sandbox) return null;
  const token = cookie && /^[\w-]{43}$/.test(cookie) ? cookie : randomBytes(32).toString('base64url');
  try {
    await pool.query('delete from auth.known_devices where user_id = $1 and last_used_at < now() - make_interval(days => $2)', [userId, DEVICE_DAYS]);
    const { rows } = await pool.query<{ added: boolean; others: boolean }>(
      `insert into auth.known_devices (user_id, device_hash) values ($1, $2)
       on conflict (user_id, device_hash) do update set last_used_at = now()
       returning xmax = 0 as added, exists (select 1 from auth.known_devices d where d.user_id = $1) as others`, [userId, hashKey(token)]);
    if (!rows[0].added || !rows[0].others || !(await loadSender())?.enabled) return token;
    const { rows: u } = await pool.query(`select email -> 0 ->> 'value' as email from crm.pc_0000 where pc_0000_id = $1`, [userId]);
    if (!u[0]?.email) return token;
    const subject = 'New device signed in to your CRM account';
    const html = layout({
      heading: subject,
      details: [['Device', deviceName(from.userAgent)], ['IP address', from.ip ?? 'unknown'], ['When', new Date().toUTCString()]],
      bodyHtml: para('If this was you, there is nothing to do. A private window, or clearing your cookies, also counts as a new device.') +
        para('If it was not you, open your user page, choose "Sign out everywhere", change the password of your Google or Microsoft account, and tell your CRM admin.'),
      link: `/objects/users/${userId}`, linkLabel: 'See your sign-ins'
    });
    await pool.query(
      `insert into auth.notification_emails (kind, user_id, to_address, subject, html, link, created_by) values ('api', $1, $2, $3, $4, $5, $6)`,
      [userId, u[0].email, subject, html, `/objects/users/${userId}`, ACTOR]);
  } catch (err) {
    console.error(`the device of a sign-in was not checked: ${(err as Error).message}`);
  }
  return token;
}

export function startSecurityAlerts(log: { error: (o: unknown, m: string) => void }): () => void {
  let running = false;
  const every = setInterval(() => {
    if (running) return;
    running = true;
    checkSecurityAlerts().catch((err) => log.error(err, 'security alerts could not be checked')).finally(() => { running = false; });
  }, MINUTE);
  return () => clearInterval(every);
}
