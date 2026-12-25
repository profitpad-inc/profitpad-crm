import { pool, quoteIdent, withTx } from '../db.js';
import { badRequest } from '../errors.js';
import { noneHidden, type Principal } from '../auth.js';
import { getRegistry, type ObjectDef } from '../registry.js';
import { compileFilterGroups, type FilterGroup } from '../search.js';
import { assertAccessible } from '../records.js';
import { currentMembersSql, listFor, listedObject } from '../lists/members.js';
import { requireCoverage, requireRecordTriggers } from './access.js';
import { currentVersionId, loadAccessibleAutomation, loadVersion } from './store.js';
import { wake } from './engine.js';

// Enrolling records by hand (Enroll records on an automation's page): each
// record gets an enrollment and a run with trigger 'enroll' (migration 0180)
// on the published version, acting as the automation user like the
// trigger's own runs. Turning an automation on only enrolls records that
// start meeting a trigger from then on; this is how records that already
// meet it (or any others) get in.
//
// Modes:
//   criteria   every record that meets the trigger's filters now, not enrolled before
//   list_new   every member of a list, not enrolled before
//   list_all   every member of a list, enrolled before or not
//   records    the records picked (ids), enrolled before or not
// A record whose enrollment is still running (active: waiting on a delay,
// queued) is always left out, so it never runs twice at once. "Enrolled
// before": an enrollment row, or any real run (not a test or dry run) for
// the record.

export const ENROLL_MAX = 10000;
const PICK_MAX = 100;
export const ENROLL_MODES = ['criteria', 'list_new', 'list_all', 'records'] as const;
export type EnrollMode = (typeof ENROLL_MODES)[number];

export interface EnrollInput {
  mode?: unknown;
  // index into the published triggers (record and criteria triggers only); the first such trigger when left out
  trigger?: unknown;
  list?: unknown;
  ids?: unknown;
  // counts only, nothing enrolled
  preview?: unknown;
}

export interface EnrollResult {
  object: string;
  trigger: number;
  // records the mode reaches (up to ENROLL_MAX + 1)
  matched: number;
  // left out: enrolled before (criteria and list_new only)
  already_enrolled: number;
  // left out: their enrollment is still running
  in_progress: number;
  // would be (preview) or were enrolled
  to_enroll: number;
  enrolled: number;
  // more than ENROLL_MAX matched: nothing is enrolled; narrow it (a list)
  too_many: boolean;
}

export function readMode(raw: unknown): EnrollMode {
  if (typeof raw !== 'string' || !(ENROLL_MODES as readonly string[]).includes(raw)) {
    throw badRequest(`mode is one of ${ENROLL_MODES.join(', ')}`);
  }
  return raw as EnrollMode;
}

export function readIds(raw: unknown): string[] {
  if (!Array.isArray(raw) || !raw.length) throw badRequest('ids lists the records to enroll');
  if (raw.length > PICK_MAX) throw badRequest(`pick at most ${PICK_MAX} records at a time, or use a list`);
  const ids = [...new Set(raw.map((v) => (typeof v === 'string' ? v.trim() : '')))];
  if (ids.some((id) => !/^\d{1,18}$/.test(id))) throw badRequest('ids are record ids');
  return ids;
}

// Which published trigger: record and criteria triggers only, the first by default.
export function pickTrigger(triggers: { type: string }[], raw: unknown): number {
  const usable = triggers.map((t, i) => (t.type === 'record' || t.type === 'criteria' ? i : -1)).filter((i) => i >= 0);
  if (!usable.length) throw badRequest('only automations with a record or criteria trigger enroll records');
  if (raw === undefined || raw === null || raw === '') return usable[0];
  const n = Number(raw);
  if (!Number.isInteger(n) || !usable.includes(n)) throw badRequest(`trigger is the index of a record or criteria trigger: ${usable.join(', ')}`);
  return n;
}

function filterSql(obj: ObjectDef, groups: FilterGroup[] | undefined, params: unknown[]): string {
  return (groups?.length ? compileFilterGroups(obj, groups, params, noneHidden) : null) ?? 'true';
}

