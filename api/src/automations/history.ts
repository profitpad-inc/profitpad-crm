import { createHash, createHmac } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { request as httpsRequest } from 'node:https';
import { pool } from '../db.js';
import { badRequest, forbidden, notFound } from '../errors.js';
import { isSuperAdmin, type Principal } from '../auth.js';
import { getRegistry } from '../registry.js';
import { assertAccessible } from '../records.js';
import { canViewAutomations, isRecordTrigger, missingCoverage, recordTriggerIssue, requireEditAutomations, requireViewAutomations } from './access.js';
import { parseScope, storedConfig } from './model.js';
import { loadAutomation } from './store.js';
import { useConnection } from './connections.js';
import { auditEvent } from './audit.js';

// Execution history (docs/automations.md): every run and step. Three tiers,
// lengths in Settings > Automations (an automation may only shorten them):
// full (bodies, rows, prompts: steps.detail, runs.input/output/state), partial
// (what keep() returned: steps.kept) and the summary (everything else). Detail
// shows only to people whose access covers the automation's scopes, or who
// ran it themselves.

const RUN_COLUMNS = `r.id::text as id, r.automation_id, a.key as automation_key, a.name as automation_name, r.version_id::text as version_id, r.draft, r.dry_run,
  r.trigger, r.trigger_detail, r.object_type_id, r.record_id, r.acts_as, r.started_by, r.status, r.attempt, r.chain_depth, r.parent_run_id::text as parent_run_id,
  r.error, r.scopes_used, r.records_touched, r.ai_tokens, r.ai_cost_usd::float as ai_cost_usd, r.full_purged, r.run_at, r.created_at, r.started_at, r.finished_at,
  round(extract(epoch from (r.finished_at - r.started_at)) * 1000)::int as ms`;

// Whether p may see run details: access covering the scopes of the version that
// ran, or a run they started themselves (it acted as them).
interface RunAccess {
  acts_as: string;
  version_id: string | null;
  trigger: string;
  trigger_detail: Record<string, unknown>;
  object_type_id: string | null;
}

const fromRecordTrigger = (run: Pick<RunAccess, 'trigger'>) => ['record', 'criteria', 'enroll'].includes(run.trigger);

export async function canReadRunDetails(p: Principal, run: RunAccess, cache = new Map<string, boolean>()): Promise<boolean> {
  if (isSuperAdmin(p)) return true;
  if (p.userId && run.acts_as === p.userId) return true;
  if (!run.version_id) return false;
  const recordTrigger = fromRecordTrigger(run);
  const index = recordTrigger ? Number(run.trigger_detail.trigger_index) : -1;
  const key = recordTrigger ? `${run.version_id}:${index}:${run.object_type_id}` : run.version_id;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const { rows } = await pool.query('select config from ui.automation_versions where id = $1', [run.version_id]);
  // Completed runs can outlive their versions. Missing scopes cannot prove coverage.
  const config = storedConfig(rows[0]?.config);
  let ok = !!rows[0];
  if (ok && recordTrigger) {
    const reg = await getRegistry();
    const t = config.triggers[index];
    ok = isRecordTrigger(t) && !!run.object_type_id && reg.byKey.get(t.object)?.object_type_id === run.object_type_id
      && !recordTriggerIssue(reg, config, t);
  }
  ok = ok && (await missingCoverage(p, config.scopes.map(parseScope))).length === 0;
  cache.set(key, ok);
  return ok;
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
    const a = await loadAutomation(q.automation);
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
    await assertAccessible(pool, obj, p, [q.record_id]);
    params.push(obj.object_type_id, q.record_id);
    where.push(`r.object_type_id = $${params.length - 1} and r.record_id = $${params.length}`);
    // A record filter would reveal which record produced even a redacted run.
    if ((await missingCoverage(p, [{ kind: 'object', object: obj.api_name, action: 'read' }])).length) {
      where.push("r.trigger not in ('record', 'criteria', 'enroll')");
    }
  }
  if (q.before) {
    if (!/^\d{1,18}$/.test(q.before)) throw badRequest('before is a run id');
    params.push(q.before);
    where.push(`r.id < $${params.length}`);
  }
  const limit = Math.min(Math.max(Number(q.limit ?? 50) || 50, 1), 200);
  const { rows } = await pool.query(
    `select ${RUN_COLUMNS}, (select count(*)::int from auth.automation_steps s where s.run_id = r.id) as steps
     from auth.automation_runs r join crm.pc_0065 a on a.pc_0065_id = r.automation_id
     ${where.length ? `where ${where.join(' and ')}` : ''} order by r.id desc limit ${limit}`,
    params
  );
  const cache = new Map<string, boolean>();
  const out = [];
  for (const r of rows) {
    const detail = await canReadRunDetails(p, r, cache);
    if (!detail && q.object && q.record_id && fromRecordTrigger(r)) continue;
    out.push(detail ? r : { ...r, trigger_detail: {}, record_id: null, records_touched: null, error: r.error ? 'details hidden: your access does not cover this automation\'s scopes' : null });
  }
  return { results: out, next_before: rows.length === limit ? out.at(-1)?.id ?? null : null };
}

