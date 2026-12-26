import type pg from 'pg';
import { pool, withTx, type Db } from '../db.js';
import { badRequest, notFound } from '../errors.js';
import { isSuperAdmin, propertyAccess, type AccessMode, type Principal } from '../auth.js';
import { getObject, getProperty, getRegistry } from '../registry.js';
import { createRecord, onWrite, updateRecord } from '../records.js';
import { recordUrl } from '../record-url.js';
import { applyEdits, checkQueriesOn, parseQueries, type Queries, type SourceEdit } from '../views.js';
import { compileAutomation, flowOf, HANDOFF_SECTIONS, HANDOFF_TEMPLATE, handoffGaps, MAX_HANDOFF, mermaid, refuseSecrets } from './compile.js';
import { describeTrigger, parseConfig, parseScope, scopeText, sendsAsOthers, storedConfig, type AutomationConfig } from './model.js';
import { checkSandboxAutomation } from './demo-rules.js';
import { automationRecordFilter, requireCoverage, requireEditAutomations, requireRecordTriggers, requireViewAutomations } from './access.js';

// Automations (migration 0179, docs/automations.md): records of the native
// object automations (pc_0065). Name, key, description and folder are normal
// properties; the code, queries, settings, handoff, status and state are
// read-only through records and written only here, after the checks.

export interface AutomationRow {
  id: string;
  name: string | null;
  key: string;
  description: string | null;
  folder: string | null;
  status: 'draft' | 'published';
  state: 'off' | 'on' | 'paused';
  paused_reason: string | null;
  draft_source: string | null;
  source: string | null;
  draft_queries: Queries;
  queries: Queries;
  draft_config: AutomationConfig;
  published_config: AutomationConfig | null;
  draft_handoff: string | null;
  handoff: string | null;
  published_at: Date | null;
  updated_at: Date;
  created_at: Date;
  created_by: string | null;
}

const COLUMNS = `pc_0065_id as id, name, key, description, folder, status[1] as status, coalesce(state[1], 'off') as state, paused_reason,
  draft_source, source, draft_queries, queries, draft_config, config, draft_handoff, handoff, published_at, updated_at, created_at, created_by`;

const json = (s: string | null, fallback: unknown) => {
  if (!s) return fallback;
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
};

function rowOut(r: Record<string, unknown>): AutomationRow {
  return {
    ...(r as unknown as AutomationRow),
    status: (r.status as AutomationRow['status']) ?? 'draft',
    draft_queries: json(r.draft_queries as string | null, {}),
    queries: json(r.queries as string | null, {}),
    draft_config: storedConfig(json(r.draft_config as string | null, {})),
    published_config: r.config ? storedConfig(json(r.config as string, {})) : null
  };
}

async function selectAutomation(keyOrId: string, byId = false, principal?: Principal, mode: AccessMode = 'read', db: Db = pool): Promise<AutomationRow> {
  const params: unknown[] = [keyOrId];
  const lookup = byId ? 'a.pc_0065_id = $1' : '(lower(a.key) = lower($1) or a.pc_0065_id = $1)';
  const access = principal ? await automationRecordFilter(principal, params, 'a', mode) : 'true';
  const { rows } = await db.query(
    `select ${COLUMNS} from crm.pc_0065 a where ${lookup} and a.record_status = 'active' and ${access}`,
    params
  );
  if (!rows[0]) throw notFound(`no automation "${keyOrId}"`);
  return rowOut(rows[0]);
}

// For runs and calls to published automations, which have their own checks;
// anything a person manages goes through loadAccessibleAutomation.
export function loadAutomation(keyOrId: string, db: Db = pool): Promise<AutomationRow> {
  return selectAutomation(keyOrId, false, undefined, 'read', db);
}

export async function loadAccessibleAutomation(p: Principal, keyOrId: string, mode: AccessMode = 'read', byId = false): Promise<AutomationRow> {
  if (mode === 'read') await requireViewAutomations(p);
  else await requireEditAutomations(p, mode);
  return selectAutomation(keyOrId, byId, p, mode);
}

export async function listAutomationRows(p: Principal, opts: { folder?: string; state?: string } = {}): Promise<AutomationRow[]> {
  await requireViewAutomations(p);
  const params: unknown[] = [opts.folder ?? null, opts.state ?? null];
  const access = await automationRecordFilter(p, params, 'a');
  const { rows } = await pool.query(
    `select ${COLUMNS} from crm.pc_0065 a where record_status = 'active'
       and ($1::text is null or lower(coalesce(folder, '')) = lower($1)) and ($2::text is null or coalesce(state[1], 'off') = $2)
       and ${access}
     order by lower(coalesce(folder, '')), lower(name), pc_0065_id`,
    params
  );
  return rows.map(rowOut);
}

