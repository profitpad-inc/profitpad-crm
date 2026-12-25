import { readFile } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { dbLoginState, pool } from '../db.js';
import { reportingScope, setReportingUser } from '../reporting-scope.js';
import { badRequest, forbidden } from '../errors.js';
import { hasPermission, isSuperAdmin, requireRecentSignIn, requireScope, USER_CAN_SIGN_IN, type Principal } from '../auth.js';
import { logEvent } from '../audit.js';
import {
  STRICT_MODE, VENDORS, forgetSecuritySettings, isVendor, securitySettings, vendorsInUse, type Vendor
} from '../strict-mode.js';
import {
  VIEW_DOMAIN_PRESETS, allowViewDomains, isViewDomainPreset, listViewDomains, normalizeDomain, removeViewDomain
} from '../view-outside-code.js';

// Settings > Security: Strict mode, agreements with outside services, allowed
// domains, the MCP switch, campaign tracking and the idle timeout
// (strict-mode.ts, migration 0172).

function requireSecurityAdmin(p: Principal): void {
  if (p.oauth || !isSuperAdmin(p)) throw forbidden('only Super Admins can change security settings');
  requireScope(p, 'admin');
  requireRecentSignIn(p);
}

// The last backup's result, written by the install's backup services
// (deploy/install/docker-compose.yml, status.json); null when backups were
// never set up or the file is not mounted (local development).
const BACKUP_STATUS_FILE = process.env.PCRM_BACKUP_STATUS_FILE ?? '/data/backup-status/status.json';
export async function backupStatus(file = BACKUP_STATUS_FILE): Promise<Record<string, unknown> | null> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const pick = (k: string) => (parsed[k] === undefined ? null : parsed[k]);
    const size = (v: unknown) => (v && typeof v === 'object' ? { file: (v as { file?: unknown }).file ?? null, bytes: (v as { bytes?: unknown }).bytes ?? null } : null);
    return {
      state: pick('state'), started_at: pick('started_at'), finished_at: pick('finished_at'), last_success_at: pick('last_success_at'),
      target: pick('target'), retention_days: pick('retention_days'), database: size(parsed.database), files: size(parsed.files),
      warning: pick('warning'), error: pick('error')
    };
  } catch {
    return null;
  }
}

async function overview() {
  const [s, agreed, domains, used, reporting, scope, backup, filesNotPhi, viewDomains] = await Promise.all([
    securitySettings(),
    pool.query('select vendor, confirmed_by, confirmed_at, note from auth.vendor_agreements'),
    pool.query('select domain, added_by, added_at from auth.outbound_domains order by domain'),
    vendorsInUse(),
    // the read-only reporting login reads as the user picked below (migration 0181)
    pool.query("select rolcanlogin from pg_roles where rolname = 'reporting_reader'"),
    reportingScope(),
    backupStatus(),
    // files not marked as PHI (migration 0176), for "Mark every file as PHI"
    pool.query(`select count(*)::int as n from crm.pc_0050 where record_status in ('active', 'archived') and not coalesce(contains_phi, '{}') @> '{true}'`)
      .then((r) => r.rows[0].n as number, () => null),
    // domains custom views may load code from (migration 0206)
    listViewDomains()
  ]);
  const byVendor = new Map(agreed.rows.map((r) => [r.vendor as string, r]));
  const vendors = (Object.keys(VENDORS) as Vendor[]).map((id) => {
    const a = byVendor.get(id);
    return {
      id,
      name: VENDORS[id].name,
      used_for: VENDORS[id].usedFor,
      in_use: used.has(id),
      agreement: a ? { confirmed_by: a.confirmed_by, confirmed_at: a.confirmed_at, note: a.note } : null,
      locked: STRICT_MODE && !a
    };
  });
  return {
    strict_mode: STRICT_MODE,
    strict_mode_since: s.strictModeSince,
    mcp_enabled: s.mcpEnabled,
    mcp_usage_sharing: s.mcpUsageSharing,
    campaign_tracking: s.campaignTracking,
    idle_minutes: s.idleMinutes,
    max_session_hours: s.maxSessionHours,
    access_log_days: s.accessLogDays,
    vendors,
    // services set up and in use that Strict mode stops sending to
    locked: vendors.filter((v) => v.locked && v.in_use).map((v) => v.id),
    outbound_domains: domains.rows,
    view_script_domains: viewDomains,
    view_domain_presets: Object.entries(VIEW_DOMAIN_PRESETS).map(([id, v]) => ({ id, label: v.label, domains: v.domains })),
    reporting_login: Boolean(reporting.rows[0]?.rolcanlogin),
    reporting_scope: scope,
    // the API's own database login, and what it can do beyond pc_api
    db_login: dbLoginState(),
    backup,
    files_not_phi: filesNotPhi
  };
}