export async function enrollRecords(p: Principal, key: string, input: EnrollInput): Promise<EnrollResult> {
  const a = await loadAccessibleAutomation(p, key, 'edit');
  const mode = readMode(input.mode);
  if (!a.published_config) throw badRequest('publish this automation before enrolling records');
  if (a.state !== 'on') throw badRequest('turn this automation on before enrolling records: enrolled records run only while it is on');
  // the version checked here is the one the runs use
  const versionId = await currentVersionId(a, false);
  const { config } = await loadVersion(versionId);
  const index = pickTrigger(config.triggers, input.trigger);
  const trigger = config.triggers[index] as { type: 'record' | 'criteria'; object: string; filter_groups?: FilterGroup[] };
  const obj = (await getRegistry()).byKey.get(trigger.object);
  if (!obj) throw badRequest(`the trigger's object "${trigger.object}" no longer exists`);

  // the records the mode reaches
  const params: unknown[] = [];
  let source: string;
  let list: string | null = null;
  if (mode === 'criteria') {
    // the counts say how many records meet the filters, whoever can read them;
    // the other modes only reach records or lists the caller can read
    await requireRecordTriggers(p, config, [config.triggers[index]]);
    await requireCoverage(p, [{ kind: 'object', object: obj.api_name, action: 'read' }], 'enroll every record that meets the trigger');
    source = `select t.${quoteIdent(obj.id_column)} as id from crm.${quoteIdent(obj.object_type_id)} t
      where t.record_status = 'active' and ${filterSql(obj, trigger.filter_groups, params)}`;
  } else if (mode === 'records') {
    const ids = readIds(input.ids);
    await assertAccessible(pool, obj, p, ids);
    params.push(ids);
    source = `select t.${quoteIdent(obj.id_column)} as id from crm.${quoteIdent(obj.object_type_id)} t
      where t.${quoteIdent(obj.id_column)} = any($${params.length}) and t.record_status = 'active'`;
  } else {
    if (typeof input.list !== 'string' || !input.list.trim()) throw badRequest('list is the id of the list to enroll');
    const row = await listFor(p, input.list.trim());
    const listObj = await listedObject(row.list_object);
    if (listObj.object_type_id !== obj.object_type_id) {
      throw badRequest(`that list holds ${listObj.label_plural.toLowerCase()}; this trigger enrolls ${obj.label_plural.toLowerCase()}`);
    }
    list = row.id;
    source = await currentMembersSql(row, params);
  }
  const newOnly = mode === 'criteria' || mode === 'list_new';
  params.push(a.id, obj.object_type_id);
  const aParam = `$${params.length - 1}`;
  const oParam = `$${params.length}`;
  const { rows } = await pool.query<{ id: string; before: boolean; busy: boolean }>(
    `with c as (select distinct id from (${source}) s limit ${ENROLL_MAX + 1})
     select c.id,
       (e.id is not null or exists (select 1 from auth.automation_runs r where r.object_type_id = ${oParam} and r.record_id = c.id
          and r.automation_id = ${aParam} and not r.dry_run and not r.draft)) as before,
       coalesce(e.status = 'active', false) as busy
     from c left join auth.automation_enrollments e on e.automation_id = ${aParam} and e.object_type_id = ${oParam} and e.record_id = c.id`,
    params
  );
  const tooMany = rows.length > ENROLL_MAX;
  const busy = rows.filter((r) => r.busy).length;
  const already = newOnly ? rows.filter((r) => !r.busy && r.before).length : 0;
  const ids = rows.filter((r) => !r.busy && !(newOnly && r.before)).map((r) => r.id);
  const out: EnrollResult = {
    object: obj.api_name, trigger: index, matched: rows.length, already_enrolled: already, in_progress: busy,
    to_enroll: tooMany ? 0 : ids.length, enrolled: 0, too_many: tooMany
  };
  if (input.preview === true || tooMany || !ids.length) return out;

  // enroll: an enrollment (matching: whether the record meets the trigger now,
  // watched values for re-enrollment) and a queued run for each record
  const watch = (config.enrollment?.reenroll_properties ?? []).filter((prop) => obj.byName.has(prop));
  const watchSql = watch.length ? `jsonb_build_object(${watch.map((prop) => `'${prop.replace(/'/g, "''")}', t.${quoteIdent(prop)}`).join(', ')})` : `'{}'::jsonb`;
  const detail = { trigger_index: index, enrolled_by: p.actor, how: mode, ...(list ? { list } : {}) };
  const enrolled = await withTx({ principal: p }, async (db) => {
    const q: unknown[] = [];
    const matching = filterSql(obj, trigger.filter_groups, q);
    q.push(ids, a.id, obj.object_type_id, versionId, JSON.stringify(detail), p.actor);
    const n = q.length;
    const [idsP, aP, oP, vP, dP, byP] = [n - 5, n - 4, n - 3, n - 2, n - 1, n].map((i) => `$${i}`);
    const { rows: made } = await db.query<{ run: string; enrollment: string }>(
      `with c as (
         select t.${quoteIdent(obj.id_column)} as record_id, ${watchSql} as watch, (${matching}) as matching
         from crm.${quoteIdent(obj.object_type_id)} t where t.${quoteIdent(obj.id_column)} = any(${idsP}) and t.record_status = 'active'
       ), e as (
         insert into auth.automation_enrollments (automation_id, object_type_id, record_id, status, matching, watch_values)
         select ${aP}, ${oP}, c.record_id, 'active', c.matching, c.watch from c
         on conflict (automation_id, object_type_id, record_id) do update set status = 'active', matching = excluded.matching,
           times = auth.automation_enrollments.times + 1, watch_values = excluded.watch_values, enrolled_at = now(), left_at = null, reason = null, run_id = null
           where auth.automation_enrollments.status <> 'active'
         returning id, record_id
       )
       insert into auth.automation_runs (automation_id, version_id, draft, dry_run, trigger, trigger_detail, object_type_id, record_id, acts_as, started_by, status, run_at, enrollment_id, child_history_scopes)
       select ${aP}, ${vP}, false, false, 'enroll', ${dP}::jsonb, ${oP}, e.record_id, 'automation', ${byP}, 'queued', now(), e.id, '{}' from e
       returning id::text as run, enrollment_id::text as enrollment`,
      q
    );
    if (made.length) {
      await db.query(
        `update auth.automation_enrollments x set run_id = m.run::bigint from unnest($1::text[], $2::text[]) as m(enrollment, run) where x.id = m.enrollment::bigint`,
        [made.map((m) => m.enrollment), made.map((m) => m.run)]
      );
    }
    return made.length;
  });
  if (enrolled) wake();
  return { ...out, enrolled };
}
