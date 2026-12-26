import { createHash, createHmac } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { request as httpsRequest } from 'node:https';
import { pool } from '../db.js';
import { badRequest, forbidden, notFound } from '../errors.js';
import { isSuperAdmin, type Principal } from '../auth.js';
import { getRegistry } from '../registry.js';
import { assertAssociationTargetReadable } from '../records.js';
import { accessibleAutomations, automationRecordFilter, canViewAutomations, coversHistoricalScopes, requireEditAutomations, requireViewAutomations } from './access.js';
import { parseScope, storedConfig, type Scope } from './model.js';
import { loadAccessibleAutomation } from './store.js';
import { useExportConnection } from './connections.js';
import { auditEvent } from './audit.js';

// Execution history (docs/automations.md): every run and step. Three tiers,
// lengths in Settings > Automations (an automation may only shorten them):
// full (bodies, rows, prompts: steps.detail, runs.input/output/state), partial
// (what keep() returned: steps.kept) and the summary (everything else). Who
// sees the detail: canReadRunDetails.

const RUN_COLUMNS = `r.id::text as id, r.automation_id, a.key as automation_key, a.name as automation_name, r.version_id::text as version_id, r.draft, r.dry_run,
  r.trigger, r.trigger_detail, r.object_type_id, r.record_id, r.acts_as, r.started_by, r.status, r.attempt, r.chain_depth, r.parent_run_id::text as parent_run_id,
  r.error, r.scopes_used, r.records_touched, r.ai_tokens, r.ai_cost_usd::float as ai_cost_usd, r.full_purged, r.run_at, r.created_at, r.started_at, r.finished_at,
  round(extract(epoch from (r.finished_at - r.started_at)) * 1000)::int as ms`;

interface HistoryRun {
  acts_as: string | null;
  version_id: string | null;
  trigger: string;
  object_type_id: string | null;
  child_history_scopes: string[] | null;
}

type VersionCoverage = { covered: boolean; callsChildren: boolean };

// Whether p may see a run's details (and replay it). A run as a person: that
// person and Super Admins only, since its input can hold data outside the
// scopes. A run as the automation user: access covering the scopes of the
// version that ran, the trigger's object (a run started by a record says the
// record met the filters), and the child versions that gave it data. The cache
// is per version and object: the children differ from run to run.
export async function canReadRunDetails(p: Principal, run: HistoryRun, cache = new Map<string, VersionCoverage>()): Promise<boolean> {
  if (isSuperAdmin(p)) return true;
  if (run.acts_as !== 'automation') return run.acts_as !== null && run.acts_as === p.userId;
  if (!run.version_id) return false;
  const object = FROM_RECORD.has(run.trigger) ? run.object_type_id : null;
  const key = `${run.version_id}:${object ?? ''}`;
  let entry = cache.get(key);
  if (!entry) {
    const { rows } = await pool.query('select config from ui.automation_versions where id = $1', [run.version_id]);
    // Completed runs can outlive their versions. Missing scopes cannot prove coverage.
    const scopes = rows[0] ? storedConfig(rows[0].config).scopes.map(parseScope) : [];
    const needed: Scope[] = scopes.filter((s) => s.kind !== 'automation');
    if (object) needed.push({ kind: 'object', object, action: 'read' });
    entry = { covered: !!rows[0] && await coversHistoricalScopes(p, needed), callsChildren: scopes.some((s) => s.kind === 'automation') };
    cache.set(key, entry);
  }
  if (!entry.covered || (entry.callsChildren && run.child_history_scopes === null)) return false;
  const childScopes = run.child_history_scopes ?? [];
  return !childScopes.length || await coversHistoricalScopes(p, childScopes.map(parseScope));
}

const FROM_RECORD = new Set(['record', 'criteria', 'enroll']);

// What a run shows without its details, in lists and on its own.
const HIDDEN = { object_type_id: null, record_id: null, records_touched: null, trigger_detail: {} };

function hiddenReason(actsAs: string): string {
  return actsAs === 'automation'
    ? "Your access does not cover this automation's scopes"
    : 'Only the person this run acted as and Super Admins can view its details';
}

export interface RunQuery {
  automation?: string;
  status?: string;
  object?: string;
  record_id?: string;
  limit?: number;
  before?: string;
}

