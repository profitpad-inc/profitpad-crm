import type { FastifyInstance } from 'fastify';
import { pool, quoteIdent, withTx } from '../db.js';
import { withTxAndLookups } from '../lookups.js';
import { badRequest, notFound } from '../errors.js';
import { propertyAccess, recordFilter, requireObjectPermission, requireScope, requireTeamChange, requireUserSignInChange, type Principal } from '../auth.js';
import {
  assertAccessible, assertAssociationTargetReadable, assertUserAssociable, batchReadRecords, BULK_MAX, canEditRecord, checkMergeFields, createRecord, createRecordWithUserAssociations, drainCalcQueue, findIdByUnique, getRecord, objectForWrite, readFilter, upsertProperties,
  parseAssociationQuery, searchRecords, updateRecord, type AssociationSpec, type MultiMode
} from '../records.js';
import { getRegistry } from '../registry.js';
import type { SearchRequest } from '../search.js';
import { applyBulk } from '../bulk-jobs.js';
import { listActivities } from '../activities.js';
import { decodeOffset, encodeOffset, ASSOCIATED_DEFAULT, ASSOCIATED_MAX, associatedPage, associatedSummary, pageLimit } from '../associated.js';
import { logRecordRead } from '../access-log.js';
import { copyCloneContent } from '../clone-content.js';
import { correctDropdownDates, dropdownDates } from '../dropdown-dates.js';
import { actorLabel } from '../actor-label.js';
import { checkTripMerge, isPackageTrips, isTripApprovalField } from '../trip-approval.js';

type ObjParams = { object: string };
type RecParams = { object: string; id: string };

const props = (q: { properties?: string }) => (q.properties ? q.properties.split(',').map((s) => s.trim()).filter(Boolean) : undefined);

function bulkIds(ids: unknown): string[] {
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string' && id !== '')) throw badRequest('ids must be a list of record IDs');
  const unique = [...new Set(ids as string[])];
  if (unique.length === 0 || unique.length > BULK_MAX) throw badRequest(`ids must have 1 to ${BULK_MAX} items`);
  return unique;
}

const HISTORY_VIA = ['crm_ui', 'api', 'mcp', 'calculation', 'automation', 'other'];

// A record's history rows ($1 object, $2 record id) without hidden
// properties ($3), each with how it came in. Rows from before migration 0043
// have no channel: API key and MCP rows are still known from the actor and
// source; a user's change through the CRM or with their own key is not.
// The id column is never written to the history (it never changes), so its
// row is made from the record's created_at row, written in the same
// transaction that created it.
const HISTORY_COLUMNS = 'id, property, old_value, new_value, changed_at, changed_by, source, channel, api_key_id, automation_id, automation_run_id';
const HISTORY_ROWS = (targets: string | null) => `with h as (
  select h.*, case
      when h.source = 'calculation' then 'calculation'
      when h.automation_id is not null then 'automation'
      when h.channel is not null then h.channel
      when h.source = 'mcp' then 'mcp'
      when h.changed_by like 'api:%' then 'api'
      else 'other'
    end as via
  from (
    select ${HISTORY_COLUMNS} from meta.record_history where object_type_id = $1 and record_id = $2
    union all
    (select id, $1 || '_id', null, to_jsonb(record_id), changed_at, changed_by, source, channel, api_key_id, automation_id, automation_run_id
     from meta.record_history where object_type_id = $1 and record_id = $2 and property = 'created_at' and old_value is null
     order by id limit 1)
  ) h
  where h.property <> all ($3::text[])${targets ? ` and (h.property <> 'association' or ${targets})` : ''}
)`;

// SQL for the other records of associations that the caller may read (typeSql and
// idSql give each one's object code and id), or null when that is all of them.
// codes: the objects that come up.
async function targetFilter(p: Principal, codes: string[], typeSql: string, idSql: string, params: unknown[]): Promise<string | null> {
  const reg = await getRegistry();
  const open: string[] = [];
  const parts: string[] = [];
  for (const code of codes) {
    const other = reg.byKey.get(code);
    if (p.permissions && !(other && p.permissions.objects.get(other.object_type_id)?.read)) continue;
    const access = other ? readFilter(p, other, params, 'tg') : 'true';
    if (access === 'true') open.push(code);
    else parts.push(`(${typeSql} = '${other!.object_type_id}' and exists (select 1 from crm.${quoteIdent(other!.object_type_id)} tg
      where tg.${quoteIdent(other!.id_column)} = ${idSql} and ${access}))`);
  }
  if (open.length === codes.length) return null;
  params.push(open);
  parts.push(`${typeSql} = any ($${params.length}::text[])`);
  return `(${parts.join(' or ')})`;
}