const uiBase = () => (process.env.UI_URL ?? '').replace(/\/$/, '');
export const connectionsUrl = () => `${uiBase()}/settings/connections`;
export const automationUrl = (id: string) => recordUrl('automations', id);

const source = (p: Principal) => (p.oauth ? 'mcp' : 'api');

function slugify(name: string): string {
  const s = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  return s.length >= 3 ? s : `automation-${s || 'new'}`.slice(0, 60);
}

// keys are lowercase; a new automation without one gets its name, made unique
onWrite('automations', async (c, props, existing) => {
  if (typeof props.key === 'string') {
    const key = props.key.trim().toLowerCase();
    if (!/^[a-z0-9](?:[a-z0-9-]{1,58}[a-z0-9])$/.test(key)) throw badRequest('key can have lowercase letters, digits and dashes (3 to 60, not starting or ending with a dash)', { property: 'key' });
    return { ...props, key };
  }
  if (!existing && !props.key) {
    const base = slugify(typeof props.name === 'string' ? props.name : 'automation');
    let key = base;
    for (let n = 2; n < 100; n++) {
      const { rows } = await c.query('select 1 from crm.pc_0065 where lower(key) = $1', [key]);
      if (!rows.length) break;
      key = `${base.slice(0, 56)}-${n}`;
    }
    return { ...props, key };
  }
  return props;
});

// ---- versions -------------------------------------------------------------------

const KEEP_DRAFTS = 50;
const KEEP_PUBLISHED = 50;

export interface VersionParts {
  source: string;
  queries: Queries;
  config: AutomationConfig;
  handoff: string | null;
}

async function saveVersion(c: Db, id: string, kind: 'draft' | 'published', v: VersionParts, p: Principal): Promise<string> {
  const { rows } = await c.query(
    'select id::text as id, source, queries, config, handoff from ui.automation_versions where automation_id = $1 and kind = $2 order by id desc limit 1',
    [id, kind]
  );
  const last = rows[0];
  if (last && last.source === v.source && JSON.stringify(last.queries) === JSON.stringify(v.queries)
      && JSON.stringify(last.config) === JSON.stringify(v.config) && (last.handoff ?? null) === (v.handoff ?? null)) {
    return last.id;
  }
  const ins = await c.query<{ id: string }>(
    'insert into ui.automation_versions (automation_id, kind, source, queries, config, handoff, created_by) values ($1, $2, $3, $4, $5, $6, $7) returning id::text as id',
    [id, kind, v.source, JSON.stringify(v.queries), JSON.stringify(v.config), v.handoff, p.actor]
  );
  await c.query(
    `delete from ui.automation_versions where automation_id = $1 and kind = $2 and id not in (
       select id from ui.automation_versions where automation_id = $1 and kind = $2 order by id desc limit $3)
     and not exists (select 1 from auth.automation_runs r where r.version_id = ui.automation_versions.id and r.status in ('queued', 'running', 'waiting'))`,
    [id, kind, kind === 'draft' ? KEEP_DRAFTS : KEEP_PUBLISHED]
  );
  return ins.rows[0].id;
}

// The version a run uses: the published one, or the newest saved draft.
export async function currentVersionId(a: AutomationRow, draft: boolean): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    'select id::text as id from ui.automation_versions where automation_id = $1 and kind = $2 order by id desc limit 1',
    [a.id, draft ? 'draft' : 'published']
  );
  if (!rows[0]) throw badRequest(draft ? 'this automation has no saved draft code yet' : 'this automation has not been published yet');
  return rows[0].id;
}

export async function loadVersion(versionId: string): Promise<VersionParts & { automation_id: string; kind: string; created_at: Date; created_by: string | null }> {
  const { rows } = await pool.query('select * from ui.automation_versions where id = $1', [versionId]);
  if (!rows[0]) throw notFound(`no automation version ${versionId}`);
  return { ...rows[0], config: storedConfig(rows[0].config) };
}