export async function listRuns(p: Principal, q: RunQuery) {
  await requireViewAutomations(p);
  const where: string[] = [];
  const params: unknown[] = [];
  if (q.automation) {
    const a = await loadAccessibleAutomation(p, q.automation);
    params.push(a.id);
    where.push(`r.automation_id = $${params.length}`);
  }
  if (q.status) {
    if (!['queued', 'running', 'waiting', 'succeeded', 'failed', 'canceled'].includes(q.status)) throw badRequest('status is queued, running, waiting, succeeded, failed or canceled');
    params.push(q.status);
    where.push(`r.status = $${params.length}`);
  }
  if (q.object && q.record_id) {
    const obj = (await getRegistry()).byKey.get(q.object);
    if (!obj) throw badRequest(`no object "${q.object}"`);
    await assertAssociationTargetReadable(pool, obj, p, [q.record_id]);
    params.push(obj.object_type_id, q.record_id);
    where.push(`r.object_type_id = $${params.length - 1} and r.record_id = $${params.length}`);
  }
  if (q.before) {
    if (!/^\d{1,18}$/.test(q.before)) throw badRequest('before is a run id');
    params.push(q.before);
    where.push(`r.id < $${params.length}`);
  }
  where.push(await automationRecordFilter(p, params, 'a'));
  const limit = Math.min(Math.max(Number(q.limit ?? 50) || 50, 1), 200);
  const { rows } = await pool.query(
    `select ${RUN_COLUMNS}, r.child_history_scopes, (select count(*)::int from auth.automation_steps s where s.run_id = r.id) as steps
     from auth.automation_runs r join crm.pc_0065 a on a.pc_0065_id = r.automation_id
     where ${where.join(' and ')} order by r.id desc limit ${limit}`,
    params
  );
  const cache = new Map<string, VersionCoverage>();
  const out = [];
  for (const { child_history_scopes, ...r } of rows) {
    const detail = await canReadRunDetails(p, { ...r, child_history_scopes }, cache);
    out.push(detail ? r : { ...r, ...HIDDEN, error: r.error ? `details hidden: ${hiddenReason(r.acts_as)}` : null });
  }
  return { results: out, next_before: rows.length === limit ? rows[rows.length - 1].id : null };
}

export async function getRun(p: Principal, runId: string) {
  await requireViewAutomations(p);
  if (!/^\d{1,18}$/.test(runId)) throw badRequest('run is a run id');
  const params: unknown[] = [runId];
  const access = await automationRecordFilter(p, params, 'a');
  const { rows } = await pool.query(`select ${RUN_COLUMNS}, r.input, r.output, r.child_history_scopes from auth.automation_runs r
    join crm.pc_0065 a on a.pc_0065_id = r.automation_id where r.id = $1 and ${access}`, params);
  if (!rows[0]) throw notFound(`no run ${runId}`);
  const { child_history_scopes, ...r } = rows[0];
  const detail = await canReadRunDetails(p, { ...r, child_history_scopes });
  // a child can add scopes while this reads: the steps show only while the
  // scopes are the ones just checked
  const { rows: steps } = await pool.query(
    `select seq, name, kind, status, started_at, ms, summary, ${detail ? 'detail, kept,' : ''} error
     from auth.automation_steps where run_id = $1
     ${detail ? 'and exists (select 1 from auth.automation_runs where id = $1 and child_history_scopes is not distinct from $2::text[])' : ''}
     order by seq`,
    detail ? [runId, child_history_scopes] : [runId]
  );
  if (!detail) {
    return {
      ...r, ...HIDDEN, input: null, output: null,
      error: r.error ? 'failed (details hidden)' : null,
      // names and summaries can hold data (recipients, API paths); summary.step
      // only says which step a call belongs to
      steps: steps.map((s) => ({ ...s, name: s.kind, summary: s.summary?.step ? { step: s.summary.step } : {}, error: s.error ? 'failed' : null })),
      details_hidden: `${hiddenReason(r.acts_as)}, so only the summary shows.`
    };
  }
  return { ...r, steps };
}

// ---- the record page's Automations tab ---------------------------------------------------

