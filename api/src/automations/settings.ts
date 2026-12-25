import type { FastifyRequest } from 'fastify';
import { pool } from '../db.js';
import { badRequest, forbidden } from '../errors.js';
import { isSuperAdmin, requireRecentSignIn, requireScope, type Principal } from '../auth.js';
import { auditEvent } from './audit.js';
import { AI_MODELS, monthSpend } from './ai.js';
import { canViewAutomations } from './access.js';

// Settings > Automations (auth.automation_settings): the global switch, the
// three history tiers, the AI key and monthly cap, how deep automations may
// call each other, and the history export. Super Admins change them in the
// CRM; anyone who can view automations can read them.

export async function getSettings(p: Principal) {
  if (!(await canViewAutomations(p))) throw forbidden('your role cannot view automations');
  const { rows } = await pool.query(
    `select enabled, automation_user_id, full_days, partial_days, summary_days, ai_connection, ai_monthly_cap_usd::float as ai_monthly_cap_usd,
       max_chain_depth, export_enabled, export_connection, export_prefix, last_export_day::text as last_export_day, last_export_error, updated_by, updated_at,
       exists (select 1 from auth.automation_connections c
         where c.name = s.export_connection and c.type = 's3'
           and c.destination_revision = s.export_destination_revision) as export_approved
     from auth.automation_settings s`
  );
  const { rows: stats } = await pool.query(
    `select count(*) filter (where status in ('queued', 'running', 'waiting'))::int as active_runs,
       count(*) filter (where status = 'failed' and created_at > now() - interval '1 day')::int as failed_today
     from auth.automation_runs`
  );
  return { ...rows[0], ai_models: AI_MODELS, ai_spent_this_month_usd: await monthSpend(), ...stats[0] };
}

export interface SettingsInput {
  enabled?: unknown;
  full_days?: unknown;
  partial_days?: unknown;
  summary_days?: unknown;
  ai_connection?: unknown;
  ai_monthly_cap_usd?: unknown;
  max_chain_depth?: unknown;
  export_enabled?: unknown;
  export_connection?: unknown;
  export_prefix?: unknown;
  export_destination_revision?: unknown;
}

export async function updateSettings(p: Principal, b: SettingsInput, req?: FastifyRequest) {
  if (!isSuperAdmin(p)) throw forbidden('only a Super Admin changes automation settings');
  if (p.oauth) throw forbidden('change automation settings in the CRM (Settings > Automations)');
  requireScope(p, 'admin');
  requireRecentSignIn(p);
  const set: Record<string, unknown> = {};
  const int = (k: keyof SettingsInput, min: number, max: number, nullable = false) => {
    if (b[k] === undefined) return;
    if (b[k] === null && nullable) {
      set[k] = null;
      return;
    }
    const n = Number(b[k]);
    if (!Number.isInteger(n) || n < min || n > max) throw badRequest(`${k} is a whole number from ${min} to ${max}${nullable ? ' (or null for no limit)' : ''}`);
    set[k] = n;
  };
  if (b.enabled !== undefined) {
    if (typeof b.enabled !== 'boolean') throw badRequest('enabled is true or false');
    set.enabled = b.enabled;
  }
  int('full_days', 0, 365);
  int('partial_days', 0, 3650);
  int('summary_days', 1, 36500, true);
  int('max_chain_depth', 1, 20);
  if (b.ai_monthly_cap_usd !== undefined) {
    if (b.ai_monthly_cap_usd === null) set.ai_monthly_cap_usd = null;
    else {
      const n = Number(b.ai_monthly_cap_usd);
      if (!Number.isFinite(n) || n < 0 || n > 1e7) throw badRequest('ai_monthly_cap_usd is an amount in US dollars, or null for no cap');
      set.ai_monthly_cap_usd = n;
    }
  }
  for (const k of ['ai_connection', 'export_connection'] as const) {
    if (b[k] === undefined) continue;
    if (b[k] === null || b[k] === '') set[k] = null;
    else {
      const { rows } = await pool.query('select type from auth.automation_connections where name = $1', [b[k]]);
      const want = k === 'ai_connection' ? ['anthropic', 'openai', 'gemini'] : ['s3'];
      if (!want.includes(rows[0]?.type)) throw badRequest(`${k} must name a connection of type ${want.join(', ')}`);
      set[k] = b[k];
    }
  }
  if (b.export_enabled !== undefined) {
    if (typeof b.export_enabled !== 'boolean') throw badRequest('export_enabled is true or false');
    set.export_enabled = b.export_enabled;
  }
  if (b.export_prefix !== undefined) {
    if (typeof b.export_prefix !== 'string' || !/^[A-Za-z0-9._/-]{1,200}$/.test(b.export_prefix)) throw badRequest('export_prefix is a folder path inside the bucket');
    set.export_prefix = b.export_prefix.replace(/^\/+|\/+$/g, '');
  }
  if (!Object.keys(set).length && b.export_destination_revision === undefined) throw badRequest('nothing to change');
  const { rows: cur } = await pool.query('select full_days, partial_days, export_enabled, export_connection from auth.automation_settings');
  const merged = { ...cur[0], ...set };
  if (merged.partial_days < merged.full_days) throw badRequest('partial_days cannot be shorter than full_days');
  if (merged.export_enabled && !merged.export_connection) throw badRequest('pick an s3 connection (export_connection) before turning the export on');
  if (merged.export_enabled && (b.export_enabled === true || b.export_connection !== undefined || b.export_destination_revision !== undefined)) {
    const { rows } = await pool.query(
      "select destination_revision, secret is not null as ready from auth.automation_connections where name = $1 and type = 's3'",
      [merged.export_connection]
    );
    if (!rows[0]?.ready || rows[0].destination_revision !== b.export_destination_revision) {
      throw badRequest('the bucket or key of this connection is not set, or changed since you looked at it: check it, then approve the export again');
    }
    // the connection and the revision that was looked at, together
    set.export_connection = merged.export_connection;
    set.export_destination_revision = rows[0].destination_revision;
  } else if (b.export_enabled === false || b.export_connection !== undefined) {
    set.export_destination_revision = null;
  }
  const cols = Object.keys(set);
  if (!cols.length) throw badRequest('nothing to change');
  await pool.query(`update auth.automation_settings set ${cols.map((c, i) => `${c} = $${i + 1}`).join(', ')}, updated_by = $${cols.length + 1}, updated_at = now()`,
    [...Object.values(set), p.actor]);
  await auditEvent(p, 'automation.settings_changed', { type: 'automation_settings', id: 1 }, set, req);
  return getSettings(p);
}
