import type { FastifyInstance } from 'fastify';
import { pool } from '../db.js';
import { ApiError, badRequest, forbidden } from '../errors.js';
import { isSuperAdmin, requireScope, type Principal } from '../auth.js';
import { getRegistry } from '../registry.js';
import {
  automationOut, automationSummary, createAutomation, flowchart, getVersion, listAutomationRows, listVersions, loadAccessibleAutomation, loadAutomation, publishAutomation,
  restoreVersion, revertDraft, saveDraft, setAutomationState, updateAutomationSettings, type AutomationInput, type DraftInput
} from './store.js';
import { automationRecordFilter, requireEditAutomations, requireViewAutomations } from './access.js';
import { runAsPerson, testAsAutomation } from './engine.js';
import { canReadRunDetails, exportRange, getRun, listRuns, recordAutomations } from './history.js';
import { getSettings, updateSettings, type SettingsInput } from './settings.js';
import { createConnection, deleteConnection, listConnections, setConnectionSecret, updateConnection, type ConnectionInput } from './connections.js';
import { createSource, deleteSource, listSources, setSourceSecret, updateSource, type SourceInput } from './webhook-sources.js';
import { auditEvent } from './audit.js';
import { loadRun } from './runtime.js';
import { enrollRecords, type EnrollInput } from './enroll.js';

type KeyParams = { key: string };

export interface RunInput {
  input?: unknown;
  record?: { object: string; id: string } | null;
  dry_run?: boolean;
  as?: 'me' | 'automation';
}

function readRecord(r: unknown): { object: string; id: string } | null {
  if (r === undefined || r === null) return null;
  const v = r as { object?: unknown; id?: unknown };
  if (typeof v.object !== 'string' || typeof v.id !== 'string') throw badRequest('record is {object, id}');
  return { object: v.object, id: v.id };
}

// Test a draft: as yourself (default; only what you may do), or as the
// automation user like a trigger (needs access covering the scopes). Dry run
// by default: writes, emails and outside calls that change things are
// reported, not made.
export async function testAutomation(p: Principal, key: string, b: RunInput) {
  const a = await loadAccessibleAutomation(p, key, 'edit');
  const dryRun = b.dry_run !== false;
  const record = readRecord(b.record);
  if (b.as === 'automation') return testAsAutomation(p, a, { dryRun, input: b.input, record });
  return runAsPerson(p, a, { trigger: 'test', draft: true, dryRun, input: b.input, record });
}

// Run the published version now, as yourself.
export async function runAutomationNow(p: Principal, key: string, b: RunInput, trigger: 'manual' | 'mcp' = 'manual') {
  const a = await loadAccessibleAutomation(p, key, 'edit');
  return runAsPerson(p, a, { trigger, input: b.input, record: readRecord(b.record) });
}

// View calls a minute per viewer per automation: interactive ones are called
// while the viewer types (autocomplete, lookups)
const VIEW_CALLS_PER_MINUTE = 30;
const INTERACTIVE_CALLS_PER_MINUTE = 120;
const viewCalls = new Map<string, number[]>();
function rateLimit(p: Principal, key: string, limit: number): void {
  const id = `${p.actor}:${key}`;
  const now = Date.now();
  const recent = (viewCalls.get(id) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= limit) throw new ApiError(429, `at most ${limit} calls a minute to automation "${key}"`, 'rate_limited');
  recent.push(now);
  viewCalls.set(id, recent);
  if (viewCalls.size > 10_000) for (const [k, v] of viewCalls) if (v.every((t) => now - t >= 60_000)) viewCalls.delete(k);
}

// From a custom view: as the viewer, only if the automation allows it. One
// that is not read-only needs the viewer's yes: the page sends confirmed
// only after asking, and a call without it is answered 428 confirm_needed
// (so read-only ones, interactive ones above all, are never asked about).
export async function callFromView(p: Principal, key: string, b: { input?: unknown; view?: string; draft?: boolean; confirmed?: boolean }) {
  const a = b.draft ? await loadAccessibleAutomation(p, key, 'edit') : await loadAutomation(key);
  const cfg = b.draft ? a.draft_config : a.published_config;
  if (!cfg) throw badRequest(`automation "${key}" is not published`);
  if (!cfg.callable.from_views) throw forbidden(`automation "${key}" cannot be called from views (its settings: callable.from_views)`);
  if (cfg.callable.audience === 'admins' && !isSuperAdmin(p)) throw forbidden(`only admins can use automation "${key}" from views`);
  requireScope(p, cfg.callable.read_only ? 'read' : 'write');
  if (!cfg.callable.read_only && b.confirmed !== true) {
    throw new ApiError(428, `automation "${key}" may change records, so the viewer is asked first`, 'confirm_needed');
  }
  rateLimit(p, key, cfg.callable.interactive ? INTERACTIVE_CALLS_PER_MINUTE : VIEW_CALLS_PER_MINUTE);
  return runAsPerson(p, a, {
    trigger: 'view', draft: !!b.draft, input: b.input,
    detail: { view: b.view ?? null, ...(cfg.callable.read_only ? { read_only: true } : {}) }
  });
}

