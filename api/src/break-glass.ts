import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { pool, type Db } from './db.js';
import { hashKey, sessionCookie, USER_CAN_SIGN_IN } from './auth.js';
import { logEvent } from './audit.js';
import { layout } from './notifications/emails.js';

// Emergency access (migration 0174). When Google or Microsoft sign-in is down,
// someone with shell access to the server runs
//   docker compose exec api node --import tsx src/cli/break-glass.ts --email <super admin> --reason "<why>" --by <their name>
// and gets a one-time link for that Super Admin: it works once, within 15
// minutes, and the session it opens ends after an hour. Both steps are in the
// security log and every Super Admin is emailed. The client's own written
// procedure says who may run it.

export const LINK_MINUTES = 15;
export const SESSION_MINUTES = 60;

// Active users with an admin role, directly or through a team.
export async function superAdmins(db: Db = pool): Promise<{ id: string; name: string | null; email: string | null }[]> {
  const { rows } = await db.query(
    `select distinct u.pc_0000_id as id, u.name, u.email -> 0 ->> 'value' as email
     from crm.pc_0000 u
     join auth.role_assignments a on a.user_id = u.pc_0000_id
       or a.team_id in (select other_record_id from crm.associations_both
                        where object_type_id = 'pc_0000' and record_id = u.pc_0000_id and other_object_type_id = 'pc_0006')
     join auth.roles r on r.id = a.role_id and r.is_admin
     where ${USER_CAN_SIGN_IN('u')}`
  );
  return rows;
}

// Queues an email to every Super Admin (notification emails, if set up).
export async function tellSuperAdmins(subject: string, bodyHtml: string, actor: string, db: Db = pool): Promise<number> {
  const admins = (await superAdmins(db)).filter((a) => a.email);
  if (!admins.length) return 0;
  const html = layout({ heading: subject, bodyHtml, link: '/settings/security-log', linkLabel: 'Open the security log' });
  await db.query(
    `insert into auth.notification_emails (kind, user_id, to_address, subject, html, link, created_by)
     select 'api', u.id, u.email, $1, $2, '/settings/security-log', $3 from unnest($4::text[], $5::text[]) as u(id, email)`,
    [subject, html, actor, admins.map((a) => a.id), admins.map((a) => a.email)]
  );
  return admins.length;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Makes the link's token (shown once by the CLI) for a Super Admin.
export async function issueBreakGlass(email: string, reason: string, issuedBy: string): Promise<{ token: string; userId: string; name: string | null }> {
  const admin = (await superAdmins()).find((a) => a.email?.toLowerCase() === email.trim().toLowerCase());
  if (!admin) throw new Error(`${email} is not an active Super Admin`);
  const token = randomBytes(32).toString('base64url');
  await pool.query(
    `insert into auth.break_glass_links (user_id, token_hash, reason, issued_by, expires_at)
     values ($1, $2, $3, $4, now() + make_interval(mins => $5))`,
    [admin.id, hashKey(token), reason, issuedBy, LINK_MINUTES]
  );
  await pool.query(
    `insert into auth.security_events (event, actor, user_id, target_type, target_id, details) values ('break_glass.issued', $1, $2, 'user', $2, $3)`,
    [`cli:${issuedBy}`, admin.id, JSON.stringify({ reason })]
  );
  await tellSuperAdmins(
    'Emergency sign-in link issued',
    `<p style="margin:0">${esc(issuedBy)} issued an emergency sign-in link for ${esc(admin.name ?? email)} from the server. Reason given: ${esc(reason)}. If you did not expect this, check the security log now.</p>`,
    `cli:${issuedBy}`
  );
  return { token, userId: admin.id, name: admin.name };
}

export async function breakGlassRoutes(app: FastifyInstance) {
  // under /v1/auth/, so the request hook leaves the sign-in to this route
  app.get<{ Querystring: { token?: string } }>('/v1/auth/break-glass', async (req, reply) => {
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    const { rows } = await pool.query(
      `update auth.break_glass_links l set used_at = now(), used_ip = $2
       where token_hash = $1 and used_at is null and expires_at > now()
         and exists (select 1 from crm.pc_0000 u where u.pc_0000_id = l.user_id and ${USER_CAN_SIGN_IN('u')})
       returning id, user_id, reason`,
      [hashKey(token), req.ip || null]
    );
    if (!rows.length) {
      await logEvent(req, 'sign_in.failed', { actor: 'public', details: { provider: 'break_glass', reason: 'invalid, used or expired link' } });
      reply.code(403).type('text/plain');
      return 'This emergency sign-in link is invalid, already used, or expired. Issue a new one on the server.';
    }
    const link = rows[0];
    const session = randomBytes(32).toString('base64url');
    await pool.query(
      `insert into auth.sessions (user_id, token_hash, expires_at, ip, user_agent, last_seen_at)
       values ($1, $2, now() + make_interval(mins => $3), $4, $5, now())`,
      [link.user_id, hashKey(session), SESSION_MINUTES, req.ip, req.headers['user-agent'] ?? null]
    );
    await logEvent(req, 'break_glass.used', { actor: `user:${link.user_id}`, userId: link.user_id, details: { link_id: Number(link.id), reason: link.reason } });
    await tellSuperAdmins(
      'Emergency sign-in used',
      `<p style="margin:0">An emergency sign-in link was just used from ${esc(req.ip ?? 'an unknown address')}. The session ends within ${SESSION_MINUTES} minutes. Reason given: ${esc(link.reason)}.</p>`,
      `user:${link.user_id}`
    );
    reply.header('set-cookie', sessionCookie(req, session, SESSION_MINUTES * 60));
    return reply.redirect(`${(process.env.UI_URL ?? '').replace(/\/$/, '')}/`, 302);
  });
}