export async function recordAutomations(p: Principal, object: string, recordId: string) {
  const obj = (await getRegistry()).byKey.get(object);
  if (!obj) throw badRequest(`no object "${object}"`);
  await assertAssociationTargetReadable(pool, obj, p, [recordId]);
  const { rows: changed } = await pool.query(
    `select h.automation_id, a.name, a.key, count(distinct h.automation_run_id)::int as runs, max(h.changed_at) as last_change,
       (select r.id::text from auth.automation_runs r where r.id = max(h.automation_run_id)) as last_run_id,
       (select r.status from auth.automation_runs r where r.id = max(h.automation_run_id)) as last_run_status
     from meta.record_history h left join crm.pc_0065 a on a.pc_0065_id = h.automation_id
     where h.object_type_id = $1 and h.record_id = $2 and h.automation_id is not null
     group by h.automation_id, a.name, a.key order by max(h.changed_at) desc`,
    [obj.object_type_id, recordId]
  );
  const { rows: enrolled } = await pool.query(
    `select e.id::text as id, e.automation_id, a.name, a.key, e.status, e.times, e.enrolled_at, e.left_at, e.reason, e.run_id::text as run_id,
       r.status as run_status, r.run_at as next_wake, r.acts_as, r.version_id::text as version_id, r.trigger, e.object_type_id, r.child_history_scopes,
       (select s.name from auth.automation_steps s where s.run_id = e.run_id order by s.seq desc limit 1) as current_step
     from auth.automation_enrollments e join crm.pc_0065 a on a.pc_0065_id = e.automation_id
     left join auth.automation_runs r on r.id = e.run_id
     where e.object_type_id = $1 and e.record_id = $2 and (e.status = 'active' or e.run_id is not null)
     order by e.enrolled_at desc`,
    [obj.object_type_id, recordId]
  );
  const canView = await canViewAutomations(p);
  const canEdit = await requireEditAutomations(p).then(() => true, () => false);
  // the automations among these the caller may open, and change (Unenroll)
  const ids = [...new Set([...changed, ...enrolled].map((r) => r.automation_id as string))];
  const open = canView ? await accessibleAutomations(p, ids) : new Set<string>();
  const editable = canEdit ? await accessibleAutomations(p, ids, 'edit') : new Set<string>();
  const cache = new Map<string, VersionCoverage>();
  const enrollments = [];
  for (const { acts_as, version_id, trigger, object_type_id, child_history_scopes, ...e } of enrolled) {
    // that a record is enrolled shows to everyone who can read it; the step's
    // name and why it left (an error, say) are run details
    const detail = await canReadRunDetails(p, { acts_as, version_id, trigger, object_type_id, child_history_scopes }, cache);
    enrollments.push({
      ...e, ...(detail ? {} : { current_step: null, reason: null }),
      linked: open.has(e.automation_id), can_edit: editable.has(e.automation_id)
    });
  }
  return { changed_by: changed.map((c) => ({ ...c, linked: open.has(c.automation_id) })), enrollments, can_view_automations: canView, can_edit_automations: canEdit };
}

// ---- retention -------------------------------------------------------------------------