export async function cancelRun(p: Principal, runId: string) {
  await requireEditAutomations(p);
  if (!/^\d{1,18}$/.test(runId)) throw badRequest('run is a run id');
  const params: unknown[] = [runId, `canceled by ${p.actor}`];
  const access = await automationRecordFilter(p, params, 'a', 'edit');
  const { rows } = await pool.query(
    `update auth.automation_runs r set status = 'canceled', error = $2, state = '{}', finished_at = now()
     from crm.pc_0065 a where r.id = $1 and r.status in ('queued', 'waiting')
       and a.pc_0065_id = r.automation_id and a.record_status <> 'deleted' and ${access}
     returning r.enrollment_id::text as e`,
    params
  );
  if (!rows.length) throw badRequest('only queued or waiting runs can be canceled');
  if (rows[0].e) await pool.query(`update auth.automation_enrollments set status = 'unenrolled', left_at = now(), reason = 'run canceled' where id = $1`, [rows[0].e]);
  return { canceled: true };
}

// The same input again (record, payload), on the published or the draft
// version, as the person replaying it.
export async function replayRun(p: Principal, runId: string, b: { draft?: boolean; dry_run?: boolean }) {
  await requireEditAutomations(p);
  await requireViewAutomations(p);
  const run = await loadRun(runId);
  if (!(await canReadRunDetails(p, run))) throw forbidden('you cannot replay a run whose details you cannot view');
  const a = await loadAccessibleAutomation(p, run.automation_id, 'edit', true);
  await loadAccessibleAutomation(p, a.id, 'read', true);
  const objDef = run.object_type_id ? (await getRegistry()).byKey.get(run.object_type_id) : null;
  return runAsPerson(p, a, {
    trigger: b.draft ? 'test' : 'manual', draft: !!b.draft, dryRun: b.dry_run !== false, input: run.input,
    record: objDef && run.record_id ? { object: objDef.api_name, id: run.record_id } : null, detail: { replay_of: runId, ...run.trigger_detail }
  });
}