const DOMAIN_RE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export async function strictModeRoutes(app: FastifyInstance) {
  app.get('/v1/security/settings', async (req) => {
    const p = req.principal!;
    if (!isSuperAdmin(p) && !hasPermission(p, 'security_log', { write: false })) throw forbidden('security settings need the Security log permission');
    return overview();
  });

  app.put<{ Body: { mcp_enabled?: unknown; mcp_usage_sharing?: unknown; campaign_tracking?: unknown; idle_minutes?: unknown; max_session_hours?: unknown; access_log_days?: unknown } }>('/v1/security/settings', async (req) => {
    const p = req.principal!;
    requireSecurityAdmin(p);
    const b = req.body ?? {};
    const sets: string[] = [];
    const params: unknown[] = [];
    const details: Record<string, unknown> = {};
    for (const key of ['mcp_enabled', 'mcp_usage_sharing', 'campaign_tracking'] as const) {
      if (b[key] === undefined) continue;
      if (typeof b[key] !== 'boolean') throw badRequest(`${key} must be true or false`);
      // what AI apps read includes records, which Strict mode keeps inside the CRM
      if (key === 'mcp_usage_sharing' && b[key] && STRICT_MODE) throw badRequest('AI app usage cannot be shared while Strict mode is on');
      params.push(b[key]);
      sets.push(`${key} = $${params.length}`);
      details[key] = b[key];
    }
    if (b.idle_minutes !== undefined) {
      const m = b.idle_minutes;
      if (m !== null && !(Number.isInteger(m) && (m as number) >= 5 && (m as number) <= 43200)) throw badRequest('idle_minutes must be a whole number from 5 to 43200 (30 days), or null for the default');
      params.push(m);
      sets.push(`idle_minutes = $${params.length}`);
      details.idle_minutes = m;
    }
    if (b.max_session_hours !== undefined) {
      const h = b.max_session_hours;
      if (h !== null && !(Number.isInteger(h) && (h as number) >= 1 && (h as number) <= 720)) throw badRequest('max_session_hours must be a whole number from 1 to 720 (30 days), or null for the default');
      params.push(h);
      sets.push(`max_session_hours = $${params.length}`);
      details.max_session_hours = h;
    }
    if (b.access_log_days !== undefined) {
      const d = b.access_log_days;
      if (!(Number.isInteger(d) && (d as number) >= 365 && (d as number) <= 3650)) throw badRequest('access_log_days must be a whole number from 365 to 3650');
      params.push(d);
      sets.push(`access_log_days = $${params.length}`);
      details.access_log_days = d;
    }
    if (!sets.length) throw badRequest('nothing to change');
    params.push(p.actor);
    await pool.query(`update auth.security_settings set ${sets.join(', ')}, updated_by = $${params.length}, updated_at = now() where id`, params);
    forgetSecuritySettings();
    await logEvent(req, 'settings.updated', { target: { type: 'setting', id: 'security' }, details });
    return overview();
  });

  // Who the reporting login reads as (null: nobody, it reads no records)
  app.put<{ Body: { user_id?: unknown } }>('/v1/security/reporting', async (req) => {
    const p = req.principal!;
    requireSecurityAdmin(p);
    const userId = req.body?.user_id;
    if (userId !== null && (typeof userId !== 'string' || !/^[0-9a-f]{10}$/.test(userId))) throw badRequest('user_id must be a user id, or null for nobody');
    if (userId) {
      const { rows } = await pool.query(`select 1 from crm.pc_0000 u where u.pc_0000_id = $1 and ${USER_CAN_SIGN_IN('u')}`, [userId]);
      if (!rows.length) throw badRequest('pick an active user who can sign in');
    }
    await setReportingUser(userId, p.actor);
    await logEvent(req, 'settings.updated', { target: { type: 'setting', id: 'reporting_login' }, details: { user_id: userId } });
    return overview();
  });

  app.put<{ Params: { vendor: string }; Body: { note?: unknown } }>('/v1/security/vendor-agreements/:vendor', async (req) => {
    const p = req.principal!;
    requireSecurityAdmin(p);
    const { vendor } = req.params;
    if (!isVendor(vendor)) throw badRequest(`unknown service: ${vendor}`);
    const note = req.body?.note;
    if (note !== undefined && note !== null && (typeof note !== 'string' || note.length > 500)) throw badRequest('note must be text up to 500 characters');
    await pool.query(
      `insert into auth.vendor_agreements (vendor, confirmed_by, note) values ($1, $2, $3)
       on conflict (vendor) do update set confirmed_by = excluded.confirmed_by, confirmed_at = now(), note = excluded.note`,
      [vendor, p.actor, (note as string | null | undefined)?.trim() || null]
    );
    forgetSecuritySettings();
    await logEvent(req, 'vendor_agreement.confirmed', { target: { type: 'vendor', id: vendor }, details: { note: note ?? null } });
    return overview();
  });

  app.delete<{ Params: { vendor: string } }>('/v1/security/vendor-agreements/:vendor', async (req) => {
    const p = req.principal!;
    requireSecurityAdmin(p);
    const { vendor } = req.params;
    if (!isVendor(vendor)) throw badRequest(`unknown service: ${vendor}`);
    await pool.query('delete from auth.vendor_agreements where vendor = $1', [vendor]);
    forgetSecuritySettings();
    await logEvent(req, 'vendor_agreement.withdrawn', { target: { type: 'vendor', id: vendor } });
    return overview();
  });

  app.post<{ Body: { domain?: unknown } }>('/v1/security/outbound-domains', async (req) => {
    const p = req.principal!;
    requireSecurityAdmin(p);
    const domain = typeof req.body?.domain === 'string' ? req.body.domain.trim().toLowerCase().replace(/^\*\./, '').replace(/\.$/, '') : '';
    if (!DOMAIN_RE.test(domain) || domain.length > 253) throw badRequest('give a domain such as hooks.example.com (it also covers its subdomains)');
    await pool.query('insert into auth.outbound_domains (domain, added_by) values ($1, $2) on conflict do nothing', [domain, p.actor]);
    forgetSecuritySettings();
    await logEvent(req, 'outbound_domain.added', { target: { type: 'domain', id: domain } });
    return overview();
  });

  // Views: domains custom views may load scripts, styles, fonts, images and
  // modules from (view-outside-code.ts). A domain, or a preset's domains;
  // allowing a requested one is the same call.
  app.post<{ Body: { domain?: unknown; preset?: unknown; note?: unknown } }>('/v1/security/view-script-domains', async (req) => {
    const p = req.principal!;
    requireSecurityAdmin(p);
    const b = req.body ?? {};
    const note = typeof b.note === 'string' && b.note.trim() ? b.note.trim().slice(0, 500) : null;
    let domains: string[];
    if (b.preset !== undefined) {
      if (!isViewDomainPreset(b.preset)) throw badRequest('unknown preset');
      domains = [...VIEW_DOMAIN_PRESETS[b.preset].domains];
    } else {
      domains = [normalizeDomain(b.domain)];
    }
    await allowViewDomains(domains, p.actor, note);
    for (const d of domains) {
      await logEvent(req, 'view_script_domain.added', { target: { type: 'domain', id: d }, details: { preset: b.preset ?? null } });
    }
    return overview();
  });

  // Removing a requested domain turns the request down.
  app.delete<{ Params: { domain: string } }>('/v1/security/view-script-domains/:domain', async (req) => {
    const p = req.principal!;
    requireSecurityAdmin(p);
    const domain = req.params.domain.toLowerCase();
    if (await removeViewDomain(domain)) await logEvent(req, 'view_script_domain.removed', { target: { type: 'domain', id: domain } });
    return overview();
  });

  app.delete<{ Params: { domain: string } }>('/v1/security/outbound-domains/:domain', async (req) => {
    const p = req.principal!;
    requireSecurityAdmin(p);
    const domain = req.params.domain.toLowerCase();
    await pool.query('delete from auth.outbound_domains where domain = $1', [domain]);
    forgetSecuritySettings();
    await logEvent(req, 'outbound_domain.removed', { target: { type: 'domain', id: domain } });
    return overview();
  });
}
