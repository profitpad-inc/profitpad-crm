import { newClient, pool, quoteIdent, withTx, type Db } from '../db.js';
import { ApiError, badRequest, forbidden } from '../errors.js';
import { noneHidden, type Principal } from '../auth.js';
import { getRegistry, type ObjectDef } from '../registry.js';
import { compileFilterGroups, type FilterGroup } from '../search.js';
import { queueApiEmail } from '../notifications/emails.js';
import { currentVersionId, loadAutomation, loadVersion, type AutomationRow } from './store.js';
import { storedConfig, type AutomationConfig, type Trigger } from './model.js';
import { executeRun, loadRun, type RunOutcome, type RunRow } from './runtime.js';
import { sandboxBusy, sandboxCapacity } from './sandbox.js';
import { nextRun } from './schedule.js';
import { personRunScopes, requireCoverage, requireDraftConnectionAccess, type PersonRunScope } from './access.js';
import { parseScope } from './model.js';
import type { RunIdentity } from './access.js';

// The automation engine (docs/automations.md): turns record changes,
// criteria, schedules and calls into runs, and runs them. Runs live in
// auth.automation_runs (a queue: for update skip locked, like the email
// worker); record changes arrive through meta.automation_outbox, filled by a
// trigger on meta.record_history like webhooks.

const POLL_MS = 1000;
const RETRY_MINUTES = [1, 5, 30, 120, 360];
const PAUSE_AFTER_FAILURES = 5;
const MAX_RUNS_PER_RECORD_MINUTE = 10;
const CRITERIA_BATCH = 1000;
// event-started runs wait while their automation is off; these always run
const ON_REQUEST = new Set(['view', 'template', 'automation', 'mcp', 'manual', 'test', 'replay']);

type Log = { error: (o: unknown, m: string) => void; warn?: (o: unknown, m: string) => void };

// ---- the published automations that are on ------------------------------------------

interface LiveAutomation {
  id: string;
  key: string;
  name: string;
  config: AutomationConfig;
}

let live: LiveAutomation[] = [];
let liveAt = 0;

async function liveAutomations(force = false): Promise<LiveAutomation[]> {
  if (!force && Date.now() - liveAt < 10_000) return live;
  const { rows } = await pool.query(
    `select pc_0065_id as id, key, coalesce(name, key) as name, config from crm.pc_0065
     where record_status = 'active' and state @> '{on}' and status @> '{published}' and config is not null`
  );
  live = rows.map((r) => ({ id: r.id, key: r.key, name: r.name, config: storedConfig(JSON.parse(r.config)) }));
  liveAt = Date.now();
  return live;
}

async function settings() {
  const { rows } = await pool.query('select enabled, max_chain_depth from auth.automation_settings');
  return rows[0] ?? { enabled: true, max_chain_depth: 5 };
}