export async function automationRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { folder?: string; state?: string } }>('/v1/automations', async (req) => {
    return { results: (await listAutomationRows(req.principal!, { folder: req.query.folder, state: req.query.state })).map(automationSummary) };
  });

  app.post<{ Body: AutomationInput }>('/v1/automations', async (req, reply) => {
    const r = await createAutomation(req.principal!, req.body ?? {});
    reply.code(201);
    return { ...automationOut(r.automation), warnings: r.warnings };
  });

  app.get<{ Params: KeyParams }>('/v1/automations/:key', async (req) => {
    return automationOut(await loadAccessibleAutomation(req.principal!, req.params.key));
  });

  app.patch<{ Params: KeyParams; Body: { name?: string; key?: string; description?: string | null; folder?: string | null } }>('/v1/automations/:key', async (req) =>
    automationOut(await updateAutomationSettings(req.principal!, req.params.key, req.body ?? {})));

  app.put<{ Params: KeyParams; Body: DraftInput }>('/v1/automations/:key/draft', async (req) => {
    const r = await saveDraft(req.principal!, req.params.key, req.body ?? {});
    return { ...automationOut(r.automation), warnings: r.warnings };
  });

  app.post<{ Params: KeyParams }>('/v1/automations/:key/publish', async (req) => {
    const r = await publishAutomation(req.principal!, req.params.key);
    await auditEvent(req.principal!, 'automation.published', { type: 'automation', id: r.automation.id }, { key: r.automation.key, scopes: r.automation.published_config?.scopes, scopes_added: r.scopes_added }, req);
    return { ...automationOut(r.automation), scopes_added: r.scopes_added };
  });

  app.post<{ Params: KeyParams }>('/v1/automations/:key/revert', async (req) => automationOut(await revertDraft(req.principal!, req.params.key)));

  for (const [path, on] of [['on', true], ['off', false]] as const) {
    app.post<{ Params: KeyParams }>(`/v1/automations/:key/${path}`, async (req) => {
      const a = await setAutomationState(req.principal!, req.params.key, on);
      await auditEvent(req.principal!, 'automation.state_changed', { type: 'automation', id: a.id }, { key: a.key, state: a.state }, req);
      return automationOut(a);
    });
  }

  // Enroll records by hand: those meeting the trigger now, a list's members or
  // picked records (automations/enroll.ts); preview: true only counts them
  app.post<{ Params: KeyParams; Body: EnrollInput }>('/v1/automations/:key/enroll', async (req) => {
    const r = await enrollRecords(req.principal!, req.params.key, req.body ?? {});
    if (r.enrolled) {
      const a = await loadAccessibleAutomation(req.principal!, req.params.key, 'edit');
      await auditEvent(req.principal!, 'automation.records_enrolled', { type: 'automation', id: a.id },
        { key: a.key, mode: req.body?.mode, object: r.object, enrolled: r.enrolled, list: req.body?.list ?? null }, req);
    }
    return r;
  });

  app.get<{ Params: KeyParams }>('/v1/automations/:key/versions', async (req) => listVersions(req.principal!, req.params.key));
  app.get<{ Params: KeyParams & { version: string } }>('/v1/automations/:key/versions/:version', async (req) => getVersion(req.principal!, req.params.key, req.params.version));
  app.post<{ Params: KeyParams & { version: string } }>('/v1/automations/:key/versions/:version/restore', async (req) => {
    const r = await restoreVersion(req.principal!, req.params.key, req.params.version);
    return { ...automationOut(r.automation), warnings: r.warnings };
  });

  app.get<{ Params: KeyParams; Querystring: { draft?: string } }>('/v1/automations/:key/flowchart', async (req) => {
    const a = await loadAccessibleAutomation(req.principal!, req.params.key);
    const draft = req.query.draft === '1' || !a.source;
    return { mermaid: draft ? flowchart(a.draft_source, a.draft_config) : flowchart(a.source, a.published_config!), draft };
  });

  app.post<{ Params: KeyParams; Body: RunInput }>('/v1/automations/:key/test', async (req) => testAutomation(req.principal!, req.params.key, req.body ?? {}));
  app.post<{ Params: KeyParams; Body: RunInput }>('/v1/automations/:key/run', async (req) => runAutomationNow(req.principal!, req.params.key, req.body ?? {}));
  app.post<{ Params: KeyParams; Body: { input?: unknown; view?: string; draft?: boolean; confirmed?: boolean } }>('/v1/automations/:key/call', async (req) =>
    callFromView(req.principal!, req.params.key, req.body ?? {}));

  // ---- runs ----
  app.get<{ Querystring: { automation?: string; status?: string; object?: string; record_id?: string; limit?: string; before?: string } }>('/v1/automation-runs', async (req) =>
    listRuns(req.principal!, { ...req.query, limit: req.query.limit ? Number(req.query.limit) : undefined }));
  app.get<{ Querystring: { from?: string; to?: string } }>('/v1/automation-runs/export', async (req, reply) => {
    const body = await exportRange(req.principal!, req.query.from ?? '', req.query.to ?? '');
    reply.header('content-type', 'application/gzip');
    reply.header('content-disposition', `attachment; filename="automation-runs-${req.query.from}-to-${req.query.to}.jsonl.gz"`);
    return reply.send(body);
  });
  app.get<{ Params: { id: string } }>('/v1/automation-runs/:id', async (req) => getRun(req.principal!, req.params.id));
  app.post<{ Params: { id: string } }>('/v1/automation-runs/:id/cancel', async (req) => cancelRun(req.principal!, req.params.id));
  app.post<{ Params: { id: string }; Body: { draft?: boolean; dry_run?: boolean } }>('/v1/automation-runs/:id/replay', async (req) => replayRun(req.principal!, req.params.id, req.body ?? {}));

  // the record page's Automations tab
  app.get<{ Params: { object: string; id: string } }>('/v1/objects/:object/:id/automations', async (req) => recordAutomations(req.principal!, req.params.object, req.params.id));

  // ---- settings ----
  app.get('/v1/automation-settings', async (req) => getSettings(req.principal!));
  app.put<{ Body: SettingsInput }>('/v1/automation-settings', async (req) => updateSettings(req.principal!, req.body ?? {}, req));

  // ---- connections ----
  app.get('/v1/connections', async (req) => listConnections(req.principal!));
  app.post<{ Body: ConnectionInput }>('/v1/connections', async (req, reply) => {
    reply.code(201);
    return createConnection(req.principal!, req.body ?? {}, req);
  });
  app.patch<{ Params: { name: string }; Body: ConnectionInput }>('/v1/connections/:name', async (req) => updateConnection(req.principal!, req.params.name, req.body ?? {}, req));
  app.put<{ Params: { name: string }; Body: { secret?: unknown } }>('/v1/connections/:name/secret', async (req) => setConnectionSecret(req.principal!, req.params.name, req.body?.secret, req));
  app.delete<{ Params: { name: string } }>('/v1/connections/:name', async (req, reply) => {
    await deleteConnection(req.principal!, req.params.name, req);
    reply.code(204);
  });

  // ---- inbound webhook sources ----
  app.get('/v1/inbound-webhooks', async (req) => listSources(req.principal!));
  app.post<{ Body: SourceInput }>('/v1/inbound-webhooks', async (req, reply) => {
    reply.code(201);
    return createSource(req.principal!, req.body ?? {}, req);
  });
  app.patch<{ Params: { key: string }; Body: SourceInput & { enabled?: unknown } }>('/v1/inbound-webhooks/:key', async (req) => updateSource(req.principal!, req.params.key, req.body ?? {}, req));
  app.put<{ Params: { key: string }; Body: { secret?: unknown; generate?: boolean } }>('/v1/inbound-webhooks/:key/secret', async (req) =>
    setSourceSecret(req.principal!, req.params.key, req.body?.secret, req.body?.generate === true, req));
  app.delete<{ Params: { key: string } }>('/v1/inbound-webhooks/:key', async (req, reply) => {
    await deleteSource(req.principal!, req.params.key, req);
    reply.code(204);
  });
}