export async function listVersions(p: Principal, keyOrId: string) {
  const a = await loadAccessibleAutomation(p, keyOrId);
  const { rows } = await pool.query(
    `select v.id::text as id, v.kind, v.created_by, u.name as created_by_name, v.created_at, char_length(v.source) as source_length,
       (select count(*)::int from auth.automation_runs r where r.version_id = v.id) as runs
     from ui.automation_versions v left join crm.pc_0000 u on v.created_by = 'user:' || u.pc_0000_id
     where v.automation_id = $1 order by v.id desc`,
    [a.id]
  );
  return { automation: a.key, versions: rows };
}

export async function getVersion(p: Principal, keyOrId: string, versionId: string) {
  const a = await loadAccessibleAutomation(p, keyOrId);
  return getVersionFor(a, versionId);
}

async function getVersionFor(a: AutomationRow, versionId: string) {
  if (!/^\d{1,18}$/.test(versionId)) throw badRequest('version is a number from list_automation_versions');
  const v = await loadVersion(versionId);
  if (v.automation_id !== a.id) throw notFound(`no version ${versionId} of this automation`);
  return { automation: a.key, version: versionId, kind: v.kind, created_at: v.created_at, source: v.source, queries: v.queries, config: v.config, handoff: v.handoff };
}

// ---- create and edit --------------------------------------------------------------

export interface DraftInput {
  source?: string;
  edits?: SourceEdit[];
  queries?: unknown;
  config?: unknown;
  handoff?: string | null;
  handoff_edits?: SourceEdit[];
}

export interface AutomationInput extends DraftInput {
  name?: string;
  key?: string;
  description?: string | null;
  folder?: string | null;
}

async function checkDraftParts(c: pg.PoolClient, a: { source: string | null; queries: Queries; handoff: string | null; config: AutomationConfig }, label: string) {
  if (a.source) compileAutomation(a.source);
  checkSandboxAutomation(await getRegistry(), a.source, a.config.scopes);
  refuseSecrets(a.source, 'the code', connectionsUrl());
  refuseSecrets(a.handoff, 'the handoff', connectionsUrl());
  refuseSecrets(JSON.stringify(a.queries), 'the queries', connectionsUrl());
  refuseSecrets(JSON.stringify(a.config), 'the settings (config)', connectionsUrl());
  if (a.handoff && a.handoff.length > MAX_HANDOFF) throw badRequest(`the handoff is longer than ${MAX_HANDOFF} characters`);
  await checkQueriesOn(c, label, a.queries);
}

export async function createAutomation(p: Principal, input: AutomationInput): Promise<{ automation: AutomationRow; warnings: string[] }> {
  await requireEditAutomations(p, 'create');
  if (typeof input.name !== 'string' || !input.name.trim()) throw badRequest('an automation needs a name');
  const reg = await getRegistry();
  const obj = reg.byKey.get('automations')!;
  const config = parseConfig(reg, input.config ?? {});
  const queries = parseQueries(input.queries ?? {});
  const src = input.source ?? null;
  const handoff = input.handoff ?? null;
  const id = await withTx({ principal: p, source: source(p) }, async (c) => {
    await checkDraftParts(c, { source: src, queries, handoff, config }, 'the automation');
    const props: Record<string, unknown> = { name: input.name!.trim(), description: input.description ?? null, folder: cleanFolder(input.folder) };
    if (input.key) props.key = input.key;
    const newId = await createRecord(c, obj, p, props);
    await c.query(
      `update crm.pc_0065 set draft_source = $2, draft_queries = $3, draft_config = $4, draft_handoff = $5, state = '{off}' where pc_0065_id = $1`,
      [newId, src, JSON.stringify(queries), JSON.stringify(config), handoff]
    );
    if (src) await saveVersion(c, newId, 'draft', { source: src, queries, config, handoff }, p);
    return newId;
  });
  const warnings = handoffWarning(handoff);
  return { automation: await selectAutomation(id, true), warnings };
}