export async function getRun(p: Principal, runId: string) {
  await requireViewAutomations(p);
  if (!/^\d{1,18}$/.test(runId)) throw badRequest('run is a run id');
  const { rows } = await pool.query(`select ${RUN_COLUMNS}, r.input, r.output from auth.automation_runs r join crm.pc_0065 a on a.pc_0065_id = r.automation_id where r.id = $1`, [runId]);
  const r = rows[0];
  if (!r) throw notFound(`no run ${runId}`);
  const detail = await canReadRunDetails(p, r);
  const { rows: steps } = await pool.query(
    `select seq, name, kind, status, started_at, ms, summary, ${detail ? 'detail, kept,' : ''} error from auth.automation_steps where run_id = $1 order by seq`,
    [runId]
  );
  if (!detail) {
    return {
      ...r, input: null, output: null, trigger_detail: {}, record_id: null, records_touched: null,
      error: r.error ? 'failed (details hidden)' : null,
      // Step names and summaries can contain values supplied by the run (such as an API path).
      steps: steps.map((s) => ({ ...s, ...(fromRecordTrigger(r) ? { name: s.kind, summary: {} } : {}), error: s.error ? 'failed' : null })),
      details_hidden: 'Your access does not cover this automation\'s scopes, so only the summary shows.'
    };
  }
  return { ...r, steps };
}

// ---- the record page's Automations tab ---------------------------------------------------

