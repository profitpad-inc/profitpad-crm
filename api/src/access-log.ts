import type { FastifyInstance, FastifyRequest } from 'fastify';
import { pool, channelOf } from './db.js';
import { auditWrite } from './audit-health.js';
import { forbidden } from './errors.js';
import { hasPermission, isSuperAdmin, requireScope, type Principal } from './auth.js';
import { getObject, type ObjectDef } from './registry.js';
import { STRICT_MODE } from './strict-mode.js';

// Who looked at which record (migration 0173). In Strict mode every read of
// one record through the record page, the API or an AI app is kept: one row
// per caller, record and hour. Lists and searches are not logged record by
// record; exports are in the security log.

const HOUR = 3600_000;

// force: log even outside Strict mode (opening a PHI file is always logged).
export async function logRecordRead(p: Principal, obj: Pick<ObjectDef, 'object_type_id'>, recordId: string, req?: FastifyRequest, force = false): Promise<void> {
  if (!STRICT_MODE && !force) return;
  const hour = new Date(Math.floor(Date.now() / HOUR) * HOUR);
  try {
    await auditWrite('record view log', () => pool.query(
      `insert into auth.record_access_log (hour, actor, user_id, signed_in_as_by, channel, object_type_id, record_id, ip)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (object_type_id, record_id, actor, hour) do nothing`,
      [hour, p.actor, p.userId, p.session?.impersonatedBy ?? null, channelOf(p) ?? 'api', obj.object_type_id, recordId, req?.ip ?? null]
    ));
  } catch (err) {
    // the read itself already passed every check; a failed log line must be
    // noticed but not break the page
    req?.log.error(err, 'record access log failed');
  }
}

// Removes rows past the retention (Settings > Security), once a day.
export function startAccessLogPurge(log: { error: (o: unknown, m: string) => void }): () => void {
  const run = () => pool.query('select meta.purge_record_access_log()').catch((err) => log.error(err, 'access log purge failed'));
  const first = setTimeout(run, 60_000);
  const timer = setInterval(run, 24 * HOUR);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

export async function accessLogRoutes(app: FastifyInstance) {
  // Who viewed a record: Super Admins and roles with the Security log permission.
  app.get<{ Params: { object: string; id: string }; Querystring: { before?: string } }>('/v1/objects/:object/:id/access-log', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    if (!isSuperAdmin(p) && !hasPermission(p, 'security_log', { write: false })) throw forbidden('the access log needs the Security log permission');
    const obj = await getObject(req.params.object);
    const before = req.query.before && /^\d+$/.test(req.query.before) ? req.query.before : null;
    const { rows } = await pool.query(
      `select l.id::text as id, l.occurred_at, l.actor, l.user_id, u.name as user_name, l.signed_in_as_by, l.channel, l.ip
       from auth.record_access_log l left join crm.pc_0000 u on u.pc_0000_id = l.user_id
       where l.object_type_id = $1 and l.record_id = $2 and ($3::bigint is null or l.id < $3::bigint)
       order by l.id desc limit 100`,
      [obj.object_type_id, req.params.id, before]
    );
    return { strict_mode: STRICT_MODE, results: rows, next_before: rows.length === 100 ? rows[rows.length - 1].id : null };
  });
}