// The record page's Clone (clone-content.ts): the source's draft, or its
// published code when the draft is empty, becomes the copy's draft, and the
// copy starts off.
// Published parts hidden from the caller stay out: they may see the draft.
export async function copyAutomationCode(c: Db, fromId: string, toId: string, p: Principal): Promise<void> {
  const obj = await getObject('automations');
  const visible = ['source', 'queries', 'config', 'handoff'].map((name) => {
    const prop = getProperty(obj, name);
    return !prop || propertyAccess(p, prop) !== 'hidden';
  });
  const { rows } = await c.query(
    `select coalesce(draft_source, case when $2 then source end) as source, coalesce(draft_queries, case when $3 then queries end) as queries,
       coalesce(draft_config, case when $4 then config end) as config, coalesce(draft_handoff, case when $5 then handoff end) as handoff
     from crm.pc_0065 where pc_0065_id = $1`,
    [fromId, ...visible]
  );
  const f = rows[0];
  await c.query(
    `update crm.pc_0065 set draft_source = $2, draft_queries = $3, draft_config = $4, draft_handoff = $5, state = '{off}' where pc_0065_id = $1`,
    [toId, f?.source ?? null, f?.queries ?? null, f?.config ?? null, f?.handoff ?? null]
  );
  if (f?.source) {
    await saveVersion(c, toId, 'draft', {
      source: f.source,
      queries: json(f.queries, {}) as Queries,
      config: storedConfig(json(f.config, {})),
      handoff: f.handoff ?? null
    }, p);
  }
}

// What saving says about a handoff missing its sections (publishing refuses).
function handoffWarning(handoff: string | null): string[] {
  const gaps = handoffGaps(handoff);
  if (!gaps.length) return [];
  return [`The handoff (HANDOFF.md) is missing ${gaps.length === HANDOFF_SECTIONS.length ? 'all its sections' : `sections: ${gaps.join('; ')}`}. Publishing needs every one. Write it from what the code does, following this template:\n\n${HANDOFF_TEMPLATE}`];
}

const cleanFolder = (f: unknown): string | null => {
  if (f === undefined || f === null || f === '') return null;
  if (typeof f !== 'string' || f.length > 80 || /[\r\n/]/.test(f)) throw badRequest('folder is one name up to 80 characters, without slashes');
  return f.trim() || null;
};

export async function updateAutomationSettings(p: Principal, keyOrId: string, input: { name?: string; key?: string; description?: string | null; folder?: string | null }) {
  const a = await loadAccessibleAutomation(p, keyOrId, 'edit');
  const props: Record<string, unknown> = {};
  if (input.name !== undefined) props.name = input.name;
  if (input.key !== undefined) props.key = input.key;
  if (input.description !== undefined) props.description = input.description || null;
  if (input.folder !== undefined) props.folder = cleanFolder(input.folder);
  if (!Object.keys(props).length) throw badRequest('send at least one of name, key, description, folder');
  const obj = (await getRegistry()).byKey.get('automations')!;
  await withTx({ principal: p, source: source(p) }, (c) => updateRecord(c, obj, p, a.id, props));
  return selectAutomation(a.id, true);
}

export async function saveDraft(p: Principal, keyOrId: string, input: DraftInput): Promise<{ automation: AutomationRow; warnings: string[] }> {
  return saveDraftFor(p, await loadAccessibleAutomation(p, keyOrId, 'edit'), input);
}

async function saveDraftFor(p: Principal, a: AutomationRow, input: DraftInput): Promise<{ automation: AutomationRow; warnings: string[] }> {
  if (input.source !== undefined && input.edits !== undefined) throw badRequest('send either source or edits, not both');
  if (input.handoff !== undefined && input.handoff_edits !== undefined) throw badRequest('send either handoff or handoff_edits, not both');
  let src = a.draft_source;
  if (input.source !== undefined) src = input.source;
  else if (input.edits !== undefined) {
    if (!a.draft_source) throw badRequest('the draft has no code yet; send the whole module as source');
    src = applyEdits(a.draft_source, input.edits);
  }
  let handoff = a.draft_handoff;
  if (input.handoff !== undefined) handoff = input.handoff;
  else if (input.handoff_edits !== undefined) {
    if (!a.draft_handoff) throw badRequest('the draft has no handoff yet; send the whole handoff');
    handoff = applyEdits(a.draft_handoff, input.handoff_edits);
  }
  const reg = await getRegistry();
  const queries = input.queries !== undefined ? parseQueries(input.queries) : a.draft_queries;
  const config = input.config !== undefined ? parseConfig(reg, input.config) : a.draft_config;
  if (input.source === undefined && input.edits === undefined && input.queries === undefined && input.config === undefined
      && input.handoff === undefined && input.handoff_edits === undefined) {
    throw badRequest('send source or edits, queries, config, or handoff');
  }
  await withTx({ principal: p, source: source(p) }, async (c) => {
    await checkDraftParts(c, { source: src, queries, handoff, config }, 'the draft');
    await c.query(
      'update crm.pc_0065 set draft_source = $2, draft_queries = $3, draft_config = $4, draft_handoff = $5 where pc_0065_id = $1',
      [a.id, src, JSON.stringify(queries), JSON.stringify(config), handoff]
    );
    if (src) await saveVersion(c, a.id, 'draft', { source: src, queries, config, handoff }, p);
  });
  const warnings: string[] = [];
  const codeChanged = src !== a.draft_source || JSON.stringify(config) !== JSON.stringify(a.draft_config) || JSON.stringify(queries) !== JSON.stringify(a.draft_queries);
  if (codeChanged && handoff === a.draft_handoff) {
    warnings.push('The code or settings changed but the handoff did not. Update the handoff (what it does, reads and writes, edge cases, and a change log line) so the next person or AI understands this version.');
  }
  warnings.push(...handoffWarning(handoff));
  if (src && !src.includes('step(')) warnings.push('No step() calls found: wrap each unit of work (and every write) in step(\'Name\', async () => ...) so it shows in the flowchart and history, and is not repeated after a delay or retry.');
  return { automation: await selectAutomation(a.id, true), warnings };
}

