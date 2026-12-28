import type pg from 'pg';
import { databaseLost, newClient, pool, quoteIdent, withTx, type Db } from '../db.js';
import { whenDatabaseIsBack } from '../db-patience.js';
import { ApiError, badRequest, forbidden } from '../errors.js';
import { noneHidden, type Principal } from '../auth.js';
import { getRegistry, type ObjectDef } from '../registry.js';
import { compileFilterGroups, type FilterGroup } from '../search.js';
import { queueApiEmail } from '../notifications/emails.js';
import { currentVersionId, loadAutomation, loadVersion, type AutomationRow } from './store.js';
import { DEFAULT_CONFIG, storedConfig, type AutomationConfig, type Trigger } from './model.js';
import { executeRun, loadRun, type RunOutcome, type RunRow } from './runtime.js';
import { sandboxCapacity } from './sandbox.js';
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
// history rows turned into runs per transaction; runs start between batches
const OUTBOX_ROWS = 500;
// tries before a change is set aside, and the waits between them
const CHANGE_TRIES = 5;
const CHANGE_WAIT_SECONDS = [10, 60, 300, 1800];
const SET_ASIDE_DAYS = 30;
const COUNT_EVERY_TICKS = 5;
// a stop waits this long for the batch in progress; one cut off is undone whole
const STOP_WAIT_MS = 8000;
// A run ended while the database was away: its outcome waits as long as its
// lease lasts, since after that it would be run again. Someone who waits for
// the answer gets it, or an error, after the shorter time.
const LEASE_MINUTES = 20;
const OUTCOME_WAIT_MS = (LEASE_MINUTES - 1) * 60_000;
const ANSWER_WAIT_MS = 20_000;
// times a run goes back in the queue because the database went away under it;
// after that it counts as failed, in case the run itself is what brings it down
const MAX_LOST = 5;
const SYSTEM = { actor: 'system:automations', source: 'automations' };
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

async function settings(db: Db = pool) {
  const { rows } = await db.query('select enabled, max_chain_depth from auth.automation_settings');
  return rows[0] ?? { enabled: true, max_chain_depth: 5 };
}

// Which objects the capture trigger copies changes of, and the timers for
// schedules and criteria. reset: an automation whose triggers changed (its
// timers start over).
export async function syncTriggers(reset?: string): Promise<void> {
  const list = await liveAutomations(true);
  limitsAt = 0;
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
       case when $11 = 'running' then now() end, case when $11 = 'running' then now() + make_interval(mins => ${LEASE_MINUTES}) end, $16, '{}')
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
// Waits while the database is away. again: an earlier try may have gone through
// already, and the run may even be going on elsewhere since, so then only the
// row this turn of the run left is written (its lease).
type RunExec = Awaited<ReturnType<typeof executeRun>>['exec'];
function finish(run: RunRow, outcome: RunOutcome, exec: RunExec, log?: Log): Promise<void> {
  return whenDatabaseIsBack((again) => writeOutcome(run, outcome, exec, again, log), OUTCOME_WAIT_MS);
}

