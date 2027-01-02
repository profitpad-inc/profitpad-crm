import type { FastifyRequest } from 'fastify';
import { pool } from '../db.js';
import { auditWrite } from '../audit-health.js';
import type { SecurityEvent } from '../audit.js';
import type { Principal } from '../auth.js';

// Security log entries for automations, connections and inbound webhook
// sources, from REST routes (with the request) or the MCP (without). Never
// with a secret in details.
export async function auditEvent(p: Principal, event: SecurityEvent, target: { type: string; id: string | number }, details: Record<string, unknown> = {}, req?: FastifyRequest) {
  await auditWrite('security log', () => pool.query(
    `insert into auth.security_events (event, actor, user_id, ip, user_agent, target_type, target_id, details)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [event, p.actor, null, req?.ip || null, req?.headers['user-agent'] ?? (p.oauth ? p.oauth.clientName : null), target.type, String(target.id),
      JSON.stringify(p.session?.impersonatedBy ? { ...details, signed_in_as_by: p.session.impersonatedBy } : details)]
  ));
}