// Which objects the capture trigger copies changes of, and the timers for
// schedules and criteria. reset: an automation whose triggers changed (its
// timers start over).
export async function syncTriggers(reset?: string): Promise<void> {
  const list = await liveAutomations(true);
  const reg = await getRegistry();
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('delete from auth.automation_watch');
    for (const a of list) {
      const objects = new Set(a.config.triggers.filter((t) => t.type === 'record' || t.type === 'criteria').map((t) => reg.byKey.get((t as { object: string }).object)?.object_type_id).filter(Boolean) as string[]);
      for (const code of objects) await client.query('insert into auth.automation_watch (automation_id, object_type_id) values ($1, $2) on conflict do nothing', [a.id, code]);
    }
    if (reset) await client.query('delete from auth.automation_timers where automation_id = $1', [reset]);
    await client.query('delete from auth.automation_timers where automation_id <> all ($1)', [list.map((a) => a.id)]);
    for (const a of list) {
      for (const [i, t] of a.config.triggers.entries()) {
        if (t.type !== 'schedule' && t.type !== 'criteria') continue;
        const next = t.type === 'schedule' ? nextRun(t, new Date()) : new Date();
        await client.query('insert into auth.automation_timers (automation_id, trigger_index, next_at) values ($1, $2, $3) on conflict do nothing', [a.id, i, next]);
      }
      await client.query('delete from auth.automation_timers where automation_id = $1 and trigger_index >= $2', [a.id, a.config.triggers.length]);
    }
    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

// ---- making runs -------------------------------------------------------------------

export interface EnqueueInput {
  automationId: string;
  trigger: string;
  actsAs: string;
  startedBy?: string | null;
  personScopes?: PersonRunScope[] | null;
  draft?: boolean;
  dryRun?: boolean;
  triggerDetail?: Record<string, unknown>;
  objectTypeId?: string | null;
  recordId?: string | null;
  input?: unknown;
  runAt?: Date;
  parentRunId?: string | null;
  enrollmentId?: string | null;
  versionId?: string;
  status?: 'queued' | 'running';
  db?: Db;
}

export async function enqueueRun(i: EnqueueInput): Promise<string> {
  const db = i.db ?? pool;
  let versionId = i.versionId;
  if (!versionId) versionId = await currentVersionId(await loadAutomation(i.automationId), !!i.draft);
  const { rows } = await db.query<{ id: string }>(
    `insert into auth.automation_runs (automation_id, version_id, draft, dry_run, trigger, trigger_detail, object_type_id, record_id, acts_as, started_by,
       status, run_at, parent_run_id, enrollment_id, input, started_at, locked_until, person_scopes, child_history_scopes)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
       case when $11 = 'running' then now() end, case when $11 = 'running' then now() + interval '20 minutes' end, $16, '{}')
     returning id::text as id`,
    [i.automationId, versionId, !!i.draft, !!i.dryRun, i.trigger, JSON.stringify(i.triggerDetail ?? {}), i.objectTypeId ?? null, i.recordId ?? null,
      i.actsAs, i.startedBy ?? null, i.status ?? 'queued', i.runAt ?? new Date(), i.parentRunId ?? null, i.enrollmentId ?? null,
      i.input === undefined ? null : JSON.stringify(i.input), i.personScopes ?? null]
  ).catch((err: { code?: string; message: string }) => {
    // the chain limits (auth.admit_child_run, migration 0233), which also sets chain_depth
    if (err.code === 'PCA01') throw badRequest(err.message);
    throw err;
  });
  if ((i.status ?? 'queued') === 'queued') wake();
  return rows[0].id;
}

// Writes what happened. Failed runs retry (from the failed step) when the
// failure looks passing and the automation allows retries; too many failures
// in a row pause the automation.
async function finish(run: RunRow, outcome: RunOutcome, exec: Awaited<ReturnType<typeof executeRun>>['exec'], log?: Log): Promise<void> {
  const base = [
    run.id,
    exec ? JSON.stringify({ value: outcome.status === 'succeeded' ? outcome.output ?? null : null, logs: exec.logs }) : null,
    exec ? [...exec.scopesUsed] : [],
    exec ? JSON.stringify([...exec.touched.values()]) : '[]',
    exec?.aiTokens ?? 0,
    exec?.aiCost ?? 0
  ];
  const set = `output = coalesce($2::jsonb, output), scopes_used = (select array(select distinct unnest(scopes_used || $3::text[]))),
    records_touched = records_touched || $4::jsonb, ai_tokens = ai_tokens + $5, ai_cost_usd = ai_cost_usd + $6, locked_until = null`;
  if (outcome.status === 'succeeded') {
    await pool.query(`update auth.automation_runs set ${set}, status = 'succeeded', error = null, state = '{}', finished_at = now() where id = $1`, base);
  } else if (outcome.status === 'waiting') {
    await pool.query(`update auth.automation_runs set ${set}, status = 'waiting', run_at = $7 where id = $1`, [...base, outcome.until]);
  } else if (outcome.status === 'canceled') {
    await pool.query(`update auth.automation_runs set ${set}, status = 'canceled', error = $7, state = '{}', finished_at = now() where id = $1`, [...base, outcome.reason]);
  } else {
    const version = run.version_id ? await pool.query('select config from ui.automation_versions where id = $1', [run.version_id]) : null;
    const retries = storedConfig(version?.rows[0]?.config).retries;
    if (outcome.retryable && !ON_REQUEST.has(run.trigger) && run.attempt < retries) {
      const minutes = RETRY_MINUTES[Math.min(run.attempt, RETRY_MINUTES.length - 1)];
      await pool.query(`update auth.automation_runs set ${set}, status = 'queued', attempt = attempt + 1, error = $7, run_at = now() + make_interval(mins => $8) where id = $1`,
        [...base, outcome.error, minutes]);
      return;
    }
    await pool.query(`update auth.automation_runs set ${set}, status = 'failed', error = $7, state = '{}', finished_at = now() where id = $1`, [...base, outcome.error.slice(0, 4000)]);
  }
  if (run.enrollment_id && outcome.status !== 'waiting') {
    await pool.query(`update auth.automation_enrollments set status = $2, left_at = now(), reason = $3 where id = $1 and status = 'active'`,
      [run.enrollment_id, outcome.status === 'succeeded' ? 'finished' : outcome.status === 'canceled' ? 'unenrolled' : 'failed',
        outcome.status === 'failed' ? outcome.error.slice(0, 500) : outcome.status === 'canceled' ? outcome.reason : null]);
  }
  if (outcome.status === 'failed' && !run.draft && !ON_REQUEST.has(run.trigger)) await maybePause(run.automation_id, log);
}

async function maybePause(automationId: string, log?: Log) {
  const { rows } = await pool.query(
    `select status from auth.automation_runs where automation_id = $1 and not draft and status in ('succeeded', 'failed')
       and trigger <> all ($2) order by id desc limit $3`,
    [automationId, [...ON_REQUEST], PAUSE_AFTER_FAILURES]
  );
  if (rows.length < PAUSE_AFTER_FAILURES || rows.some((r) => r.status !== 'failed')) return;
  const { rows: changed } = await pool.query(
    `update crm.pc_0065 set state = '{paused}', paused_reason = $2 where pc_0065_id = $1 and state @> '{on}' returning name, created_by`,
    [automationId, `${PAUSE_AFTER_FAILURES} runs failed in a row (${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC). Fix it, then turn it on again.`]
  );
  if (!changed.length) return;
  await syncTriggers().catch(() => undefined);
  // tell whoever made it (best effort: notification emails may be off)
  const maker = /^user:([0-9a-f]{10})$/.exec(changed[0].created_by ?? '')?.[1];
  if (maker) {
    const system: Principal = { keyId: null, name: 'automations', scopes: new Set(['read']), userId: null, actor: 'system:automations', permissions: null };
    await queueApiEmail(system, {
      to: [maker], subject: `Automation paused: ${changed[0].name}`,
      text: `The automation "${changed[0].name}" failed ${PAUSE_AFTER_FAILURES} times in a row, so the CRM paused it. Its execution history shows what went wrong.`,
      link: `/objects/automations/${automationId}`, link_label: 'Open the automation'
    }).catch((err) => log?.warn?.(err, 'could not send the paused automation email'));
  }
}

// Runs a run now, in this request (views, the MCP, tests and child runs that
// wait), and returns how it ended.
export async function runNow(i: EnqueueInput, historyParents: readonly string[] = []): Promise<{ run_id: string; status: string; output: unknown; error: string | null; until?: Date }> {
  const id = await enqueueRun({ ...i, status: 'running' });
  const run = await loadRun(id);
  await noteRun(run);
  const { outcome, exec } = await executeRun(run, historyParents);
  await finish(run, outcome, exec);
  return {
    run_id: id,
    status: outcome.status,
    output: outcome.status === 'succeeded' ? outcome.output : null,
    error: outcome.status === 'failed' ? outcome.error : outcome.status === 'canceled' ? outcome.reason : null,
    ...(outcome.status === 'waiting' ? { until: outcome.until } : {})
  };
}

// runAutomation(key) from inside a run: the other automation runs with its
// own published version and scopes, as the same person or the automation user.
export async function startChildRun(parent: RunRow, parentId: RunIdentity, key: string, input: unknown, wait: boolean, historyParents: readonly string[]) {
  const target = await loadAutomation(key);
  if (!target.published_config) throw badRequest(`automation "${key}" is not published`);
  const { max_chain_depth } = await settings();
  if (parent.chain_depth + 1 > max_chain_depth) throw badRequest(`automations calling automations stopped at depth ${max_chain_depth} (Settings > Automations)`);
  const base: EnqueueInput = {
    automationId: target.id, trigger: 'automation', actsAs: parentId.actsAs === 'automation' ? 'automation' : parentId.actsAs,
    personScopes: parent.person_scopes, startedBy: parent.started_by, dryRun: parent.dry_run, triggerDetail: { from_automation: parent.automation_id, from_run: parent.id },
    input, parentRunId: parent.id
  };
  if (!wait) return { run_id: await enqueueRun(base), status: 'queued', output: null, error: null };
  const r = await runNow(base, [...historyParents, parent.id]);
  if (r.status === 'failed') throw new ApiError(502, `automation "${key}" failed: ${r.error}`, 'automation_failed', { run_id: r.run_id });
  return r;
}

// Run on request: by a person (Run now, the MCP, a view), as that person.
export async function runAsPerson(p: Principal, a: AutomationRow, opts: { trigger: 'view' | 'mcp' | 'manual' | 'test'; draft?: boolean; dryRun?: boolean; input?: unknown; record?: { object: string; id: string } | null; detail?: Record<string, unknown> }) {
  if (!p.userId) throw forbidden('a person must be signed in to run an automation');
  const config = opts.draft ? a.draft_config : a.published_config;
  if (!config) throw badRequest('this automation has not been published; run its draft with test_automation');
  let versionId: string | undefined;
  if (opts.draft) {
    // Authorize the exact draft that will run, using the initiating credential.
    versionId = await currentVersionId(a, true);
    const version = await loadVersion(versionId);
    requireDraftConnectionAccess(p, version.config.scopes.map(parseScope));
  }
  let objectTypeId: string | null = null;
  if (opts.record) {
    const obj = (await getRegistry()).byKey.get(opts.record.object);
    if (!obj) throw badRequest(`no object "${opts.record.object}"`);
    objectTypeId = obj.object_type_id;
  }
  return runNow({
    automationId: a.id, versionId, trigger: opts.trigger, actsAs: p.userId, personScopes: personRunScopes(p), startedBy: p.actor, draft: !!opts.draft, dryRun: !!opts.dryRun,
    triggerDetail: opts.detail ?? {}, objectTypeId, recordId: opts.record?.id ?? null, input: opts.input ?? null
  });
}

// A document template's data source ({"automation": "key", "input": ...}):
// the published version as the automation user, with its own scopes, since a
// document is drawn for customers with no one signed in. Only read-only
// automations (callable.read_only), so drawing a document changes nothing.
export async function runForTemplate(key: string, input: unknown, template: { id: string; draft: boolean }) {
  const a = await loadAutomation(key).catch(() => null);
  const config = a?.published_config;
  if (!a || !config) throw badRequest(`no published automation "${key}"`);
  if (!config.callable.read_only) throw forbidden(`automation "${key}" is not read-only (callable.read_only), so document templates cannot use it`);
  const r = await runNow({
    automationId: a.id, trigger: 'template', actsAs: 'automation', startedBy: `document_template:${template.id}`,
    triggerDetail: { template: template.id, draft: template.draft, read_only: true }, input: input ?? null
  });
  if (r.status === 'failed') throw new ApiError(502, `automation "${key}" failed: ${r.error}`, 'automation_failed', { run_id: r.run_id });
  return r.output;
}

// A test that acts as the automation user (as a trigger would), with its
// draft scopes: only for people whose access covers those scopes.
export async function testAsAutomation(p: Principal, a: AutomationRow, opts: { dryRun: boolean; input?: unknown; record?: { object: string; id: string } | null }) {
  // Authorize the saved version that will run, even if the draft changes afterward.
  const versionId = await currentVersionId(a, true);
  const version = await loadVersion(versionId);
  await requireCoverage(p, version.config.scopes.map(parseScope), 'test this automation as the automation user');
  let objectTypeId: string | null = null;
  if (opts.record) objectTypeId = (await getRegistry()).byKey.get(opts.record.object)?.object_type_id ?? null;
  return runNow({
    automationId: a.id, versionId, trigger: 'test', actsAs: 'automation', startedBy: p.actor, draft: true, dryRun: opts.dryRun,
    objectTypeId, recordId: opts.record?.id ?? null, input: opts.input ?? null
  });
}

// ---- record events ---------------------------------------------------------------------

interface OutboxRow {
  txid: string;
  object_type_id: string;
  record_id: string;
  property: string;
  old_value: unknown;
  new_value: unknown;
  changed_at: Date;
  changed_by: string | null;
  automation_id: string | null;
  automation_run_id: string | null;
}

const NOT_PROPERTIES = new Set(['record_status', 'merged_ids', 'merged_into_id', 'association', 'updated_at', 'updated_by']);

// The record events one transaction's rows for one record raise.
export function eventsOf(rows: { property: string; old_value: unknown; new_value: unknown }[]) {
  const created = rows.some((r) => r.property === 'created_at' && r.old_value === null);
  const status = rows.find((r) => r.property === 'record_status');
  const changed = rows.filter((r) => !NOT_PROPERTIES.has(r.property) && r.property !== 'created_at' && r.property !== 'created_by').map((r) => r.property);
  const events = new Set<string>();
  if (created) events.add('created');
  else if (changed.length) events.add('updated');
  if (status?.new_value === 'archived') events.add('archived');
  if (status?.old_value === 'archived' && status.new_value === 'active') events.add('restored');
  if (rows.some((r) => r.property === 'association' && r.new_value)) events.add('association_added');
  if (rows.some((r) => r.property === 'association' && r.old_value && !r.new_value)) events.add('association_removed');
  return { events, changed };
}

async function matches(obj: ObjectDef, groups: FilterGroup[] | undefined, ids: string[], db: Db = pool): Promise<Set<string>> {
  if (!groups?.length) return new Set(ids);
  const params: unknown[] = [];
  const where = compileFilterGroups(obj, groups, params, noneHidden);
  params.push(ids);
  const { rows } = await db.query(
    `select t.${quoteIdent(obj.id_column)} as id from crm.${quoteIdent(obj.object_type_id)} t
     where t.${quoteIdent(obj.id_column)} = any($${params.length}) and t.record_status = 'active' and ${where ?? 'true'}`,
    params
  );
  return new Set(rows.map((r) => r.id));
}

async function currentValues(obj: ObjectDef, id: string, props: string[]): Promise<Record<string, unknown>> {
  if (!props.length) return {};
  const cols = props.filter((p) => obj.byName.has(p)).map(quoteIdent);
  if (!cols.length) return {};
  const { rows } = await pool.query(`select ${cols.join(', ')} from crm.${quoteIdent(obj.object_type_id)} where ${quoteIdent(obj.id_column)} = $1`, [id]);
  return rows[0] ?? {};
}

// Whether a record that (now) meets a trigger enrolls, and if so its enrollment
// id. Without enrollment settings every event runs.
async function enroll(a: LiveAutomation, obj: ObjectDef, recordId: string): Promise<{ ok: boolean; enrollmentId: string | null }> {
  const e = a.config.enrollment;
  if (!e) return { ok: true, enrollmentId: null };
  const watch = await currentValues(obj, recordId, e.reenroll_properties);
  const client = await pool.connect();
  try {
    await client.query('begin');
    const { rows } = await client.query(
      'select id::text as id, status, matching, watch_values from auth.automation_enrollments where automation_id = $1 and object_type_id = $2 and record_id = $3 for update',
      [a.id, obj.object_type_id, recordId]
    );
    const row = rows[0];
    let ok = false;
    if (!row) ok = true;
    else if (row.status === 'active') ok = false;
    else if (e.reenroll === 'never') ok = false;
    else if (e.reenroll === 'rematch') ok = row.matching === false;
    else ok = JSON.stringify(row.watch_values ?? {}) !== JSON.stringify(watch);
    let id: string | null = row?.id ?? null;
    if (ok) {
      const up = await client.query<{ id: string }>(
        `insert into auth.automation_enrollments (automation_id, object_type_id, record_id, status, matching, watch_values)
         values ($1, $2, $3, 'active', true, $4)
         on conflict (automation_id, object_type_id, record_id) do update set status = 'active', matching = true, times = auth.automation_enrollments.times + 1,
           watch_values = $4, enrolled_at = now(), left_at = null, reason = null, run_id = null
         returning id::text as id`,
        [a.id, obj.object_type_id, recordId, JSON.stringify(watch)]
      );
      id = up.rows[0].id;
    } else if (row && !row.matching) {
      await client.query('update auth.automation_enrollments set matching = true where id = $1', [row.id]);
    }
    await client.query('commit');
    return { ok, enrollmentId: id };
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

async function noLongerMatching(a: LiveAutomation, obj: ObjectDef, ids: string[]) {
  if (!ids.length || !a.config.enrollment) return;
  const { rows } = await pool.query(
    `update auth.automation_enrollments set matching = false where automation_id = $1 and object_type_id = $2 and record_id = any($3) and matching
     returning id::text as id, status`,
    [a.id, obj.object_type_id, ids]
  );
  if (a.config.enrollment.unenroll_when_not_matching) {
    const active = rows.filter((r) => r.status === 'active').map((r) => r.id);
    if (active.length) await cancelWaiting(active, 'stopped meeting the enrollment criteria');
  }
}

async function cancelWaiting(enrollmentIds: string[], reason: string) {
  const { rows } = await pool.query(
    `update auth.automation_runs set status = 'canceled', error = $2, state = '{}', finished_at = now()
     where enrollment_id = any($1::bigint[]) and status in ('waiting', 'queued') returning enrollment_id::text as e`,
    [enrollmentIds, reason]
  );
  if (rows.length) {
    await pool.query(`update auth.automation_enrollments set status = 'unenrolled', left_at = now(), reason = $2 where id = any($1::bigint[])`, [rows.map((r) => r.e), reason]);
  }
}

async function tooBusy(automationId: string, recordId: string): Promise<boolean> {
  const { rows } = await pool.query(
    `select count(*)::int as n from auth.automation_runs where automation_id = $1 and record_id = $2 and created_at > now() - interval '1 minute'`,
    [automationId, recordId]
  );
  return rows[0].n >= MAX_RUNS_PER_RECORD_MINUTE;
}

async function processOutbox(log: Log): Promise<number> {
  const client = await pool.connect();
  let rows: OutboxRow[] = [];
  try {
    await client.query('begin');
    const { rows: txs } = await client.query('select distinct txid from (select txid from meta.automation_outbox order by id limit 500 for update skip locked) x');
    if (txs.length) {
      const del = await client.query<OutboxRow>(
        `delete from meta.automation_outbox where txid = any($1) returning txid::text, object_type_id, record_id, property, old_value, new_value,
           changed_at, changed_by, automation_id, automation_run_id::text`,
        [txs.map((t) => t.txid)]
      );
      rows = del.rows;
    }
    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
  if (!rows.length) return 0;
  const { enabled, max_chain_depth } = await settings();
  if (!enabled) return rows.length;
  const list = await liveAutomations();
  const reg = await getRegistry();
  const groups = new Map<string, OutboxRow[]>();
  for (const r of rows) {
    const k = `${r.txid}:${r.object_type_id}:${r.record_id}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  for (const g of groups.values()) {
    const obj = reg.byKey.get(g[0].object_type_id);
    if (!obj) continue;
    const recordId = g[0].record_id;
    const { events, changed } = eventsOf(g);
    const byAutomation = g.find((r) => r.automation_id)?.automation_id ?? null;
    const byRun = g.find((r) => r.automation_run_id)?.automation_run_id ?? null;
    let depth = 0;
    if (byRun) {
      const { rows: parent } = await pool.query('select chain_depth from auth.automation_runs where id = $1', [byRun]);
      depth = (parent[0]?.chain_depth ?? 0) + 1;
    }
    for (const a of list) {
      for (const [index, t] of a.config.triggers.entries()) {
        if ((t.type !== 'record' && t.type !== 'criteria') || reg.byKey.get(t.object)?.object_type_id !== obj.object_type_id) continue;
        try {
          if (byAutomation === a.id && !(t.type === 'record' && t.include_own_changes)) continue;
          if (depth > max_chain_depth) {
            log.warn?.({ automation: a.key, record: recordId }, `automation chain stopped at depth ${max_chain_depth}`);
            continue;
          }
          if (t.type === 'record') {
            const hit = t.events.some((ev) => {
              if (ev === 'property_changed') return changed.some((p) => t.properties?.includes(p));
              if (ev === 'updated') return events.has('updated') && (!t.properties?.length || changed.some((p) => t.properties!.includes(p)));
              return events.has(ev);
            });
            if (!hit) continue;
            const ok = await matches(obj, t.filter_groups, [recordId]);
            if (!ok.has(recordId)) {
              await noLongerMatching(a, obj, [recordId]);
              continue;
            }
          } else {
            // criteria: a change may make the record start (or stop) matching
            const ok = await matches(obj, t.filter_groups, [recordId]);
            if (!ok.has(recordId)) {
              await noLongerMatching(a, obj, [recordId]);
              continue;
            }
            if (!a.config.enrollment) {
              // without enrollment settings, a criteria trigger still runs
              // only when the record starts matching
              const { rows: seen } = await pool.query(
                `insert into auth.automation_enrollments (automation_id, object_type_id, record_id, status, matching)
                 values ($1, $2, $3, 'finished', true)
                 on conflict (automation_id, object_type_id, record_id) do update set matching = true where not auth.automation_enrollments.matching
                 returning (xmax = 0) as inserted`,
                [a.id, obj.object_type_id, recordId]
              );
              if (!seen.length) continue;
            }
          }
          if (await tooBusy(a.id, recordId)) {
            log.warn?.({ automation: a.key, record: recordId }, 'automation skipped: more than 10 runs for this record in a minute');
            continue;
          }
          const { ok, enrollmentId } = await enroll(a, obj, recordId);
          if (!ok) continue;
          const runId = await enqueueRun({
            automationId: a.id, trigger: t.type, actsAs: 'automation', objectTypeId: obj.object_type_id, recordId,
            triggerDetail: { trigger_index: index, events: [...events], changed, changed_by: g[0].changed_by, ...(byAutomation ? { from_automation: byAutomation } : {}) },
            parentRunId: byRun, enrollmentId
          });
          if (enrollmentId) await pool.query('update auth.automation_enrollments set run_id = $2 where id = $1', [enrollmentId, runId]);
        } catch (err) {
          log.error(err, `automation ${a.key}: could not handle a ${obj.api_name} change`);
        }
      }
    }
  }
  return rows.length;
}

// ---- schedules and criteria -----------------------------------------------------------

async function processTimers(log: Log): Promise<void> {
  const { enabled } = await settings();
  if (!enabled) return;
  const { rows: due } = await pool.query<{ automation_id: string; trigger_index: number }>(
    'select automation_id, trigger_index from auth.automation_timers where next_at <= now() order by next_at limit 50'
  );
  if (!due.length) return;
  const list = await liveAutomations();
  const reg = await getRegistry();
  for (const d of due) {
    const a = list.find((x) => x.id === d.automation_id);
    const t: Trigger | undefined = a?.config.triggers[d.trigger_index];
    if (!a || !t || (t.type !== 'schedule' && t.type !== 'criteria')) {
      await pool.query('delete from auth.automation_timers where automation_id = $1 and trigger_index = $2', [d.automation_id, d.trigger_index]);
      continue;
    }
    // claim it: move next_at first, so another API process skips it
    const next = t.type === 'schedule' ? nextRun(t, new Date()) : new Date(Date.now() + t.check_every_minutes * 60_000);
    const { rowCount } = await pool.query(
      'update auth.automation_timers set next_at = $3 where automation_id = $1 and trigger_index = $2 and next_at <= now()',
      [a.id, d.trigger_index, next]
    );
    if (!rowCount) continue;
    try {
      if (t.type === 'schedule') {
        const { rows: running } = await pool.query(
          `select 1 from auth.automation_runs where automation_id = $1 and trigger = 'schedule' and status in ('queued', 'running') limit 1`, [a.id]
        );
        // a slow schedule never piles up runs
        if (!running.length) await enqueueRun({ automationId: a.id, trigger: 'schedule', actsAs: 'automation', triggerDetail: { trigger_index: d.trigger_index } });
        continue;
      }
      const obj = reg.byKey.get(t.object);
      if (!obj) continue;
      const params: unknown[] = [];
      const where = compileFilterGroups(obj, t.filter_groups, params, noneHidden);
      const { rows: hits } = await pool.query(
        `select t.${quoteIdent(obj.id_column)} as id from crm.${quoteIdent(obj.object_type_id)} t
         where t.record_status = 'active' and ${where ?? 'true'} limit ${CRITERIA_BATCH}`,
        params
      );
      const ids = hits.map((h) => h.id as string);
      // records that matched before and no longer do
      const { rows: gone } = await pool.query(
        `select record_id from auth.automation_enrollments where automation_id = $1 and object_type_id = $2 and matching and record_id <> all($3)`,
        [a.id, obj.object_type_id, ids]
      );
      if (gone.length && hits.length < CRITERIA_BATCH) {
        if (a.config.enrollment) await noLongerMatching(a, obj, gone.map((g) => g.record_id));
        else await pool.query('update auth.automation_enrollments set matching = false where automation_id = $1 and object_type_id = $2 and record_id = any($3)', [a.id, obj.object_type_id, gone.map((g) => g.record_id)]);
      }
      const { rows: known } = await pool.query(
        'select record_id from auth.automation_enrollments where automation_id = $1 and object_type_id = $2 and matching and record_id = any($3)',
        [a.id, obj.object_type_id, ids]
      );
      const already = new Set(known.map((k) => k.record_id));
      for (const id of ids) {
        if (already.has(id)) continue;
        if (!a.config.enrollment) {
          await pool.query(
            `insert into auth.automation_enrollments (automation_id, object_type_id, record_id, status, matching) values ($1, $2, $3, 'finished', true)
             on conflict (automation_id, object_type_id, record_id) do update set matching = true`,
            [a.id, obj.object_type_id, id]
          );
          await enqueueRun({ automationId: a.id, trigger: 'criteria', actsAs: 'automation', objectTypeId: obj.object_type_id, recordId: id, triggerDetail: { trigger_index: d.trigger_index } });
          continue;
        }
        const { ok, enrollmentId } = await enroll(a, obj, id);
        if (!ok) continue;
        const runId = await enqueueRun({ automationId: a.id, trigger: 'criteria', actsAs: 'automation', objectTypeId: obj.object_type_id, recordId: id, triggerDetail: { trigger_index: d.trigger_index }, enrollmentId });
        await pool.query('update auth.automation_enrollments set run_id = $2 where id = $1', [enrollmentId, runId]);
      }
    } catch (err) {
      log.error(err, `automation ${a.key}: trigger ${d.trigger_index} failed`);
    }
  }
}

// ---- running the queue -----------------------------------------------------------------

// Before a waiting run wakes: has the record met the unenrollment criteria?
async function unenrollReason(run: RunRow): Promise<string | null> {
  if (!run.enrollment_id || !run.object_type_id || !run.record_id || run.status !== 'running' || !run.state?.delays) return null;
  const version = await pool.query('select config from ui.automation_versions where id = $1', [run.version_id]);
  const cfg = storedConfig(version.rows[0]?.config);
  const e = cfg.enrollment;
  if (!e) return null;
  const obj = (await getRegistry()).byKey.get(run.object_type_id);
  if (!obj) return null;
  const { rows } = await pool.query(`select record_status from crm.${quoteIdent(obj.object_type_id)} where ${quoteIdent(obj.id_column)} = $1`, [run.record_id]);
  if (!rows[0] || rows[0].record_status !== 'active') return 'the record was archived or deleted';
  if (e.unenroll_filter_groups.length && (await matches(obj, e.unenroll_filter_groups, [run.record_id])).has(run.record_id)) return 'met the unenrollment criteria';
  if (e.unenroll_when_not_matching) {
    const index = Number(run.trigger_detail.trigger_index);
    const t = cfg.triggers[index];
    const groups = t && (t.type === 'record' || t.type === 'criteria') ? t.filter_groups : undefined;
    const still = await matches(obj, groups, [run.record_id]);
    if (!still.has(run.record_id)) return 'stopped meeting the enrollment criteria';
  }
  return null;
}

async function claim(n: number): Promise<RunRow[]> {
  if (n <= 0) return [];
  const { enabled } = await settings();
  const { rows } = await pool.query<{ id: string }>(
    `with c as (
       select r.id from auth.automation_runs r
       join crm.pc_0065 a on a.pc_0065_id = r.automation_id and a.record_status = 'active'
       where r.status in ('queued', 'waiting') and r.run_at <= now()
         and ($2 or r.trigger = any($3))
         and (r.draft or r.trigger = any($3) or a.state @> '{on}')
       order by r.run_at limit $1 for update of r skip locked)
     update auth.automation_runs r set status = 'running', started_at = coalesce(r.started_at, now()), locked_until = now() + interval '20 minutes'
     from c where r.id = c.id returning r.id::text as id`,
    [n * 3, enabled, [...ON_REQUEST]]
  );
  const runs: RunRow[] = [];
  for (const r of rows) runs.push(await loadRun(r.id));
  // concurrency per automation: put back what is over the limit
  const counts = new Map<string, number>();
  const { rows: running } = await pool.query(
    `select automation_id, count(*)::int as n from auth.automation_runs where status = 'running' and id <> all($1::bigint[]) group by 1`,
    [rows.map((r) => r.id)]
  );
  for (const r of running) counts.set(r.automation_id, r.n);
  const take: RunRow[] = [];
  const back: string[] = [];
  for (const run of runs) {
    const limit = storedConfig((await pool.query('select config from ui.automation_versions where id = $1', [run.version_id])).rows[0]?.config).concurrency;
    const used = counts.get(run.automation_id) ?? 0;
    if (take.length < n && used < limit) {
      take.push(run);
      counts.set(run.automation_id, used + 1);
    } else back.push(run.id);
  }
  if (back.length) {
    await pool.query(`update auth.automation_runs set status = case when state = '{}'::jsonb then 'queued' else 'waiting' end, locked_until = null where id = any($1::bigint[])`, [back]);
  }
  return take;
}

// Runs whose API process stopped mid-run: tried again (from the last finished step).
async function recover(): Promise<void> {
  await pool.query(
    `update auth.automation_runs set status = 'queued', attempt = attempt + 1, locked_until = null, error = 'the server restarted during the run'
     where status = 'running' and locked_until < now() and attempt < 3`
  );
  await pool.query(
    `update auth.automation_runs set status = 'failed', locked_until = null, finished_at = now(), error = 'the server stopped during this run three times'
     where status = 'running' and locked_until < now()`
  );
}

// The automation's first_run_at and last_run_at (migration 0179) and
// run_count (0187), from the run's start. Real runs only (not tests or dry
// runs), and without record history, so runs do not fill the automation's
// Changes tab. The run's counted flag counts it once, though a waiting,
// retried or recovered run comes through here again.
async function noteRun(run: RunRow): Promise<void> {
  if (run.draft || run.dry_run || run.trigger === 'test') return;
  await withTx({ actor: 'system:automations', source: 'automations' }, async (c) => {
    await c.query("select set_config('crm.skip_history', 'on', true)");
    await c.query(
      `with r as (update auth.automation_runs set counted = true where id = $1 and not counted returning automation_id)
       update crm.pc_0065 set run_count = coalesce(run_count, 0) + 1 where pc_0065_id in (select automation_id from r)`,
      [run.id]
    );
    await c.query(
      `update crm.pc_0065 set first_run_at = coalesce(first_run_at, $2), last_run_at = greatest(last_run_at, $2)
       where pc_0065_id = $1 and (first_run_at is null or last_run_at is null or last_run_at < $2)`,
      [run.automation_id, run.created_at]
    );
  }).catch(() => undefined);
}

async function runOne(run: RunRow, log: Log): Promise<void> {
  await noteRun(run);
  try {
    const reason = await unenrollReason(run);
    if (reason) {
      await finish(run, { status: 'canceled', reason }, null, log);
      return;
    }
    const { outcome, exec } = await executeRun(run);
    await finish(run, outcome, exec, log);
  } catch (err) {
    log.error(err, `automation run ${run.id} failed in the engine`);
    await finish(run, { status: 'failed', error: (err as Error).message, retryable: true }, null, log).catch(() => undefined);
  }
}

let wakeWorker: () => void = () => undefined;
export const wake = () => wakeWorker();

export function startAutomationWorker(log: Log) {
  let running = false;
  let again = false;
  let stopped = false;
  let ticks = 0;
  const inFlight = new Set<Promise<void>>();
  const run = async () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        while ((await processOutbox(log)) > 0) {
          // keep going while there is a backlog
        }
        await processTimers(log);
        const free = sandboxCapacity() - sandboxBusy() - inFlight.size;
        for (const r of await claim(free)) {
          const p = runOne(r, log).finally(() => {
            inFlight.delete(p);
            wakeWorker();
          });
          inFlight.add(p);
        }
      } while (again && !stopped);
    } catch (err) {
      log.error(err, 'automation worker failed');
    } finally {
      running = false;
    }
  };
  wakeWorker = () => {
    if (!stopped) void run();
  };
  const tick = setInterval(() => {
    ticks++;
    if (ticks % 30 === 0) {
      void recover().catch((err) => log.error(err, 'automation recovery failed'));
      void syncTriggers().catch((err) => log.error(err, 'automation trigger sync failed'));
    }
    wakeWorker();
  }, POLL_MS);

  let listener: ReturnType<typeof newClient> | null = null;
  let reconnect: NodeJS.Timeout | null = null;
  const listen = async () => {
    const client = newClient();
    let failed = false;
    const fail = (err: unknown) => {
      if (failed) return;
      failed = true;
      log.error(err, 'automation listener lost its connection; reconnecting');
      if (listener === client) listener = null;
      client.end().catch(() => undefined);
      if (!stopped) reconnect = setTimeout(listen, 1000);
    };
    client.on('error', fail);
    client.on('notification', () => wakeWorker());
    try {
      await client.connect();
      await client.query('listen automation_outbox');
      if (stopped) return void client.end().catch(() => undefined);
      listener = client;
      wakeWorker();
    } catch (err) {
      fail(err);
    }
  };
  void listen();
  void syncTriggers().catch((err) => log.error(err, 'automation trigger sync failed'));

  return () => {
    stopped = true;
    clearInterval(tick);
    if (reconnect) clearTimeout(reconnect);
    listener?.end().catch(() => undefined);
  };
}