async function writeOutcome(run: RunRow, outcome: RunOutcome, exec: RunExec, again: boolean, log?: Log): Promise<void> {
  const row = `id = $1${again && run.lease ? ` and status = 'running' and extract(epoch from locked_until) = ${Number(run.lease)}` : ''}`;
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
    await pool.query(`update auth.automation_runs set ${set}, status = 'succeeded', error = null, state = '{}', finished_at = now() where ${row}`, base);
  } else if (outcome.status === 'waiting') {
    await pool.query(`update auth.automation_runs set ${set}, status = 'waiting', run_at = $7 where ${row}`, [...base, outcome.until]);
  } else if (outcome.status === 'canceled') {
    await pool.query(`update auth.automation_runs set ${set}, status = 'canceled', error = $7, state = '{}', finished_at = now() where ${row}`, [...base, outcome.reason]);
  } else if (outcome.lost && run.database_lost < MAX_LOST) {
    // not the automation's doing: no attempt is used up, and it goes on from its last finished step
    await pool.query(`update auth.automation_runs set ${set}, status = 'queued', database_lost = database_lost + 1, error = $7, run_at = now() + make_interval(secs => $8) where ${row}`,
      [...base, 'the CRM lost its connection to the database during the run; it goes on from the last finished step', 2 ** run.database_lost]);
    return;
  } else {
    const version = run.version_id ? await pool.query('select config from ui.automation_versions where id = $1', [run.version_id]) : null;
    const retries = storedConfig(version?.rows[0]?.config).retries;
    if (outcome.retryable && !ON_REQUEST.has(run.trigger) && run.attempt < retries) {
      const minutes = RETRY_MINUTES[Math.min(run.attempt, RETRY_MINUTES.length - 1)];
      await pool.query(`update auth.automation_runs set ${set}, status = 'queued', attempt = attempt + 1, error = $7, run_at = now() + make_interval(mins => $8) where ${row}`,
        [...base, outcome.error, minutes]);
      return;
    }
    await pool.query(`update auth.automation_runs set ${set}, status = 'failed', error = $7, state = '{}', finished_at = now() where ${row}`, [...base, outcome.error.slice(0, 4000)]);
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

// Runs someone asked for that hold a sandbox process or wait for one: the
// worker leaves room for them.
let asked = 0;

// Runs a run now, in this request (views, the MCP, tests and child runs that
// wait), and returns how it ended.
export async function runNow(i: EnqueueInput, historyParents: readonly string[] = []): Promise<{ run_id: string; status: string; output: unknown; error: string | null; until?: Date }> {
  const id = await enqueueRun({ ...i, status: 'running' });
  const run = await loadRun(id);
  noteRun(run);
  // a child run borrows a process of its own (sandbox.ts)
  const own = historyParents.length ? 0 : 1;
  asked += own;
  const ended = await executeRun(run, historyParents)
    .catch((err: Error) => {
      if (!databaseLost(err)) throw err;
      return { outcome: { status: 'failed', error: err.message, retryable: false } as RunOutcome, exec: null };
    })
    .finally(() => (asked -= own));
  const { exec } = ended;
  // someone waits for this answer, so it is not put back in the queue
  const outcome: RunOutcome = ended.outcome.status === 'failed' ? { ...ended.outcome, lost: false } : ended.outcome;
  const saved = finish(run, outcome, exec);
  let limit: NodeJS.Timeout | undefined;
  await Promise.race([saved, new Promise((_, no) => {
    limit = setTimeout(() => no(new ApiError(503, 'The automation ran, but how it ended is not saved yet: the CRM has no connection to the database. Check its execution history before you run it again.', 'database_unavailable')), ANSWER_WAIT_MS);
  })]).finally(() => clearTimeout(limit));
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

async function currentValues(db: Db, obj: ObjectDef, id: string, props: string[]): Promise<Record<string, unknown>> {
  if (!props.length) return {};
  const cols = props.filter((p) => obj.byName.has(p)).map(quoteIdent);
  if (!cols.length) return {};
  const { rows } = await db.query(`select ${cols.join(', ')} from crm.${quoteIdent(obj.object_type_id)} where ${quoteIdent(obj.id_column)} = $1`, [id]);
  return rows[0] ?? {};
}

// Whether a record that (now) meets a trigger enrolls, and if so its enrollment
// id. Without enrollment settings every event runs. Part of the caller's
// transaction, so an enrollment never stands without its run.
async function enroll(client: pg.PoolClient, a: LiveAutomation, obj: ObjectDef, recordId: string): Promise<{ ok: boolean; enrollmentId: string | null }> {
  const e = a.config.enrollment;
  if (!e) return { ok: true, enrollmentId: null };
  const watch = await currentValues(client, obj, recordId, e.reenroll_properties);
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
  return { ok, enrollmentId: id };
}

async function noLongerMatching(db: Db, a: LiveAutomation, obj: ObjectDef, ids: string[]) {
  if (!ids.length || !a.config.enrollment) return;
  const { rows } = await db.query(
    `update auth.automation_enrollments set matching = false where automation_id = $1 and object_type_id = $2 and record_id = any($3) and matching
     returning id::text as id, status`,
    [a.id, obj.object_type_id, ids]
  );
  if (a.config.enrollment.unenroll_when_not_matching) {
    const active = rows.filter((r) => r.status === 'active').map((r) => r.id);
    if (active.length) await cancelWaiting(db, active, 'stopped meeting the enrollment criteria');
  }
}

async function cancelWaiting(db: Db, enrollmentIds: string[], reason: string) {
  const { rows } = await db.query(
    `update auth.automation_runs set status = 'canceled', error = $2, state = '{}', finished_at = now()
     where enrollment_id = any($1::bigint[]) and status in ('waiting', 'queued') returning enrollment_id::text as e`,
    [enrollmentIds, reason]
  );
  if (rows.length) {
    await db.query(`update auth.automation_enrollments set status = 'unenrolled', left_at = now(), reason = $2 where id = any($1::bigint[])`, [rows.map((r) => r.e), reason]);
  }
}

// One record's changes in one transaction, as the triggers see them.
interface Change {
  obj: string;
  id: string;
  events: string[];
  changed: string[];
  by: string | null;
  byAutomation: string | null;
  byRun: string | null;
  depth: number;
}

type RecordTrigger = Extract<Trigger, { type: 'record' } | { type: 'criteria' }>;

function fires(t: RecordTrigger, x: Change): boolean {
  if (t.type === 'criteria') return true; // a change may make the record start (or stop) matching
  return t.events.some((ev) => {
    if (ev === 'property_changed') return x.changed.some((p) => t.properties?.includes(p));
    if (ev === 'updated') return x.events.includes('updated') && (!t.properties?.length || x.changed.some((p) => t.properties!.includes(p)));
    return x.events.includes(ev);
  });
}

// Makes one trigger's runs for the changes that fired it. Everything here,
// the enrollments too, goes through the caller's transaction and nothing
// through the pool: a transaction that waits for a second connection can wait
// for ever, and a run must stand or fall with the change it came from.
async function makeRuns(client: pg.PoolClient, a: LiveAutomation, index: number, t: RecordTrigger, obj: ObjectDef, hits: Change[], log: Log): Promise<void> {
  const ids = [...new Set(hits.map((x) => x.id))];
  const ok = await matches(obj, t.filter_groups, ids, client);
  await noLongerMatching(client, a, obj, ids.filter((id) => !ok.has(id)));
  let go = hits.filter((x) => ok.has(x.id));
  if (go.length && t.type === 'criteria' && !a.config.enrollment) {
    // without enrollment settings, a criteria trigger still runs only when
    // the record starts matching
    const { rows: started } = await client.query(
      `insert into auth.automation_enrollments (automation_id, object_type_id, record_id, status, matching)
       select $1, $2, x, 'finished', true from unnest($3::text[]) x
       on conflict (automation_id, object_type_id, record_id) do update set matching = true where not auth.automation_enrollments.matching
       returning record_id`,
      [a.id, obj.object_type_id, [...new Set(go.map((x) => x.id))]]
    );
    const fresh = new Set(started.map((r) => r.record_id as string));
    go = go.filter((x) => fresh.delete(x.id));
  }
  if (!go.length) return;
  const { rows: recent } = await client.query(
    `select record_id, count(*)::int as n from auth.automation_runs
     where automation_id = $1 and object_type_id = $2 and record_id = any($3) and created_at > now() - interval '1 minute' group by 1`,
    [a.id, obj.object_type_id, [...new Set(go.map((x) => x.id))]]
  );
  const lately = new Map(recent.map((r) => [r.record_id as string, r.n as number]));
  const add: { x: Change; enrollmentId: string | null }[] = [];
  for (const x of go) {
    const n = lately.get(x.id) ?? 0;
    if (n >= MAX_RUNS_PER_RECORD_MINUTE) {
      log.warn?.({ automation: a.key, record: x.id }, 'automation skipped: more than 10 runs for this record in a minute');
      continue;
    }
    const { ok: enrolled, enrollmentId } = await enroll(client, a, obj, x.id);
    if (!enrolled) continue;
    lately.set(x.id, n + 1);
    add.push({ x, enrollmentId });
  }
  if (!add.length) return;
  const { rows: version } = await client.query<{ id: string }>(
    `select id::text as id from ui.automation_versions where automation_id = $1 and kind = 'published' order by id desc limit 1`, [a.id]
  );
  if (!version[0]) throw badRequest('this automation has not been published yet');
  await client.query(
    `with r as (
       insert into auth.automation_runs (automation_id, version_id, trigger, trigger_detail, object_type_id, record_id, acts_as, run_at, parent_run_id, enrollment_id, child_history_scopes)
       select $1, $2, $3, x.detail, $4, x.id, 'automation', clock_timestamp(), x.parent, x.enrollment, '{}'
       from unnest($5::text[], $6::jsonb[], $7::bigint[], $8::bigint[]) with ordinality as x(id, detail, parent, enrollment, n) order by x.n
       returning id, enrollment_id)
     update auth.automation_enrollments e set run_id = r.id from r where e.id = r.enrollment_id`,
    [a.id, version[0].id, t.type, obj.object_type_id, add.map((r) => r.x.id),
      add.map(({ x }) => JSON.stringify({ trigger_index: index, events: x.events, changed: x.changed, changed_by: x.by, ...(x.byAutomation ? { from_automation: x.byAutomation } : {}) })),
      add.map((r) => r.x.byRun), add.map((r) => r.enrollmentId)]
  );
}

// ---- changes that could not be handled ---

// The chain limits (auth.admit_child_run, migration 0233): meant, not a fault.
const chainLimit = (err: unknown) => (err as { code?: string }).code === 'PCA01';
// Trouble with the database itself, not with the change: a lost connection, a
// deadlock, no memory or connections left, a restart.
const passing = (err: unknown): boolean => {
  const { code, message } = err as { code?: string; message?: string };
  if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code !== '57014' && /^(08|40|53|55|57)/.test(code);
  return !!code?.startsWith?.('E') || /connection terminated|timeout exceeded when trying to connect|not queryable|cannot use a pool/i.test(message ?? '');
};
const text = (err: unknown) => String((err as Error).message ?? err).replaceAll('\u0000', '').slice(0, 1000);

async function keepForLater(client: pg.PoolClient, a: LiveAutomation, index: number, t: RecordTrigger, list: Change[], err: unknown, log: Log): Promise<void> {
  // a filter on a property that is gone fails the same way every time
  const final = err instanceof ApiError && err.status < 500;
  await client.query(
    `insert into auth.automation_retries (automation_id, trigger_index, trigger, object_type_id, record_id, change, next_at, error, set_aside_at)
     select $1, $2, $3, c ->> 'obj', c ->> 'id', c, now() + make_interval(secs => $5), $6, case when $7 then now() end from unnest($4::jsonb[]) c`,
    [a.id, index, JSON.stringify(t), list.map((x) => JSON.stringify(x)), CHANGE_WAIT_SECONDS[0], text(err), final]
  );
  log.error({ err, automation: a.key, records: list.slice(0, 20).map((x) => x.id), changes: list.length },
    final ? `automation ${a.key}: ${list.length} changes were set aside, its trigger ${index} does not work: ${text(err)}`
      : `automation ${a.key}: could not handle a change, trying again later: ${text(err)}`);
}

// Runs fn so that a failure undoes only fn.
async function attempt(client: pg.PoolClient, fn: () => Promise<void>): Promise<{ err: unknown } | null> {
  await client.query('savepoint trigger_runs');
  try {
    await fn();
    await client.query('release savepoint trigger_runs');
    return null;
  } catch (err) {
    // the connection is gone: nothing of this transaction stays
    if (passing(err) && !/^(40|55)/.test((err as { code?: string }).code ?? '')) throw err;
    await client.query('rollback to savepoint trigger_runs');
    await client.query('release savepoint trigger_runs');
    return { err };
  }
}

// The changes kept for later whose time has come.
async function processRetries(client: pg.PoolClient, list: LiveAutomation[], reg: Awaited<ReturnType<typeof getRegistry>>, log: Log): Promise<number> {
  const { rows } = await client.query<{ id: string; automation_id: string; trigger: string; change: Change; attempts: number; exists: boolean }>(
    `select r.id::text as id, r.automation_id, r.trigger, r.change, r.attempts,
       exists (select 1 from crm.pc_0065 a where a.pc_0065_id = r.automation_id and a.record_status = 'active') as exists
     from auth.automation_retries r where r.set_aside_at is null and r.next_at <= now() order by r.id limit 100 for update of r`
  );
  for (const r of rows) {
    const a = list.find((x) => x.id === r.automation_id);
    const obj = reg.byKey.get(r.change.obj);
    if (!r.exists || !obj) {
      await client.query('delete from auth.automation_retries where id = $1', [r.id]);
      continue;
    }
    if (!a) {
      // off for now: like its waiting runs, this waits until it is on again
      await client.query(`update auth.automation_retries set next_at = now() + interval '1 minute' where id = $1`, [r.id]);
      continue;
    }
    const index = a.config.triggers.findIndex((t) => JSON.stringify(t) === r.trigger);
    const failed = await attempt(client, async () => {
      const { rowCount } = await client.query(`select 1 from crm.${quoteIdent(obj.object_type_id)} where ${quoteIdent(obj.id_column)} = $1`, [r.change.id]);
      if (index >= 0 && rowCount) await makeRuns(client, a, index, a.config.triggers[index] as RecordTrigger, obj, [r.change], log);
    });
    if (!failed || chainLimit(failed.err)) {
      if (index < 0) log.warn?.({ automation: a.key, record: r.change.id }, 'a change kept for later was dropped: the automation no longer has that trigger');
      await client.query('delete from auth.automation_retries where id = $1', [r.id]);
      continue;
    }
    const attempts = r.attempts + 1;
    const aside = attempts >= CHANGE_TRIES;
    await client.query(
      `update auth.automation_retries set attempts = $2, error = $3, next_at = now() + make_interval(secs => $4), set_aside_at = case when $5 then now() end where id = $1`,
      [r.id, attempts, text(failed.err), CHANGE_WAIT_SECONDS[Math.min(attempts, CHANGE_WAIT_SECONDS.length) - 1], aside]
    );
    if (aside) log.error({ err: failed.err, automation: a.key, record: r.change.id, retry: r.id }, `automation ${a.key}: a change to ${obj.api_name} ${r.change.id} was set aside after ${attempts} tries, so its run was not made: ${text(failed.err)}`);
  }
  return rows.length;
}

// ---- the outbox ---

// Smaller after a batch failed, so that one change that cannot be handled ends
// up alone.
let batchRows = OUTBOX_ROWS;
let aloneFailures = 0;

// The oldest history rows, with the rest of their record's rows from the same
// transaction (they make one event together), taken out of the outbox.
async function takeChanges(client: pg.PoolClient, limit: number): Promise<OutboxRow[]> {
  const { rows } = await client.query<OutboxRow & { id: string }>(
    `with g as (select distinct txid, object_type_id, record_id from (select txid, object_type_id, record_id from meta.automation_outbox order by id limit $1) x)
     delete from meta.automation_outbox o using g where o.txid = g.txid and o.object_type_id = g.object_type_id and o.record_id = g.record_id
     returning o.id::text as id, o.txid::text, o.object_type_id, o.record_id, o.property, o.old_value, o.new_value, o.changed_at, o.changed_by, o.automation_id, o.automation_run_id::text`,
    [limit]
  );
  return rows.sort((a, b) => Number(BigInt(a.id) - BigInt(b.id)));
}

// One worker at a time, over every API process: two would wait on each
// other's rows, and the limit per record and minute could not be kept.
const outboxLock = async (client: pg.PoolClient) => (await client.query("select pg_try_advisory_xact_lock(hashtext('automation-outbox')) as got")).rows[0].got as boolean;

// Turns waiting record changes into runs. The changes leave the outbox in the
// same transaction their runs are made in, so a stop at any moment leaves
// either the changes or their runs, never neither and never both.
export async function processOutbox(log: Log): Promise<number> {
  const { rows: waiting } = await pool.query(
    `select exists (select 1 from meta.automation_outbox) as changes,
            exists (select 1 from auth.automation_retries where set_aside_at is null and next_at <= now()) as retries`
  );
  if (!waiting[0]?.changes && !waiting[0]?.retries) return 0;
  // asked before the transaction: they use the pool
  const list = await liveAutomations();
  const reg = await getRegistry();
  const limit = batchRows;
  try {
    const n = await withTx(SYSTEM, async (client) => {
      if (!(await outboxLock(client))) return 0;
      const { enabled, max_chain_depth } = await settings(client);
      const rows = await takeChanges(client, limit);
      if (!enabled) return rows.length;
      await handleChanges(client, rows, list, reg, max_chain_depth, log);
      return rows.length + (await processRetries(client, list, reg, log));
    });
    aloneFailures = 0;
    batchRows = Math.min(OUTBOX_ROWS, batchRows * 4);
    return n;
  } catch (err) {
    if (passing(err)) throw err;
    if (limit > 1) {
      batchRows = Math.max(1, Math.floor(limit / 8));
      throw err;
    }
    if (++aloneFailures < CHANGE_TRIES) throw err;
    await setAsideFirst(err, log);
    aloneFailures = 0;
    return 1;
  }
}

async function handleChanges(client: pg.PoolClient, rows: OutboxRow[], list: LiveAutomation[], reg: Awaited<ReturnType<typeof getRegistry>>, maxDepth: number, log: Log): Promise<void> {
  const groups = new Map<string, OutboxRow[]>();
  for (const r of rows) {
    const k = `${r.txid}:${r.object_type_id}:${r.record_id}`;
    const g = groups.get(k);
    if (g) g.push(r);
    else groups.set(k, [r]);
  }
  const changes: Change[] = [...groups.values()].map((g) => {
    const { events, changed } = eventsOf(g);
    return {
      obj: g[0].object_type_id, id: g[0].record_id, events: [...events], changed, by: g[0].changed_by,
      byAutomation: g.find((r) => r.automation_id)?.automation_id ?? null, byRun: g.find((r) => r.automation_run_id)?.automation_run_id ?? null, depth: 0
    };
  });
  const parents = [...new Set(changes.map((x) => x.byRun).filter((v) => v !== null))];
  if (parents.length) {
    const { rows: found } = await client.query('select id::text as id, chain_depth from auth.automation_runs where id = any($1::bigint[])', [parents]);
    const depths = new Map(found.map((r) => [r.id as string, r.chain_depth as number]));
    for (const x of changes) if (x.byRun) x.depth = (depths.get(x.byRun) ?? 0) + 1;
  }
  for (const a of list) {
    for (const [index, t] of a.config.triggers.entries()) {
      if (t.type !== 'record' && t.type !== 'criteria') continue;
      const obj = reg.byKey.get(t.object);
      if (!obj) continue;
      const hits = changes.filter((x) => {
        if (x.obj !== obj.object_type_id || (x.byAutomation === a.id && !(t.type === 'record' && t.include_own_changes))) return false;
        if (x.depth > maxDepth) {
          log.warn?.({ automation: a.key, record: x.id }, `automation chain stopped at depth ${maxDepth}`);
          return false;
        }
        return fires(t, x);
      });
      if (!hits.length) continue;
      const failed = await attempt(client, () => makeRuns(client, a, index, t, obj, hits, log));
      if (!failed) continue;
      if (failed.err instanceof ApiError && failed.err.status < 500) {
        await keepForLater(client, a, index, t, hits, failed.err, log);
        continue;
      }
      // one of them is the trouble: each by itself, so the others get their runs
      for (const x of hits) {
        const alone = hits.length > 1 ? await attempt(client, () => makeRuns(client, a, index, t, obj, [x], log)) : failed;
        if (!alone) continue;
        if (chainLimit(alone.err)) log.warn?.({ automation: a.key, record: x.id }, text(alone.err));
        else await keepForLater(client, a, index, t, [x], alone.err, log);
      }
    }
  }
}

// A change that failed by itself again and again, outside any one automation.
async function setAsideFirst(why: unknown, log: Log): Promise<void> {
  await withTx(SYSTEM, async (client) => {
    if (!(await outboxLock(client))) return;
    const rows = await takeChanges(client, 1);
    if (!rows.length) return;
    const { rows: kept } = await client.query(
      `insert into auth.automation_retries (object_type_id, record_id, change, attempts, error, set_aside_at) values ($1, $2, $3, $4, $5, now()) returning id::text as id`,
      [rows[0].object_type_id, rows[0].record_id, JSON.stringify({ changed: rows.map((r) => r.property), by: rows[0].changed_by }), CHANGE_TRIES, text(why)]
    );
    log.error({ err: why, object: rows[0].object_type_id, record: rows[0].record_id, retry: kept[0].id },
      `a change to ${rows[0].object_type_id} ${rows[0].record_id} was set aside after ${CHANGE_TRIES} tries: no automation ran for it: ${text(why)}`);
  });
}

// ---- schedules and criteria -----------------------------------------------------------

export async function processTimers(log: Log): Promise<void> {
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
    const move = (db: Db, at: Date | null) => db.query(
      'update auth.automation_timers set next_at = $3 where automation_id = $1 and trigger_index = $2 and next_at <= now()', [a.id, d.trigger_index, at]);
    if (t.type === 'schedule') {
      try {
        const versionId = await currentVersionId(await loadAutomation(a.id), false);
        // the run and the next time together: a stop in between loses neither
        await withTx(SYSTEM, async (client) => {
          if (!(await move(client, next)).rowCount) return;
          const { rows: running } = await client.query(
            `select 1 from auth.automation_runs where automation_id = $1 and trigger = 'schedule' and status in ('queued', 'running') limit 1`, [a.id]
          );
          // a slow schedule never piles up runs
          if (!running.length) await enqueueRun({ automationId: a.id, versionId, trigger: 'schedule', actsAs: 'automation', triggerDetail: { trigger_index: d.trigger_index }, db: client });
        });
      } catch (err) {
        log.error(err, `automation ${a.key}: trigger ${d.trigger_index} failed`);
        await move(pool, passing(err) ? new Date(Date.now() + 60_000) : next).catch(() => undefined);
      }
      continue;
    }
    if (!(await move(pool, next)).rowCount) continue;
    try {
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
        if (a.config.enrollment) await noLongerMatching(pool, a, obj, gone.map((g) => g.record_id));
        else await pool.query('update auth.automation_enrollments set matching = false where automation_id = $1 and object_type_id = $2 and record_id = any($3)', [a.id, obj.object_type_id, gone.map((g) => g.record_id)]);
      }
      const { rows: known } = await pool.query(
        'select record_id from auth.automation_enrollments where automation_id = $1 and object_type_id = $2 and matching and record_id = any($3)',
        [a.id, obj.object_type_id, ids]
      );
      const already = new Set(known.map((k) => k.record_id));
      if (ids.every((id) => already.has(id))) continue;
      const versionId = await currentVersionId(await loadAutomation(a.id), false);
      for (const id of ids) {
        if (already.has(id)) continue;
        // a record counts as matching only together with its run
        await withTx(SYSTEM, async (client) => {
          let enrollment: string | null = null;
          if (a.config.enrollment) {
            const { ok, enrollmentId } = await enroll(client, a, obj, id);
            if (!ok) return;
            enrollment = enrollmentId;
          } else {
            const { rowCount } = await client.query(
              `insert into auth.automation_enrollments (automation_id, object_type_id, record_id, status, matching) values ($1, $2, $3, 'finished', true)
               on conflict (automation_id, object_type_id, record_id) do update set matching = true where not auth.automation_enrollments.matching`,
              [a.id, obj.object_type_id, id]
            );
            if (!rowCount) return; // a change just started it
          }
          const runId = await enqueueRun({
            automationId: a.id, versionId, trigger: 'criteria', actsAs: 'automation', objectTypeId: obj.object_type_id, recordId: id,
            triggerDetail: { trigger_index: d.trigger_index }, enrollmentId: enrollment, db: client
          });
          if (enrollment) await client.query('update auth.automation_enrollments set run_id = $2 where id = $1', [enrollment, runId]);
        });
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

// How many runs of each automation may run at once (its published settings).
let limits: { ids: string[]; most: number[] } = { ids: [], most: [] };
let limitsAt = 0;
async function concurrencyLimits() {
  if (Date.now() - limitsAt < 10_000) return limits;
  const { rows } = await pool.query<{ id: string; config: string | null }>("select pc_0065_id as id, config from crm.pc_0065 where record_status = 'active' and config is not null");
  const most = rows.map((r) => {
    try {
      return storedConfig(JSON.parse(r.config!)).concurrency;
    } catch {
      return DEFAULT_CONFIG.concurrency;
    }
  });
  limits = { ids: rows.map((r) => r.id), most };
  limitsAt = Date.now();
  return limits;
}

// The next runs, at most n: each automation's oldest due run first, then each
// one's second, so a long queue of one automation does not hold up the
// others. An automation at its limit is left out, and its runs stay queued.
// Its lease is chosen first: when the connection is lost before the answer is
// in, the runs may have been taken all the same, and the lease finds them again.
const unsureLeases = new Set<string>();
export async function claim(n: number): Promise<RunRow[]> {
  for (const lease of unsureLeases) {
    await pool.query(`update auth.automation_runs set status = case when state = '{}'::jsonb then 'queued' else 'waiting' end, locked_until = null where status = 'running' and locked_until = $1::timestamptz`, [lease]);
    unsureLeases.delete(lease);
  }
  if (n <= 0) return [];
  const { rows: due } = await pool.query("select exists (select 1 from auth.automation_runs where status in ('queued', 'waiting') and run_at <= now()) as due, now() as now");
  if (!due[0]?.due) return [];
  // to the microsecond, so no two are the same
  const lease = new Date((due[0].now as Date).getTime() + LEASE_MINUTES * 60_000).toISOString().replace('Z', `${String(Math.floor(Math.random() * 1000)).padStart(3, '0')}Z`);
  try {
    return await claimUntil(lease, n);
  } catch (err) {
    unsureLeases.add(lease);
    throw err;
  }
}

async function claimUntil(lease: string, n: number): Promise<RunRow[]> {
  const { ids, most } = await concurrencyLimits();
  const claimed = await withTx(SYSTEM, async (client) => {
    // one at a time over every API process, or two could pass a limit together
    await client.query("select pg_advisory_xact_lock(hashtext('automation-claim'))");
    const { enabled } = await settings(client);
    const { rows } = await client.query<{ id: string }>(
      `with a as (
         select a.pc_0065_id as id, a.state @> '{on}' as is_on,
                coalesce(l.most, $6) - (select count(*)::int from auth.automation_runs x where x.automation_id = a.pc_0065_id and x.status = 'running') as room
         from crm.pc_0065 a left join unnest($4::text[], $5::int[]) as l(id, most) on l.id = a.pc_0065_id
         where a.record_status = 'active'
           and exists (select 1 from auth.automation_runs w where w.automation_id = a.pc_0065_id and w.status in ('queued', 'waiting') and w.run_at <= now())),
       q as (
         select d.id, d.run_at, row_number() over (partition by a.id order by d.run_at, d.id) as turn
         from a cross join lateral (
           select r.id, r.run_at from auth.automation_runs r
           where r.automation_id = a.id and r.status in ('queued', 'waiting') and r.run_at <= now()
             and ($2 or r.trigger = any($3))
             and (r.draft or r.trigger = any($3) or a.is_on)
           order by r.run_at, r.id limit least(greatest(a.room, 0), $1)) d),
       c as (
         select r.id from auth.automation_runs r
         where r.id in (select id from q order by turn, run_at limit $1) and r.status in ('queued', 'waiting') for update skip locked)
       update auth.automation_runs r set status = 'running', started_at = coalesce(r.started_at, now()), locked_until = $7::timestamptz
       from c where r.id = c.id returning r.id::text as id`,
      [n, enabled, [...ON_REQUEST], ids, most, DEFAULT_CONFIG.concurrency, lease]
    );
    return rows;
  });
  const runs: RunRow[] = [];
  for (const r of claimed.sort((x, y) => Number(BigInt(x.id) - BigInt(y.id)))) runs.push(await loadRun(r.id));
  return runs;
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
  await pool.query('delete from auth.automation_retries where created_at < now() - make_interval(days => $1)', [SET_ASIDE_DAYS]);
}

// The runs an API process left "running" when it stopped (an update, a crash)
// count towards their automation's limit, so without this they would hold up
// all its other runs until their lease ends. Every API process keeps a shared
// lock on its listening connection; one that gets the lock for itself alone is
// the only one there is, so runs taken before it started belong to nobody.
// False: another process is there, so only the lease can tell.
const ALIVE = "hashtext('automation-api')";
export async function takeOver(client: Pick<pg.Client, 'query'>, startedSecondsAgo = process.uptime()): Promise<boolean> {
  const alone = (await client.query(`select pg_try_advisory_lock(${ALIVE}) as got`)).rows[0].got as boolean;
  try {
    if (alone) {
      await pool.query(
        `update auth.automation_runs set locked_until = now()
         where status = 'running' and locked_until > now() and locked_until < now() + make_interval(mins => $1, secs => -$2::float8)`,
        [LEASE_MINUTES, startedSecondsAgo]
      );
    }
  } finally {
    if (alone) await client.query(`select pg_advisory_unlock(${ALIVE})`);
  }
  if (alone) await recover();
  return alone;
}

// The automation's first_run_at and last_run_at (migration 0179) and
// run_count (0187), from the run's start. Real runs only (not tests or dry
// runs), and without record history, so runs do not fill the automation's
// Changes tab. The run's counted flag counts it once, though a waiting,
// retried or recovered run comes through here again.
// Written together every few seconds: one update per automation instead of
// two per run, which made runs of one automation wait for each other.
const noted = new Set<string>();
function noteRun(run: RunRow): void {
  if (!run.draft && !run.dry_run && run.trigger !== 'test') noted.add(run.id);
}

export async function countRuns(): Promise<void> {
  if (!noted.size) return;
  const ids = [...noted];
  noted.clear();
  await withTx(SYSTEM, async (c) => {
    await c.query("select set_config('crm.skip_history', 'on', true)");
    await c.query(
      `with r as (update auth.automation_runs set counted = true where id = any($1::bigint[]) and not counted returning automation_id),
            t as (select automation_id, min(created_at) as first, max(created_at) as last from auth.automation_runs where id = any($1::bigint[]) group by 1),
            n as (select automation_id, count(*)::int as n from r group by 1)
       update crm.pc_0065 a set run_count = coalesce(a.run_count, 0) + coalesce(n.n, 0), first_run_at = coalesce(a.first_run_at, t.first), last_run_at = greatest(a.last_run_at, t.last)
       from t left join n using (automation_id)
       where a.pc_0065_id = t.automation_id and (n.n > 0 or a.first_run_at is null or a.last_run_at is null or a.last_run_at < t.last)`,
      [ids]
    );
  }).catch(() => {
    for (const id of ids) noted.add(id);
  });
}

// Runs a process that stopped at once had started but not counted yet.
async function countMissed(): Promise<void> {
  const { rows } = await pool.query<{ id: string }>(
    `select id::text as id from auth.automation_runs
     where created_at > now() - interval '1 day' and started_at is not null and not counted and not draft and not dry_run and trigger <> 'test'`
  );
  for (const r of rows) noted.add(r.id);
  await countRuns();
}

async function runOne(run: RunRow, log: Log): Promise<void> {
  noteRun(run);
  let ended = false;
  try {
    const reason = await unenrollReason(run);
    if (reason) {
      await finish(run, { status: 'canceled', reason }, null, log);
      return;
    }
    const { outcome, exec } = await executeRun(run);
    ended = true;
    await finish(run, outcome, exec, log);
  } catch (err) {
    log.error(err, `automation run ${run.id} failed in the engine`);
    const lost = databaseLost(err);
    // its outcome could not be saved in all that time: taken up when its lease ends (recover)
    if (ended && lost) return;
    // lost before the code started: nothing was done yet. After it ended, only
    // a run whose outcome is not written yet is marked
    const failed: RunOutcome = { status: 'failed', error: (err as Error).message, retryable: !ended, lost };
    await whenDatabaseIsBack((again) => writeOutcome(run, failed, null, ended || again, log), OUTCOME_WAIT_MS).catch(() => undefined);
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
        // one batch at a time: runs start while a large change is still being
        // worked through. A batch that fails is tried again on the next tick
        // and does not keep the runs already made waiting
        const handled = await processOutbox(log).catch((err) => {
          log.error(err, 'automation worker could not handle the waiting changes');
          return 0;
        });
        if (handled > 0) again = true;
        if (stopped) break;
        await processTimers(log);
        if (stopped) break;
        const free = sandboxCapacity() - inFlight.size - asked;
        const next = await claim(free);
        if (stopped) {
          // not started: the next process takes them at once
          await pool.query(`update auth.automation_runs set status = case when state = '{}'::jsonb then 'queued' else 'waiting' end, locked_until = null where id = any($1::bigint[])`, [next.map((r) => r.id)]);
          break;
        }
        for (const r of next) {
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
  let current: Promise<void> = Promise.resolve();
  wakeWorker = () => {
    if (stopped) return;
    if (running) again = true;
    else current = run();
  };
  const tick = setInterval(() => {
    ticks++;
    if (ticks % 30 === 0) {
      if (!tookOver && listener) void checkLeft(listener);
      void recover().catch((err) => log.error(err, 'automation recovery failed'));
      void syncTriggers().catch((err) => log.error(err, 'automation trigger sync failed'));
    }
    if (ticks % COUNT_EVERY_TICKS === 0) void countRuns();
    wakeWorker();
  }, POLL_MS);

  let tookOver = false;
  const checkLeft = async (client: ReturnType<typeof newClient>) => {
    try {
      tookOver = await takeOver(client);
      if (tookOver) wakeWorker();
    } catch (err) {
      log.error(err, 'could not take over the automation runs left by the last start');
    }
  };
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
      await client.query(`select pg_advisory_lock_shared(${ALIVE})`);
      if (!tookOver) await checkLeft(client);
      wakeWorker();
    } catch (err) {
      fail(err);
    }
  };
  void listen();
  void syncTriggers().catch((err) => log.error(err, 'automation trigger sync failed'));
  void countMissed().catch((err) => log.error(err, 'automation run counts could not be brought up to date'));

  // resolves once the batch in progress and the run counts are saved
  return async () => {
    stopped = true;
    clearInterval(tick);
    if (reconnect) clearTimeout(reconnect);
    listener?.end().catch(() => undefined);
    let limit: NodeJS.Timeout | undefined;
    await Promise.race([current.then(countRuns), new Promise((done) => (limit = setTimeout(done, STOP_WAIT_MS)))]);
    clearTimeout(limit);
  };
}