export async function retentionSweep(): Promise<void> {
  const { rows: s } = await pool.query('select full_days, partial_days, summary_days, export_enabled from auth.automation_settings');
  // counters of chains whose runs are all gone (migration 0233)
  await pool.query(
    `delete from auth.automation_chains c
     where not exists (select 1 from auth.automation_runs r where r.id = c.root_run_id)
       and not exists (select 1 from auth.automation_runs r where r.chain_root_id = c.root_run_id)`
  );
  // the monthly AI cap looks at this month only (ai.ts)
  await pool.query("delete from auth.ai_spending where created_at < date_trunc('month', now()) - interval '1 month'");
  const g = s[0];
  if (!g) return;
  // with export on, nothing leaves a tier before the finished run was exported
  const guard = g.export_enabled ? 'and r.exported_at >= r.finished_at' : '';
  // per automation: shorter tiers from its published settings
  const { rows: autos } = await pool.query(`select pc_0065_id as id, config from crm.pc_0065 where config is not null`);
  const overrides = autos.map((a) => ({ id: a.id, h: storedConfig(JSON.parse(a.config)).history })).filter((a) => Object.keys(a.h).length);
  const tiers = [{ id: null as string | null, full: g.full_days, partial: g.partial_days, summary: g.summary_days }];
  for (const o of overrides) {
    tiers.push({
      id: o.id,
      full: Math.min(g.full_days, o.h.full_days ?? Infinity),
      partial: Math.min(g.partial_days, o.h.partial_days ?? Infinity),
      summary: g.summary_days === null ? o.h.summary_days ?? null : Math.min(g.summary_days, o.h.summary_days ?? Infinity)
    });
  }
  for (const t of tiers) {
    const scope = t.id ? 'r.automation_id = $1' : `r.automation_id <> all($1::text[])`;
    const first = t.id ?? overrides.map((o) => o.id);
    await pool.query(
      `update auth.automation_steps s set detail = null from auth.automation_runs r
       where s.run_id = r.id and s.detail is not null and ${scope} and r.status in ('succeeded', 'failed', 'canceled')
         and r.created_at < now() - make_interval(days => $2) ${guard}`,
      [first, t.full]
    );
    await pool.query(
      `update auth.automation_runs r set input = null, output = null, full_purged = true
       where not r.full_purged and ${scope} and r.status in ('succeeded', 'failed', 'canceled')
         and r.created_at < now() - make_interval(days => $2) ${guard}`,
      [first, t.full]
    );
    await pool.query(
      `update auth.automation_steps s set kept = null from auth.automation_runs r
       where s.run_id = r.id and s.kept is not null and ${scope} and r.created_at < now() - make_interval(days => $2) ${guard}`,
      [first, t.partial]
    );
    if (t.summary !== null && t.summary !== undefined) {
      await pool.query(
        `delete from auth.automation_runs r where ${scope} and r.status in ('succeeded', 'failed', 'canceled')
           and r.created_at < now() - make_interval(days => $2) ${guard}`,
        [first, t.summary]
      );
    }
  }
}

// ---- export ------------------------------------------------------------------------------

// Runs with their steps, as JSON lines (where: on r, with $1), and the ids of
// those that had finished.
async function runLines(where: string, param: unknown): Promise<{ lines: string; finished: string[] }> {
  const { rows } = await pool.query(
    `select ${RUN_COLUMNS}, r.input, r.output,
       coalesce((select jsonb_agg(jsonb_build_object('seq', s.seq, 'name', s.name, 'kind', s.kind, 'status', s.status, 'started_at', s.started_at, 'ms', s.ms,
         'summary', s.summary, 'detail', s.detail, 'kept', s.kept, 'error', s.error) order by s.seq) from auth.automation_steps s where s.run_id = r.id), '[]') as steps
     from auth.automation_runs r join crm.pc_0065 a on a.pc_0065_id = r.automation_id
     where ${where}
     order by r.id`,
    [param]
  );
  return {
    lines: rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''),
    finished: rows.filter((r) => ['succeeded', 'failed', 'canceled'].includes(r.status)).map((r) => r.id)
  };
}
const ON_DAY = 'r.created_at >= $1::date and r.created_at < $1::date + 1';

// Super Admins: a date range as gzipped JSON lines (one run per line).
export async function exportRange(p: Principal, from: string, to: string): Promise<Buffer> {
  if (!isSuperAdmin(p)) throw forbidden('only a Super Admin can download execution history');
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(from) || !re.test(to) || from > to) throw badRequest('from and to are dates (YYYY-MM-DD), from not after to');
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
  if (days > 92) throw badRequest('at most 92 days at a time');
  let out = '';
  for (let i = 0; i < days; i++) out += (await runLines(ON_DAY, new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0, 10))).lines;
  await auditEvent(p, 'automation.history_exported', { type: 'automation_history', id: `${from}..${to}` }, { from, to });
  return gzipSync(out);
}

const sha256 = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const hmac = (k: Buffer | string, s: string) => createHmac('sha256', k).update(s).digest();