export async function recordRoutes(app: FastifyInstance) {
  app.get<{ Params: ObjParams; Querystring: { limit?: string; after?: string; properties?: string; status?: 'active' | 'archived' } }>(
    '/v1/objects/:object',
    async (req) => {
      requireScope(req.principal!, 'read');
      const obj = await objectForWrite(req.params.object);
      return searchRecords(obj, req.principal!, {
        limit: req.query.limit ? Number(req.query.limit) : undefined,
        after: req.query.after,
        properties: props(req.query),
        status: req.query.status
      });
    }
  );

  // QUERY (a safe, read-only method that carries a body) is the default; the
  // web app and our own tools use it. POST stays as the fallback for outside
  // callers whose tools cannot send QUERY. Both run the same handler.
  app.route<{ Params: ObjParams; Body: SearchRequest }>({
    method: ['QUERY', 'POST'],
    url: '/v1/objects/:object/search',
    handler: async (req) => {
      requireScope(req.principal!, 'read');
      const obj = await objectForWrite(req.params.object);
      return searchRecords(obj, req.principal!, req.body ?? {});
    }
  });

  // Up to 100 records by id, optionally with associations:
  // {"ids": [...], "properties": [...], "associations": [{"object": "companies", "properties": ["name"], "limit": 100}]}
  app.post<{ Params: ObjParams; Body: { ids?: string[]; properties?: string[]; associations?: AssociationSpec[] } }>(
    '/v1/objects/:object/batch/read',
    async (req, reply) => {
      requireScope(req.principal!, 'read');
      const obj = await objectForWrite(req.params.object);
      const result = await batchReadRecords(pool, obj, req.principal!, req.body ?? {});
      if (result.not_found.length > 0) reply.code(207);
      return result;
    }
  );

  // ?associations=companies,deals&association_properties=companies:name,companies:domain
  app.get<{ Params: RecParams; Querystring: { properties?: string; associations?: string; association_properties?: string } }>('/v1/objects/:object/:id', async (req) => {
    requireScope(req.principal!, 'read');
    const obj = await objectForWrite(req.params.object);
    const associations = parseAssociationQuery(req.query.associations, req.query.association_properties);
    const record = await getRecord(pool, obj, req.principal!, req.params.id, props(req.query), associations);
    record.can_edit = await canEditRecord(pool, obj, req.principal!, record.id);
    await logRecordRead(req.principal!, obj, record.id, req);
    return record;
  });

  app.post<{ Params: ObjParams; Body: { properties?: Record<string, unknown>; associations?: { object: string; id: string; label_id?: string }[] } }>(
    '/v1/objects/:object',
    async (req, reply) => {
      const p = req.principal!;
      requireScope(p, 'write');
      const obj = await objectForWrite(req.params.object);
      // a comment is always on a record: made through that record's comments route
      if (obj.object_type_id === 'pc_0034') throw badRequest('add comments with POST /v1/objects/<object>/<record id>/comments');
      const id = await createRecordWithUserAssociations(obj, p, req.body?.properties ?? {}, req.body?.associations ?? []);
      await drainCalcQueue([{ object_type_id: obj.object_type_id, ids: [id] }]);
      reply.code(201);
      return getRecord(pool, obj, p, id);
    }
  );

  app.patch<{ Params: RecParams; Body: { properties?: Record<string, unknown> } }>('/v1/objects/:object/:id', async (req) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const obj = await objectForWrite(req.params.object);
    await withTxAndLookups({ principal: p }, (c) => updateRecord(c, obj, p, req.params.id, req.body?.properties ?? {}));
    await drainCalcQueue([{ object_type_id: obj.object_type_id, ids: [req.params.id] }]);
    return getRecord(pool, obj, p, req.params.id);
  });

  // DELETE archives. Permanent deletion is a separate, admin-only call.
  app.delete<{ Params: RecParams }>('/v1/objects/:object/:id', async (req, reply) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const obj = await objectForWrite(req.params.object);
    requireObjectPermission(p, obj, 'delete');
    await assertAccessible(pool, obj, p, [req.params.id], 'delete');
    const n = await withTx({ principal: p }, async (c) => {
      if (obj.object_type_id === 'pc_0000') await requireUserSignInChange(c, p, req.params.id);
      const { rows } = await c.query('select meta.set_record_status($1, $2, $3) as n', [obj.object_type_id, [req.params.id], 'archived']);
      return rows[0].n as number;
    });
    if (n === 0) throw notFound(`${obj.api_name} record ${req.params.id} is not active`);
    reply.code(204);
  });

  app.post<{ Params: RecParams }>('/v1/objects/:object/:id/restore', async (req) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const obj = await objectForWrite(req.params.object);
    requireObjectPermission(p, obj, 'delete');
    await assertAccessible(pool, obj, p, [req.params.id], 'delete');
    await withTx({ principal: p }, async (c) => {
      if (obj.object_type_id === 'pc_0000') await requireUserSignInChange(c, p, req.params.id);
      await c.query('select meta.set_record_status($1, $2, $3)', [obj.object_type_id, [req.params.id], 'active']);
    });
    return getRecord(pool, obj, p, req.params.id);
  });

  app.post<{ Params: RecParams; Body: { confirm?: string } }>('/v1/objects/:object/:id/permanently-delete', async (req, reply) => {
    const p = req.principal!;
    requireScope(p, 'admin');
    const obj = await objectForWrite(req.params.object);
    if (req.body?.confirm !== req.params.id) throw badRequest('permanent deletion cannot be undone; send {"confirm": "<record ID>"}');
    await withTx({ principal: p }, (c) => c.query('select meta.delete_record($1, $2)', [obj.object_type_id, req.params.id]));
    reply.code(204);
  });

  // properties: values the merged record ends up with, picked per property in
  // the merge dialog; the rest keep the winner's value, else the loser's
  app.post<{ Params: ObjParams; Body: { winner_id: string; loser_id: string; properties?: Record<string, unknown> } }>('/v1/objects/:object/merge', async (req) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const obj = await objectForWrite(req.params.object);
    requireObjectPermission(p, obj, 'edit');
    const { winner_id, loser_id, properties } = req.body ?? ({} as { winner_id: string; loser_id: string });
    if (!winner_id || !loser_id) throw badRequest('winner_id and loser_id are required');
    if (properties !== undefined && (typeof properties !== 'object' || properties === null || Array.isArray(properties))) throw badRequest('properties must be an object');
    await assertAccessible(pool, obj, p, [winner_id, loser_id], 'delete');
    await withTxAndLookups({ principal: p, source: 'merge' }, async (c) => {
      // The SQL merge transfers email addresses and changes the loser's
      // sign-in eligibility even when no properties are supplied.
      if (obj.object_type_id === 'pc_0000') await requireUserSignInChange(c, p, winner_id, loser_id);
      if (obj.object_type_id === 'pc_0006') await requireTeamChange(c, p, winner_id, loser_id);
      if (obj.api_name === 'trips') await checkTripMerge(c, obj, p, winner_id, loser_id);
      await checkMergeFields(c, obj, p, winner_id, loser_id);
      await c.query('select meta.merge_records($1, $2, $3)', [obj.object_type_id, winner_id, loser_id]);
      // the loser is merged by now, so its unique values (email, ...) are free for the winner
      if (properties && Object.keys(properties).length > 0) await updateRecord(c, obj, p, winner_id, properties);
    });
    await drainCalcQueue([{ object_type_id: obj.object_type_id, ids: [winner_id, loser_id] }]);
    return getRecord(pool, obj, p, winner_id);
  });

  // A new record with the same values, leaving out unique properties (email,
  // domain, page address...), calculations, files, read-only and system ones.
  // associations lists associated records ({object, id}) the copy is associated with as
  // well, each with the source's labels; the rest are not copied.
  app.post<{ Params: RecParams; Body: { associations?: { object: string; id: string }[] } }>('/v1/objects/:object/:id/clone', async (req, reply) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const obj = await objectForWrite(req.params.object);
    requireObjectPermission(p, obj, 'create');
    if (obj.api_name === 'users' || obj.api_name === 'comments') throw badRequest(`${obj.label_plural.toLowerCase()} can't be cloned`);
    const source = await getRecord(pool, obj, p, req.params.id);
    if (source.record_status !== 'active') throw badRequest('only active records can be cloned');
    const properties: Record<string, unknown> = {};
    // a copied trip is a new one: nobody has approved it yet
    const newTrip = await isPackageTrips(pool, obj);
    for (const prop of obj.properties) {
      if (newTrip && isTripApprovalField(prop.api_name)) continue;
      if (prop.record_status !== 'active' || prop.type === 'calculation' || prop.type === 'file' || prop.type === 'actor') continue;
      if (prop.is_base ? prop.api_name !== 'name' : prop.read_only) continue;
      if (prop.options.unique === true) continue;
      let v = source.properties[prop.api_name];
      if (v === null || v === undefined || v === '') continue;
      if (prop.type === 'dropdown') {
        // archived choices can't be set on a new record
        const live = new Set(prop.dropdown_options.filter((o) => o.record_status === 'active').map((o) => o.api_value));
        if (Array.isArray(v)) {
          v = v.filter((x) => live.has(String(x)));
          if ((v as unknown[]).length === 0) continue;
        } else if (!live.has(String(v))) continue;
      }
      properties[prop.api_name] = v;
    }
    const keep = req.body?.associations ?? [];
    if (!Array.isArray(keep) || keep.some((a) => !a || typeof a.object !== 'string' || typeof a.id !== 'string')) {
      throw badRequest('associations must be a list of {object, id}');
    }
    const toAssociate: { object: string; id: string; label_id: string }[] = [];
    if (keep.length > 0) {
      const byType = new Map<string, { to: Awaited<ReturnType<typeof objectForWrite>>; ids: Set<string> }>();
      for (const a of keep) {
        const to = await objectForWrite(a.object);
        assertUserAssociable(obj, to);
        const g = byType.get(to.object_type_id) ?? { to, ids: new Set<string>() };
        g.ids.add(a.id);
        byType.set(to.object_type_id, g);
      }
      for (const { to, ids } of byType.values()) await assertAssociationTargetReadable(pool, to, p, [...ids]);
      // only associations the source really has, with every label it has them under
      const { rows } = await pool.query<{ object_type_id: string; record_id: string; label_id: string }>(
        `select other_object_type_id as object_type_id, other_record_id as record_id, label_id
         from crm.associations_both where object_type_id = $1 and record_id = $2 order by created_at`,
        [obj.object_type_id, source.id]
      );
      for (const r of rows) if (byType.get(r.object_type_id)?.ids.has(r.record_id)) toAssociate.push({ object: r.object_type_id, id: r.record_id, label_id: r.label_id });
    }
    const id = await withTxAndLookups({ principal: p, source: 'clone' }, async (c) => {
      const newId = await createRecord(c, obj, p, properties, toAssociate);
      // code (views, automations, landing pages...) is not an editable property: copied on its own
      await copyCloneContent(c, obj.api_name, source.id, newId, p);
      return newId;
    });
    await drainCalcQueue([{ object_type_id: obj.object_type_id, ids: [id] }]);
    reply.code(201);
    return getRecord(pool, obj, p, id);
  });

  // Up to 100 records in one all-or-nothing transaction.
  // mode create: inputs [{properties}]; update: [{id, properties}];
  // upsert: [{properties}] matched on id_property (a unique text property).
  app.post<{
    Params: ObjParams;
    Body: { mode: 'create' | 'update' | 'upsert'; id_property?: string; inputs: { id?: string; properties: Record<string, unknown> }[] };
  }>('/v1/objects/:object/batch', async (req) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const obj = await objectForWrite(req.params.object);
    const { mode, id_property, inputs } = req.body ?? ({} as never);
    if (!['create', 'update', 'upsert'].includes(mode)) throw badRequest('mode must be create, update or upsert');
    if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > 100) throw badRequest('inputs must have 1 to 100 items');
    if (mode === 'upsert' && !id_property) throw badRequest('upsert needs id_property');
    const results = await withTxAndLookups({ principal: p }, async (c) => {
      const out: { id: string; action: 'created' | 'updated' }[] = [];
      for (const [i, input] of inputs.entries()) {
        try {
          let id = mode === 'update' ? input.id ?? null : null;
          if (mode === 'update' && !id) throw badRequest('update inputs need an id');
          if (mode === 'upsert') id = await findIdByUnique(c, obj, id_property!, input.properties?.[id_property!], p);
          if (id) {
            const props = mode === 'upsert' ? await upsertProperties(c, obj, id_property!, id, input.properties ?? {}) : input.properties ?? {};
            await updateRecord(c, obj, p, id, props);
            out.push({ id, action: 'updated' });
          } else {
            out.push({ id: await createRecord(c, obj, p, input.properties ?? {}), action: 'created' });
          }
        } catch (err) {
          (err as Error).message = `inputs[${i}]: ${(err as Error).message}`;
          throw err;
        }
      }
      return out;
    });
    await drainCalcQueue([{ object_type_id: obj.object_type_id, ids: results.map((r) => r.id) }]);
    return { results };
  });

  // The same values on up to 500 records, all or nothing. modes picks append,
  // remove or replace (default) per multi-choice dropdown; unique properties
  // are refused. More than 500: POST /v1/objects/:object/bulk-jobs.
  app.post<{ Params: ObjParams; Body: { ids?: string[]; properties?: Record<string, unknown>; modes?: Record<string, MultiMode> } }>(
    '/v1/objects/:object/bulk/update',
    async (req) => {
      const obj = await objectForWrite(req.params.object);
      const ids = bulkIds(req.body?.ids);
      await applyBulk(obj, req.principal!, 'update', ids, { properties: req.body?.properties ?? {}, modes: req.body?.modes ?? {} });
      return { updated: ids.length };
    }
  );

  // Archives up to 500 records, all or nothing.
  app.post<{ Params: ObjParams; Body: { ids?: string[] } }>('/v1/objects/:object/bulk/archive', async (req) => {
    const obj = await objectForWrite(req.params.object);
    return { archived: await applyBulk(obj, req.principal!, 'archive', bulkIds(req.body?.ids), {}) };
  });

  // Restores up to 500 archived records, all or nothing.
  app.post<{ Params: ObjParams; Body: { ids?: string[] } }>('/v1/objects/:object/bulk/restore', async (req) => {
    const obj = await objectForWrite(req.params.object);
    return { restored: await applyBulk(obj, req.principal!, 'restore', bulkIds(req.body?.ids), {}) };
  });

  // Permanently deletes up to 500 archived records, all or nothing: like
  // /:id/permanently-delete (every value and the history wiped, only the id
  // kept), but only for records already archived. Admin only.
  app.post<{ Params: ObjParams; Body: { ids?: string[] } }>('/v1/objects/:object/bulk/permanently-delete', async (req) => {
    const obj = await objectForWrite(req.params.object);
    return { deleted: await applyBulk(obj, req.principal!, 'permanently_delete', bulkIds(req.body?.ids), {}) };
  });

  // Copies another record's active line items onto this one (a deal's lines
  // onto a new quote). Unique, read-only and calculated line properties start
  // blank; the association with the product is kept. Body {from_object, from_id}.
  app.post<{ Params: RecParams; Body: { from_object?: string; from_id?: string } }>('/v1/objects/:object/:id/lines/copy', async (req) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const obj = await objectForWrite(req.params.object);
    const { from_object, from_id } = req.body ?? {};
    if (!from_object || !from_id) throw badRequest('from_object and from_id are required');
    const from = await objectForWrite(from_object);
    const lines = await objectForWrite('lines');
    if (!obj.associates_with.includes('lines') || obj.api_name === 'products' || !from.associates_with.includes('lines') || from.api_name === 'products') {
      throw badRequest(`${from.api_name} and ${obj.api_name} do not both have line items`);
    }
    requireObjectPermission(p, obj, 'edit');
    requireObjectPermission(p, from, 'read');
    requireObjectPermission(p, lines, 'read');
    requireObjectPermission(p, lines, 'create');
    await assertAccessible(pool, obj, p, [req.params.id], 'edit');
    await assertAccessible(pool, from, p, [from_id]);
    // only the lines the caller can read, the ones they see on the record
    const params: unknown[] = [from.object_type_id, from_id];
    const access = recordFilter(p, lines, params);
    const source = access === 'true' ? null : (await pool.query(
      `select t.pc_0020_id as id from crm.associations_both a join crm.pc_0020 t on t.pc_0020_id = a.other_record_id
       where a.object_type_id = $1 and a.record_id = $2 and a.other_object_type_id = 'pc_0020' and t.record_status = 'active' and ${access}`, params
    )).rows.map((r) => r.id as string);
    const ids = await withTx({ principal: p, source: 'copy' }, async (c) => {
      const { rows } = await c.query('select meta.copy_lines($1, $2, $3, $4, $5) as ids', [from.object_type_id, from_id, obj.object_type_id, req.params.id, source]);
      return rows[0].ids as string[];
    });
    await drainCalcQueue([{ object_type_id: lines.object_type_id, ids }, { object_type_id: obj.object_type_id, ids: [req.params.id] }]);
    return { copied: ids.length, ids };
  });

  // Each row says how the change came in (via): crm_ui, api, mcp,
  // calculation, or other (public pages, jobs, imports by SQL, and rows from
  // before migration 0043 that cannot be told apart). Filters: property
  // ('association' for association changes), changed_by (an actor such as user:<id>), via.
  // facets lists the values each filter can take for this record.
  app.get<{ Params: RecParams; Querystring: { limit?: string; property?: string; changed_by?: string; via?: string } }>('/v1/objects/:object/:id/history', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const obj = await objectForWrite(req.params.object);
    requireObjectPermission(p, obj, 'read');
    await assertAccessible(pool, obj, p, [req.params.id]);
    const limit = Math.min(Number(req.query.limit ?? 100), 1000);
    const via = req.query.via ?? null;
    if (via !== null && !HISTORY_VIA.includes(via)) throw badRequest(`via must be one of ${HISTORY_VIA.join(', ')}`);
    const hidden = new Set(obj.properties.filter((pr) => propertyAccess(p, pr) === 'hidden').flatMap((pr) => [pr.api_name, `${pr.api_name}__dates`]));
    const params: unknown[] = [obj.object_type_id, req.params.id, [...hidden]];
    // association entries name the other record: only those the caller may read
    const other = "coalesce(h.new_value, h.old_value)";
    const { rows: codes } = await pool.query(
      `select distinct ${other} ->> 'object_type_id' as code from meta.record_history h where object_type_id = $1 and record_id = $2 and property = 'association'`,
      params.slice(0, 2)
    );
    const targets = await targetFilter(p, codes.map((r) => r.code as string).filter(Boolean), `(${other} ->> 'object_type_id')`, `(${other} ->> 'record_id')`, params);
    const historyRows = HISTORY_ROWS(targets);
    const n = params.length;
    const [{ rows }, facets] = await Promise.all([
      pool.query(
        `${historyRows}
         select h.property, h.old_value, h.new_value, h.changed_at, h.changed_by, h.source, h.via,
           u.name as changed_by_name, k.id::text as api_key_id, k.name as api_key_name,
           h.automation_id, h.automation_run_id::text as automation_run_id, au.name as automation_name, au.key as automation_key
         from h
         left join crm.pc_0000 u on h.changed_by = 'user:' || u.pc_0000_id
         left join crm.pc_0065 au on au.pc_0065_id = h.automation_id
         left join lateral (
           select k.id, k.name from auth.api_keys k
           where k.id = h.api_key_id or (h.api_key_id is null and h.changed_by = 'api:' || k.key_prefix)
           order by k.id desc limit 1
         ) k on true
         where ($${n + 1}::text is null or h.property in ($${n + 1}, $${n + 1} || '__dates')) and ($${n + 2}::text is null or h.changed_by = $${n + 2}) and ($${n + 3}::text is null or h.via = $${n + 3})
         order by h.changed_at desc, h.id desc limit ${limit}`,
        [...params, req.query.property ?? null, req.query.changed_by ?? null, via]
      ),
      pool.query(
        `${historyRows}
         select
           (select coalesce(array_agg(distinct property order by property), '{}') from h) as properties,
           (select coalesce(jsonb_agg(jsonb_build_object('changed_by', a.changed_by, 'name', u.name) order by coalesce(u.name, a.changed_by)), '[]')
              from (select distinct changed_by from h where changed_by is not null) a
              left join crm.pc_0000 u on a.changed_by = 'user:' || u.pc_0000_id) as changed_by,
           (select coalesce(array_agg(distinct via order by via), '{}') from h) as via`,
        params
      )
    ]);
    // changed_by_label: a readable name for every actor, system ones included
    // (changed_by stays the raw actor)
    const results = rows.map((r) => ({
      ...r, changed_by_label: actorLabel(r.changed_by, { user: r.changed_by_name, apiKey: r.api_key_name, automation: r.automation_name })
    }));
    const f = facets.rows[0];
    const changedBy = (f.changed_by as { changed_by: string; name: string | null }[]).map((c) => ({ ...c, label: actorLabel(c.changed_by, { user: c.name }) }));
    return { results, facets: { ...f, changed_by: changedBy } };
  });

  // When each of the record's dropdowns was set to each value (migration 0248),
  // and correcting that
  app.get<{ Params: RecParams; Querystring: { property?: string } }>('/v1/objects/:object/:id/dropdown-dates', async (req) => {
    const obj = await objectForWrite(req.params.object);
    return { results: await dropdownDates(req.principal!, obj, req.params.id, req.query.property) };
  });

  app.put<{ Params: RecParams & { property: string }; Body: { periods?: unknown } }>('/v1/objects/:object/:id/dropdown-dates/:property', async (req) => {
    const obj = await objectForWrite(req.params.object);
    return correctDropdownDates(req.principal!, obj, req.params.id, req.params.property, req.body?.periods);
  });

  // Every association of the record with records the caller may read (one row per label), oldest first, up to 1000 a page.
  app.get<{ Params: RecParams; Querystring: { to_object?: string; limit?: string; after?: string } }>('/v1/objects/:object/:id/associations', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const obj = await objectForWrite(req.params.object);
    requireObjectPermission(p, obj, 'read');
    await assertAccessible(pool, obj, p, [req.params.id]);
    const to = req.query.to_object ? await objectForWrite(req.query.to_object) : null;
    const limit = pageLimit(req.query.limit, ASSOCIATED_MAX);
    const offset = decodeOffset(req.query.after);
    const params: unknown[] = [obj.object_type_id, req.params.id, to?.object_type_id ?? null];
    const { rows: codes } = await pool.query(
      `select distinct other_object_type_id as code from crm.associations_both
       where object_type_id = $1 and record_id = $2 and ($3::text is null or other_object_type_id = $3)`, params);
    const targets = await targetFilter(p, codes.map((r) => r.code as string), 'a.other_object_type_id', 'a.other_record_id', params);
    const { rows } = await pool.query(
      `select association_id, label_id, label, side, other_object_type_id as object_type_id, other_record_id as record_id, created_at
       from crm.associations_both a where object_type_id = $1 and record_id = $2 and ($3::text is null or other_object_type_id = $3)
         ${targets ? `and ${targets}` : ''}
       order by created_at, association_id limit ${limit + 1} offset ${offset}`,
      params
    );
    return { results: rows.slice(0, limit), next: rows.length > limit ? encodeOffset(offset + limit) : null };
  });

  // How many active records of each object the caller may read are associated with this one (associated.ts).
  const associatedCounts = async (req: { principal?: Principal; params: RecParams }) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const obj = await objectForWrite(req.params.object);
    requireObjectPermission(p, obj, 'read');
    await assertAccessible(pool, obj, p, [req.params.id]);
    return { results: await associatedSummary(obj, req.params.id, p) };
  };
  app.get<{ Params: RecParams }>('/v1/objects/:object/:id/associated', associatedCounts);

  // One object's records associated with this one, a page at a time, in the order they were first associated:
  // ?properties=name,email&limit=10&after=<cursor>
  const associatedOfOne = async (req: { principal?: Principal; params: RecParams & { other: string }; query: { properties?: string; limit?: string; after?: string } }) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const obj = await objectForWrite(req.params.object);
    requireObjectPermission(p, obj, 'read');
    await assertAccessible(pool, obj, p, [req.params.id]);
    const other = await objectForWrite(req.params.other);
    return associatedPage(obj, req.params.id, other, p, { properties: props(req.query), limit: pageLimit(req.query.limit, ASSOCIATED_DEFAULT), after: req.query.after });
  };
  type AssociatedOfOne = { Params: RecParams & { other: string }; Querystring: { properties?: string; limit?: string; after?: string } };
  app.get<AssociatedOfOne>('/v1/objects/:object/:id/associated/:other', associatedOfOne);

  // The record's activity stream a page at a time, newest first (activities.ts):
  // ?types=calls,emails&call_type=meeting&q=words&since=<date>&limit=25&after=<cursor>
  app.get<{ Params: RecParams; Querystring: { types?: string; call_type?: string; q?: string; since?: string; limit?: string; after?: string } }>('/v1/objects/:object/:id/activities', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const obj = await objectForWrite(req.params.object);
    requireObjectPermission(p, obj, 'read');
    await assertAccessible(pool, obj, p, [req.params.id]);
    return listActivities(obj, req.params.id, p, {
      types: req.query.types ? req.query.types.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
      callType: req.query.call_type || undefined,
      q: req.query.q,
      since: req.query.since || undefined,
      limit: req.query.limit ? Number(req.query.limit) : undefined,
      after: req.query.after || undefined
    });
  });

  app.put<{ Params: RecParams & { toObject: string; toId: string }; Body: { label_id?: string } }>(
    '/v1/objects/:object/:id/associations/:toObject/:toId',
    async (req) => {
      const p = req.principal!;
      requireScope(p, 'write');
      const obj = await objectForWrite(req.params.object);
      const to = await objectForWrite(req.params.toObject);
      assertUserAssociable(obj, to);
      requireObjectPermission(p, obj, 'edit');
      await assertAccessible(pool, obj, p, [req.params.id], 'edit');
      const id = await withTx({ principal: p }, async (c) => {
        await assertAssociationTargetReadable(c, to, p, [req.params.toId]);
        const { rows } = await c.query('select meta.associate($1, $2, $3, $4, $5) as id', [
          obj.object_type_id, req.params.id, to.object_type_id, req.params.toId, req.body?.label_id ?? null
        ]);
        return rows[0].id as string;
      });
      await drainCalcQueue([{ object_type_id: obj.object_type_id, ids: [req.params.id] }, { object_type_id: to.object_type_id, ids: [req.params.toId] }]);
      return { association_id: id };
    }
  );

  app.delete<{ Params: RecParams & { toObject: string; toId: string }; Querystring: { label_id?: string } }>(
    '/v1/objects/:object/:id/associations/:toObject/:toId',
    async (req) => {
      const p = req.principal!;
      requireScope(p, 'write');
      const obj = await objectForWrite(req.params.object);
      const to = await objectForWrite(req.params.toObject);
      assertUserAssociable(obj, to);
      requireObjectPermission(p, obj, 'edit');
      await assertAccessible(pool, obj, p, [req.params.id], 'edit');
      const removed = await withTx({ principal: p }, async (c) => {
        const team = obj.object_type_id === 'pc_0006' && to.object_type_id === 'pc_0000' ? req.params.id
          : obj.object_type_id === 'pc_0000' && to.object_type_id === 'pc_0006' ? req.params.toId : null;
        if (team) await requireTeamChange(c, p, team);
        const { rows } = await c.query('select meta.dissociate($1, $2, $3, $4, $5) as n', [
          obj.object_type_id, req.params.id, to.object_type_id, req.params.toId, req.query.label_id ?? null
        ]);
        return rows[0].n as number;
      });
      await drainCalcQueue([{ object_type_id: obj.object_type_id, ids: [req.params.id] }, { object_type_id: to.object_type_id, ids: [req.params.toId] }]);
      return { removed };
    }
  );
}