export async function revertDraft(p: Principal, keyOrId: string) {
  const a = await loadAccessibleAutomation(p, keyOrId, 'edit');
  if (!a.source) throw badRequest('this automation has never been published, so there is nothing to go back to');
  await withTx({ principal: p, source: source(p) }, async (c) => {
    await c.query('update crm.pc_0065 set draft_source = source, draft_queries = queries, draft_config = config, draft_handoff = handoff where pc_0065_id = $1', [a.id]);
    await saveVersion(c, a.id, 'draft', { source: a.source!, queries: a.queries, config: a.published_config!, handoff: a.handoff }, p);
  });
  return selectAutomation(a.id, true);
}

export async function restoreVersion(p: Principal, keyOrId: string, versionId: string) {
  const a = await loadAccessibleAutomation(p, keyOrId, 'edit');
  const v = await getVersionFor(await loadAccessibleAutomation(p, a.id, 'read', true), versionId);
  return saveDraftFor(p, a, { source: v.source, queries: v.queries, config: v.config, handoff: v.handoff });
}

// ---- publish and turn on ------------------------------------------------------------

// New scopes compared with the published version, for the publish summary.
export function addedScopes(a: AutomationRow): string[] {
  const before = new Set(a.published_config?.scopes ?? []);
  return a.draft_config.scopes.filter((s) => !before.has(s));
}

export async function publishAutomation(p: Principal, keyOrId: string) {
  const a = await loadAccessibleAutomation(p, keyOrId, 'edit');
  if (!a.draft_source?.trim()) throw badRequest('the draft has no code to publish');
  compileAutomation(a.draft_source);
  // a package's draft was never saved through here
  checkSandboxAutomation(await getRegistry(), a.draft_source, a.draft_config.scopes);
  await requireRecordTriggers(p, a.draft_config);
  const scopes = a.draft_config.scopes.map(parseScope);
  for (const t of a.draft_config.triggers) {
    if (t.type === 'webhook' && !a.draft_config.scopes.includes(`webhook_source:${t.source}`)) {
      throw badRequest(`the webhook trigger on source "${t.source}" needs the scope "webhook_source:${t.source}"`);
    }
  }
  const gaps = handoffGaps(a.draft_handoff);
  if (gaps.length) {
    throw badRequest(`the handoff needs these sections before publishing: ${gaps.join('; ')}. Save it with save_automation_draft handoff, following this template:\n\n${HANDOFF_TEMPLATE}`, { code: 'handoff_incomplete' });
  }
  await requireCoverage(p, scopes, 'publish this automation');
  // once it can send as other people, every publish needs a Super Admin
  if (a.published_config && sendsAsOthers(a.published_config.scopes.map(parseScope)) && !isSuperAdmin(p)) {
    throw badRequest('this automation can send email as other people, so only a Super Admin can publish changes to it');
  }
  const added = addedScopes(a);
  await withTx({ principal: p, source: source(p) }, async (c) => {
    // the draft that was checked, also when someone saves another meanwhile
    await c.query(
      `update crm.pc_0065 set source = $2, queries = $3, config = $4, handoff = $5,
         status = '{published}', published_at = now() where pc_0065_id = $1`,
      [a.id, a.draft_source, JSON.stringify(a.draft_queries), JSON.stringify(a.draft_config), a.draft_handoff]
    );
    await saveVersion(c, a.id, 'published', { source: a.draft_source!, queries: a.draft_queries, config: a.draft_config, handoff: a.draft_handoff }, p);
  });
  const { syncTriggers } = await import('./engine.js');
  await syncTriggers();
  return { automation: await selectAutomation(a.id, true), scopes_added: added };
}

