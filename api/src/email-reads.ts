import type { FastifyInstance } from 'fastify';
import { pool } from './db.js';
import { badRequest } from './errors.js';
import { recordFilter, requireObjectPermission, requireScope, type Principal } from './auth.js';
import { getObject } from './registry.js';
import { USER_MAILBOXES_SQL } from './mailbox/addresses.js';

// What the Emails tab shows of an email besides its properties, like Gmail's
// inbox: whether the signed-in user has opened it (auth.email_reads, migration
// 0208), which CRM user sent it (for their profile photo) and the names of its
// attachments.

export interface EmailExtras {
  // incoming, and the caller has not opened it
  unread?: true;
  // the CRM user the sender's address belongs to
  from_user_id?: string;
  // attachment names, as seen when the email was logged from a mailbox
  attachments?: string[];
}

export const MAX_READ_IDS = 200;

// "Ana Li <Ana@x.com>" -> "ana@x.com"
export function bareAddress(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = (/<([^<>]+)>\s*$/.exec(value)?.[1] ?? value).trim().toLowerCase();
  return v.includes('@') ? v : null;
}

export function readIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_READ_IDS
    || !value.every((x) => typeof x === 'string' && /^[0-9a-f]{10}$/.test(x))) {
    throw badRequest(`ids must be 1 to ${MAX_READ_IDS} email ids`);
  }
  return [...new Set(value as string[])];
}

// For emails the caller was already found to be allowed to read.
export async function emailExtras(p: Principal, emails: { id: string; from: unknown }[]): Promise<Map<string, EmailExtras>> {
  const out = new Map<string, EmailExtras>(emails.map((e) => [e.id, {}]));
  if (!emails.length) return out;
  const ids = emails.map((e) => e.id);
  const senders = new Map(emails.map((e) => [e.id, bareAddress(e.from)]));
  const addresses = [...new Set([...senders.values()].filter((a): a is string => a !== null))];
  const [unread, users, files] = await Promise.all([
    p.userId
      ? pool.query(
          `select t.pc_0031_id as id from crm.pc_0031 t
           where t.pc_0031_id = any ($1) and t.direction[1] = 'inbound'
             and coalesce(t.sent_at, t.created_at) > greatest(
               (select since from auth.email_reads_start), (select u.created_at from crm.pc_0000 u where u.pc_0000_id = $2))
             and not exists (select 1 from auth.email_reads r where r.user_id = $2 and r.email_id = t.pc_0031_id)`,
          [ids, p.userId]
        )
      : null,
    addresses.length
      ? pool.query(
          `select u.pc_0000_id as id, lower(e ->> 'value') as email
           from crm.pc_0000 u, jsonb_array_elements(case when jsonb_typeof(u.email) = 'array' then u.email else '[]' end) e
           where u.record_status = 'active' and lower(e ->> 'value') = any ($1)
           union
           select m.user_id, m.email from ${USER_MAILBOXES_SQL} m where m.email = any ($1)`,
          [addresses]
        )
      : null,
    pool.query('select email_id, attachments from auth.mailbox_logged where email_id = any ($1) and cardinality(attachments) > 0', [ids])
  ]);
  for (const r of unread?.rows ?? []) out.get(r.id)!.unread = true;
  const byAddress = new Map((users?.rows ?? []).map((r) => [r.email as string, r.id as string]));
  for (const [id, address] of senders) {
    const user = address && byAddress.get(address);
    if (user) out.get(id)!.from_user_id = user;
  }
  for (const r of files.rows) out.get(r.email_id)!.attachments = r.attachments;
  return out;
}

export async function emailReadRoutes(app: FastifyInstance) {
  // Marks emails as read for the signed-in user. Ones they may not read are
  // skipped. A Super Admin signed in as someone does not read for them.
  app.post<{ Body: { ids?: unknown } }>('/v1/emails/read', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const ids = readIds(req.body?.ids);
    if (!p.userId || p.session?.impersonatedBy) return { ok: true };
    const emails = await getObject('emails');
    requireObjectPermission(p, emails, 'read');
    const params: unknown[] = [p.userId, ids];
    const access = recordFilter(p, emails, params);
    await pool.query(
      `insert into auth.email_reads (user_id, email_id)
       select $1, t.pc_0031_id from crm.pc_0031 t where t.pc_0031_id = any ($2::text[]) and ${access}
       on conflict do nothing`,
      params
    );
    return { ok: true };
  });
}