export async function recordAutomations(p: Principal, object: string, recordId: string) {
  const obj = (await getRegistry()).byKey.get(object);
  if (!obj) throw badRequest(`no object "${object}"`);
  await assertAccessible(pool, obj, p, [recordId]);
  const linked = await canViewAutomations(p);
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
       r.status as run_status, r.run_at as next_wake, r.acts_as, r.version_id::text as version_id, r.trigger, r.trigger_detail, e.object_type_id,
       (select s.name from auth.automation_steps s where s.run_id = e.run_id order by s.seq desc limit 1) as current_step
     from auth.automation_enrollments e join crm.pc_0065 a on a.pc_0065_id = e.automation_id
     left join auth.automation_runs r on r.id = e.run_id
     where e.object_type_id = $1 and e.record_id = $2 and (e.status = 'active' or e.run_id is not null)
     order by e.enrolled_at desc`,
    [obj.object_type_id, recordId]
  );
  const canEdit = await requireEditAutomations(p).then(() => true, () => false);
  const cache = new Map<string, boolean>();
  const enrollments = [];
  for (const { acts_as, version_id, trigger, trigger_detail, object_type_id, ...e } of enrolled) {
    if (await canReadRunDetails(p, { acts_as, version_id, trigger, trigger_detail, object_type_id }, cache)) {
      enrollments.push({ ...e, linked });
    }
  }
  return { changed_by: changed.map((c) => ({ ...c, linked })), enrollments, can_view_automations: linked, can_edit_automations: canEdit };
}

// ---- retention -------------------------------------------------------------------------

export async function retentionSweep(): Promise<void> {
  const { rows: s } = await pool.query('select full_days, partial_days, summary_days, export_enabled, last_export_day from auth.automation_settings');
  const g = s[0];
  if (!g) return;
  // with export on, nothing leaves a tier before its day was exported
  const exportedUntil = g.export_enabled ? g.last_export_day : null;
  const guard = g.export_enabled ? `and r.created_at < ($4::date + 1)` : '';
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
  if (g.export_enabled && !exportedUntil) return;
  for (const t of tiers) {
    const scope = t.id ? 'r.automation_id = $1' : `r.automation_id <> all($1::text[])`;
    const first = t.id ?? overrides.map((o) => o.id);
    await pool.query(
      `update auth.automation_steps s set detail = null from auth.automation_runs r
       where s.run_id = r.id and s.detail is not null and ${scope} and r.status in ('succeeded', 'failed', 'canceled')
         and r.created_at < now() - make_interval(days => $2) ${guard.replace('$4', '$3')}`,
      g.export_enabled ? [first, t.full, exportedUntil] : [first, t.full]
    );
    await pool.query(
      `update auth.automation_runs r set input = null, output = null, full_purged = true
       where not r.full_purged and ${scope} and r.status in ('succeeded', 'failed', 'canceled')
         and r.created_at < now() - make_interval(days => $2) ${guard.replace('$4', '$3')}`,
      g.export_enabled ? [first, t.full, exportedUntil] : [first, t.full]
    );
    await pool.query(
      `update auth.automation_steps s set kept = null from auth.automation_runs r
       where s.run_id = r.id and s.kept is not null and ${scope} and r.created_at < now() - make_interval(days => $2) ${guard.replace('$4', '$3')}`,
      g.export_enabled ? [first, t.partial, exportedUntil] : [first, t.partial]
    );
    if (t.summary !== null && t.summary !== undefined) {
      await pool.query(
        `delete from auth.automation_runs r where ${scope} and r.status in ('succeeded', 'failed', 'canceled')
           and r.created_at < now() - make_interval(days => $2) ${guard.replace('$4', '$3')}`,
        g.export_enabled ? [first, t.summary, exportedUntil] : [first, t.summary]
      );
    }
  }
}

// ---- export ------------------------------------------------------------------------------

// One day's runs with their steps, as JSON lines.
async function dayLines(day: string, automationIds?: string[]): Promise<string> {
  const { rows } = await pool.query(
    `select ${RUN_COLUMNS}, r.input, r.output,
       coalesce((select jsonb_agg(jsonb_build_object('seq', s.seq, 'name', s.name, 'kind', s.kind, 'status', s.status, 'started_at', s.started_at, 'ms', s.ms,
         'summary', s.summary, 'detail', s.detail, 'kept', s.kept, 'error', s.error) order by s.seq) from auth.automation_steps s where s.run_id = r.id), '[]') as steps
     from auth.automation_runs r join crm.pc_0065 a on a.pc_0065_id = r.automation_id
     where r.created_at >= $1::date and r.created_at < $1::date + 1 and ($2::text[] is null or r.automation_id = any($2))
     order by r.id`,
    [day, automationIds ?? null]
  );
  return rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
}

// Super Admins: a date range as gzipped JSON lines (one run per line).
export async function exportRange(p: Principal, from: string, to: string): Promise<Buffer> {
  if (!isSuperAdmin(p)) throw forbidden('only a Super Admin can download execution history');
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(from) || !re.test(to) || from > to) throw badRequest('from and to are dates (YYYY-MM-DD), from not after to');
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
  if (days > 92) throw badRequest('at most 92 days at a time');
  let out = '';
  for (let i = 0; i < days; i++) out += await dayLines(new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0, 10));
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

// Daily: each finished day since the last export goes to the bucket. The
// cleanup waits for it (retentionSweep), so nothing is lost when it fails.
export async function exportDue(): Promise<void> {
  const { rows } = await pool.query('select export_enabled, export_connection, export_prefix, last_export_day::text as last from auth.automation_settings');
  const s = rows[0];
  if (!s?.export_enabled || !s.export_connection) return;
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  let day = s.last ? new Date(Date.parse(s.last) + 86_400_000).toISOString().slice(0, 10) : null;
  if (!day) {
    const { rows: first } = await pool.query("select coalesce(min(created_at)::date, current_date - 1)::text as d from auth.automation_runs");
    day = first[0].d;
  }
  try {
    const conn = await useConnection(s.export_connection);
    if (conn.type !== 's3') throw new Error(`connection "${conn.name}" is not an s3 connection`);
    for (let n = 0; day! <= yesterday && n < 31; n++) {
      const body = gzipSync(await dayLines(day!));
      await s3Put(conn, `${s.export_prefix}/${day!.slice(0, 4)}/${day!.slice(5, 7)}/${day}.jsonl.gz`, body, 'application/gzip');
      await pool.query('update auth.automation_settings set last_export_day = $1, last_export_error = null', [day]);
      day = new Date(Date.parse(day!) + 86_400_000).toISOString().slice(0, 10);
    }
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