export async function setAutomationState(p: Principal, keyOrId: string, on: boolean) {
  const a = await loadAccessibleAutomation(p, keyOrId, 'edit');
  if (on) {
    if (!a.source || !a.published_config) throw badRequest('publish the automation before turning it on');
    checkSandboxAutomation(await getRegistry(), a.source, a.published_config.scopes);
    await requireRecordTriggers(p, a.published_config);
    await requireCoverage(p, a.published_config.scopes.map(parseScope), 'turn this automation on');
  }
  await withTx({ principal: p, source: source(p) }, (c) =>
    c.query(`update crm.pc_0065 set state = $2, paused_reason = null where pc_0065_id = $1`, [a.id, on ? '{on}' : '{off}']));
  const { syncTriggers } = await import('./engine.js');
  await syncTriggers();
  return selectAutomation(a.id, true);
}

// ---- archive ------------------------------------------------------------------------

// Archiving (the MCP's archive_automation). In the CRM, archiving an
// automation's record already stops it: only active records have live
// triggers (engine.ts liveAutomations) and only their runs are picked up
// (claim), so nothing starts and waiting runs do not wake. What the CRM
// leaves alone is the state: restored, an automation that was on runs again
// at once, and its overdue waiting runs with it. So this turns it off first:
// restored, it stays off until someone turns it on. Waiting and queued runs
// are kept, as the CRM keeps them; they wake only after a restore and On.
export async function archiveAutomation(p: Principal, keyOrId: string) {
  const a = await loadAccessibleAutomation(p, keyOrId, 'delete');
  const { rows } = await pool.query<{ n: number }>(
    `select count(*)::int as n from auth.automation_runs where automation_id = $1 and status in ('queued', 'waiting')`, [a.id]
  );
  await withTx({ principal: p, source: source(p) }, async (c) => {
    if (a.state !== 'off') await c.query(`update crm.pc_0065 set state = '{off}', paused_reason = null where pc_0065_id = $1`, [a.id]);
    await c.query('select meta.set_record_status($1, $2, $3)', ['pc_0065', [a.id], 'archived']);
  });
  const { syncTriggers } = await import('./engine.js');
  await syncTriggers();
  return { automation: a, was: a.state, waiting_runs: rows[0]?.n ?? 0 };
}

// ---- output -------------------------------------------------------------------------

export function flowchart(source: string | null, config: AutomationConfig): string {
  return mermaid(config.triggers.map(describeTrigger), source ? flowOf(source) : []);
}

export function automationSummary(a: AutomationRow) {
  const cfg = a.published_config ?? a.draft_config;
  return {
    id: a.id,
    key: a.key,
    name: a.name,
    description: a.description,
    folder: a.folder,
    status: a.status,
    state: a.state,
    paused_reason: a.paused_reason,
    triggers: cfg.triggers.map(describeTrigger),
    scopes: cfg.scopes,
    callable_from_views: cfg.callable.from_views,
    has_unpublished_changes: a.status === 'published' && (a.draft_source !== a.source || JSON.stringify(a.draft_config) !== JSON.stringify(a.published_config)
      || JSON.stringify(a.draft_queries) !== JSON.stringify(a.queries) || a.draft_handoff !== a.handoff),
    published_at: a.published_at,
    url: automationUrl(a.id)
  };
}

export function automationOut(a: AutomationRow, withCode = true) {
  const base = { ...automationSummary(a), draft_triggers: a.draft_config.triggers.map(describeTrigger), scopes_added_by_draft: addedScopes(a) };
  if (!withCode) return base;
  return {
    ...base,
    handoff: a.draft_handoff,
    published_handoff: a.handoff,
    config: a.draft_config,
    published_config: a.published_config,
    source: a.draft_source,
    published_source: a.source,
    queries: a.draft_queries,
    published_queries: a.queries,
    flowchart: flowchart(a.draft_source, a.draft_config),
    flow: a.draft_source ? flowOf(a.draft_source) : [],
    published_flow: a.source ? flowOf(a.source) : [],
    published_triggers: a.published_config ? a.published_config.triggers.map(describeTrigger) : []
  };
}

export const scopeList = (c: AutomationConfig) => c.scopes.map((s) => scopeText(parseScope(s)));