// PUT one object to S3 (or an S3-compatible service), signed with SigV4.
export function s3Put(c: { settings: Record<string, string>; secret: string }, key: string, body: Buffer, type: string): Promise<void> {
  const { bucket, region, access_key_id: accessKey, endpoint } = c.settings;
  const host = endpoint ? new URL(endpoint).host : `${bucket}.s3.${region}.amazonaws.com`;
  const path = endpoint ? `/${bucket}/${key.split('/').map(encodeURIComponent).join('/')}` : `/${key.split('/').map(encodeURIComponent).join('/')}`;
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const payloadHash = sha256(body);
  const headers: Record<string, string> = { host, 'content-type': type, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate, 'x-amz-server-side-encryption': 'AES256' };
  const names = Object.keys(headers).sort();
  const canonical = ['PUT', path, '', ...names.map((n) => `${n}:${headers[n]}`), '', names.join(';'), payloadHash].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${c.secret}`, day), region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', signingKey).update(toSign).digest('hex');
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
  return new Promise((resolve, reject) => {
    const req = httpsRequest({ host, path, method: 'PUT', headers: { ...headers, 'content-length': String(body.length) }, timeout: 60_000 }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => ((res.statusCode ?? 0) < 300 ? resolve() : reject(new Error(`S3 answered ${res.statusCode}: ${Buffer.concat(chunks).toString('utf8').slice(0, 300)}`))));
    });
    req.on('timeout', () => req.destroy(new Error('S3 timed out')));
    req.on('error', reject);
    req.end(body);
  });
}

// Daily: each finished day since the last export goes to the bucket, then the
// runs that finished after their day was exported (a delay or a retry), whole,
// in files of their own: the day's first file may hold details of other runs
// that were cleaned up since. A run in two files is newest in the "late" one.
// The cleanup waits for both (retentionSweep), so nothing is lost when it fails.
export async function exportDue(put = s3Put): Promise<void> {
  const { rows } = await pool.query('select export_enabled, export_connection, export_destination_revision, export_prefix, last_export_day::text as last from auth.automation_settings');
  const s = rows[0];
  if (!s?.export_enabled || !s.export_connection) return;
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  let day = s.last ? new Date(Date.parse(s.last) + 86_400_000).toISOString().slice(0, 10) : null;
  if (!day) {
    const { rows: first } = await pool.query("select coalesce(min(created_at)::date, current_date - 1)::text as d from auth.automation_runs");
    day = first[0].d;
  }
  try {
    const conn = await useExportConnection(s.export_connection, s.export_destination_revision);
    const upload = async (where: string, param: unknown, fileDay: string, suffix = '') => {
      // from before the read: a run that finishes during it is exported again
      const { rows: [{ at }] } = await pool.query('select clock_timestamp()::text as at');
      const { lines, finished } = await runLines(where, param);
      await put(conn, `${s.export_prefix}/${fileDay.slice(0, 4)}/${fileDay.slice(5, 7)}/${fileDay}${suffix}.jsonl.gz`, gzipSync(lines), 'application/gzip');
      if (finished.length) await pool.query('update auth.automation_runs set exported_at = $2 where id = any($1::bigint[])', [finished, at]);
    };
    for (let n = 0; day! <= yesterday && n < 31; n++) {
      await upload(ON_DAY, day, day!);
      await pool.query('update auth.automation_settings set last_export_day = $1, last_export_error = null', [day]);
      day = new Date(Date.parse(day!) + 86_400_000).toISOString().slice(0, 10);
    }
    for (let n = 0; n < 50; n++) {
      const { rows: late } = await pool.query(
        `select r.id::text as id from auth.automation_runs r
         where r.created_at < $1::date and r.status in ('succeeded', 'failed', 'canceled') and (r.exported_at is null or r.exported_at < r.finished_at)
         order by r.id limit 200`,
        [day]
      );
      if (!late.length) break;
      await upload('r.id = any($1::bigint[])', late.map((r) => r.id), new Date().toISOString().slice(0, 10), `-late-${Date.now()}`);
    }
    await pool.query('update auth.automation_settings set last_export_error = null where last_export_error is not null');
  } catch (err) {
    await pool.query('update auth.automation_settings set last_export_error = $1', [(err as Error).message.slice(0, 500)]);
  }
}

export function startHistoryJobs(log: { error: (o: unknown, m: string) => void }) {
  const hourly = setInterval(() => {
    void exportDue().then(retentionSweep).catch((err) => log.error(err, 'automation history cleanup failed'));
  }, 3600_000);
  const first = setTimeout(() => void exportDue().then(retentionSweep).catch((err) => log.error(err, 'automation history cleanup failed')), 60_000);
  return () => {
    clearInterval(hourly);
    clearTimeout(first);
  };
}
