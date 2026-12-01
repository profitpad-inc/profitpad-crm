import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { randomBytes } from 'node:crypto';
import { pool, withTx, type TxContext } from './db.js';
import { badRequest, notFound } from './errors.js';
import { approveFields, canApprove, requestFields } from './approval.js';
import type { Principal } from './auth.js';
import { checkUrl, KEY_RE } from './integrations.js';
import { open, seal, secretBoxReady } from './secret-box.js';
import { checkQueriesOn, checkViewOn, parseQueries } from './views.js';
import { getRegistry, type Registry } from './registry.js';
import { compileAutomation } from './automations/compile.js';
import { parseConfig as parseAutomationConfig } from './automations/model.js';
import { checkTemplate, parseSources, sourcesText, TEMPLATE_OBJECTS } from './templates.js';
import { ICON_NAMES } from './icons.js';
import { HOTBAR_MAX } from './routes/ui.js';

// Packages (migration 0091): a niche's setup kept as a manifest in
// api/packages/<name>/manifest.json and installed into a tenant in one
// transaction, through the same meta.* functions as every other schema change.
//
// Installing only adds. Anything already there (an object, a property, a
// choice, a label, a starter record with the same name) is left exactly as
// the tenant has it and reported as "exists"; a property that exists with a
// different type is a conflict, and nothing is installed until it is
// resolved. Every item is recorded in meta.package_items, created or found,
// so a later upgrade knows what the package owns.

const PACKAGES_DIR = fileURLToPath(new URL('../packages/', import.meta.url));
const NAME_RE = /^[a-z][a-z0-9_]{0,62}$/;

export interface OptionSpec {
  api_value: string;
  label: string;
  description?: string;
  // parent_values, is_closed, is_won, probability, color (meta.set_option_details)
  details?: Record<string, unknown>;
}

export interface Manifest {
  name: string;
  label: string;
  version: string;
  description?: string;
  objects?: { api_name: string; label_singular: string; label_plural: string; description?: string; icon?: string }[];
  properties?: {
    object: string;
    api_name: string;
    label: string;
    type: string;
    description?: string;
    options?: Record<string, unknown>;
    dropdown_options?: OptionSpec[];
    calc_sql?: string;
    calc_output_type?: string;
  }[];
  // choices added to dropdowns that already exist (a deal pipeline, its stages, currencies)
  options?: (OptionSpec & { object: string; property: string })[];
  // choices of a dropdown that apply to every parent value (parent_values empty)
  // get scoped to one parent value, so they stop showing under the new ones:
  // the sales pipeline's stages before a defense pipeline is added
  scope_existing_options?: { object: string; property: string; parent_value: string; note?: string }[];
  association_labels?: {
    from: string;
    to: string;
    label: string;
    inverse_label?: string;
    is_symmetric?: boolean;
    max_to_per_from?: number;
    max_from_per_to?: number;
  }[];
  // shared option lists (migration 0097): dropdowns that keep the same choices,
  // matched on api_name. Linking merges choices; a dropdown already on another
  // list is a conflict.
  option_lists?: { api_name: string; label: string; description?: string; dropdowns: { object: string; property: string }[] }[];
  // starter records, matched on name: a record with the same name is left alone
  records?: { object: string; values: Record<string, unknown> & { name: string } }[];
  // custom views, from views/<slug>.tsx and views/<slug>.queries.json; installed
  // as drafts (an admin publishes them), matched on slug. {{code:<object>}} and
  // {{id:<object>}} in either file become the object's code and id column
  // ('pc_2012', pc_2012_id), since custom objects get their codes at install.
  views?: { slug: string; name: string; icon?: string; description?: string; audience?: 'admins' | 'everyone' }[];
  // publish the views when installing: new ones go in published, and the
  // package's own views still waiting as never-published drafts get published
  publish_views?: boolean;
  // automations (docs/automations.md), from automations/<key>.ts (the code),
  // automations/<key>.json ({config, queries}) and automations/<key>.md (the
  // handoff), matched on key. Always installed as drafts that are off: a
  // person whose access covers their scopes publishes and turns them on.
  automations?: { key: string; name: string; description?: string; folder?: string }[];
  // the default sidebar menu (what everyone without a group or own menu sees),
  // set the first time the package installs; later installs keep the tenant's
  // menu. A custom_view or object this CRM does not have is left out. bottom is
  // the whole mobile hotbar (Search is added after it): menu or home first, then
  // links and sections, at most HOTBAR_MAX items in all.
  nav?: { items: NavSpec[]; bottom?: NavSpec[] };
  // values the installer asks for (all optional): the CLI prompts for each,
  // the API takes them as "settings". {{setting:<key>}} in an integration's url
  // becomes the value; a url setting is an https address without its final /.
  settings?: SettingSpec[];
  // view integrations (migration 0111), matched on key: one that exists is
  // left alone. Created only when every setting its url uses was given;
  // otherwise skipped, and a later install with the setting creates it. With
  // secret_header, the install makes one random secret for all of the
  // package's integrations (the one already stored, when some exist) and
  // shows a new one once, for the other end (an n8n workflow) to check.
  integrations?: IntegrationSpec[];
  // document templates (quote PDFs and pages), from templates/<file>.liquid and
  // templates/<file>.queries.json, with {{code:...}} and {{id:...}} filled as in
  // views. Matched on name: one that exists is left alone. Installed published;
  // default makes it its object's default template, only when the install
  // creates it (a tenant that picked another default later keeps it).
  document_templates?: TemplateSpec[];
}

export interface TemplateSpec {
  file: string;
  name: string;
  object?: string;
  description?: string;
  page_size?: 'letter' | 'legal' | 'a4';
  orientation?: 'portrait' | 'landscape';
  page_margin?: string;
  default?: boolean;
}

export interface SettingSpec {
  key: string;
  label: string;
  description?: string;
  type?: 'url' | 'text';
  example?: string;
}

export interface IntegrationSpec {
  key: string;
  label: string;
  url: string;
  description?: string;
  audience?: 'admins' | 'everyone';
  secret_header?: string;
  data_example?: unknown;
}

export type NavSpec =
  | { type: 'home' | 'divider' | 'menu' }
  | { type: 'object'; object: string; label?: string }
  | { type: 'custom_view'; slug: string; label?: string }
  | { type: 'card_scanner'; label?: string }
  | { type: 'section'; label: string; icon?: string; items: NavSpec[] };

// skip: left out because a setting it needs was not given
export type StepAction = 'create' | 'exists' | 'conflict' | 'update' | 'skip';
export interface Step {
  kind: 'object' | 'property' | 'option' | 'option_scope' | 'association_label' | 'record' | 'view' | 'option_list' | 'option_list_link' | 'nav' | 'integration' | 'document_template' | 'automation';
  target: string;
  action: StepAction;
  detail?: string;
}

export interface InstallResult {
  package: string;
  version: string;
  dry_run: boolean;
  installed: boolean;
  previous_version: string | null;
  counts: Record<StepAction, number>;
  steps: Step[];
  // a secret this install made for its integrations: shown here once, never
  // again (the CRM keeps it sealed). Put it in the other end's check.
  secret?: { header: string; value: string; integrations: string[] };
}

// ---- manifests --------------------------------------------------------------------

export async function listPackages(): Promise<{ name: string; label: string; version: string; description: string | null; installed_version: string | null }[]> {
  let dirs: string[] = [];
  try {
    dirs = (await readdir(PACKAGES_DIR, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
  const { rows } = await pool.query('select name, version from meta.packages');
  const installed = new Map(rows.map((r) => [r.name as string, r.version as string]));
  const out = [];
  for (const d of dirs.sort()) {
    try {
      const m = await loadManifest(d);
      out.push({ name: m.name, label: m.label, version: m.version, description: m.description ?? null, installed_version: installed.get(m.name) ?? null });
    } catch {
      // a folder without a valid manifest is not a package
    }
  }
  return out;
}

export async function loadManifest(name: string): Promise<Manifest> {
  if (!NAME_RE.test(name)) throw badRequest('a package name is lowercase letters, digits and underscores');
  let raw: string;
  try {
    raw = await readFile(`${PACKAGES_DIR}${name}/manifest.json`, 'utf8');
  } catch {
    throw notFound(`no package "${name}"`);
  }
  let m: Manifest;
  try {
    m = JSON.parse(raw);
  } catch (err) {
    throw badRequest(`package "${name}": manifest.json is not valid JSON (${(err as Error).message})`);
  }
  checkManifest(name, m);
  return m;
}

export function checkManifest(name: string, m: Manifest): void {
  const fail = (msg: string): never => { throw badRequest(`package "${name}": ${msg}`); };
  if (!m || typeof m !== 'object') fail('the manifest must be an object');
  if (m.name !== name) fail(`the manifest's name is "${m.name}", not "${name}"`);
  if (!m.label || !m.version) fail('the manifest needs a label and a version');
  const seen = new Set<string>();
  const once = (key: string) => {
    if (seen.has(key)) fail(`${key} is listed twice`);
    seen.add(key);
  };
  for (const o of m.objects ?? []) {
    if (!o.api_name || !o.label_singular || !o.label_plural) fail('every object needs api_name, label_singular and label_plural');
    once(`object ${o.api_name}`);
    if (o.icon !== undefined && !ICON_NAMES.has(o.icon)) fail(`object ${o.api_name}: "${o.icon}" is not a Lucide icon name`);
  }
  for (const p of m.properties ?? []) {
    if (!p.object || !p.api_name || !p.label || !p.type) fail('every property needs object, api_name, label and type');
    once(`property ${p.object}.${p.api_name}`);
    if (p.type === 'calculation' && (!p.calc_sql || !p.calc_output_type)) fail(`${p.object}.${p.api_name} is a calculation without calc_sql and calc_output_type`);
    if (p.dropdown_options && p.type !== 'dropdown') fail(`${p.object}.${p.api_name} has dropdown_options but is a ${p.type}`);
    // keeping such a list current alters the users table while a new user is being inserted, which Postgres refuses
    if (p.object === 'users' && p.options?.auto_append_users) fail(`users.${p.api_name}: a dropdown of users cannot be on users itself (adding a user would fail); put it on teams or another object`);
  }
  for (const o of m.options ?? []) {
    if (!o.object || !o.property || !o.api_value || !o.label) fail('every option needs object, property, api_value and label');
    once(`option ${o.object}.${o.property}.${o.api_value}`);
  }
  for (const l of m.option_lists ?? []) {
    if (!l.api_name || !NAME_RE.test(l.api_name) || !l.label) fail('every option list needs an api_name (lowercase letters, digits, underscores) and a label');
    once(`option list ${l.api_name}`);
    if (!Array.isArray(l.dropdowns) || !l.dropdowns.length) fail(`option list ${l.api_name} needs dropdowns`);
    for (const d of l.dropdowns) {
      if (!d?.object || !d?.property) fail(`option list ${l.api_name}: every dropdown needs object and property`);
      once(`dropdown ${d.object}.${d.property} in an option list`);
      const own = (m.properties ?? []).find((p) => p.object === d.object && p.api_name === d.property);
      if (own && own.type !== 'dropdown') fail(`option list ${l.api_name}: ${d.object}.${d.property} is a ${own.type}, not a dropdown`);
      if (own?.options?.auto_append_users) fail(`option list ${l.api_name}: ${d.object}.${d.property} fills its choices with users`);
    }
  }
  for (const r of m.records ?? []) {
    if (!r.object || !r.values?.name) fail('every starter record needs an object and a name');
    once(`record ${r.object} ${r.values.name}`);
  }
  for (const v of m.views ?? []) {
    if (v.icon && !ICON_NAMES.has(v.icon)) fail(`view ${v.slug}: "${v.icon}" is not a Lucide icon name`);
    if (!v.slug || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(v.slug) || !v.name) fail('every view needs a slug (lowercase letters, digits, dashes) and a name');
    once(`view ${v.slug}`);
  }
  for (const a of m.automations ?? []) {
    if (!a.key || !/^[a-z0-9](?:[a-z0-9-]{1,58}[a-z0-9])$/.test(a.key) || !a.name) fail('every automation needs a key (lowercase letters, digits, dashes) and a name');
    once(`automation ${a.key}`);
  }
  const settingKeys = new Set<string>();
  for (const s of m.settings ?? []) {
    if (!s?.key || !NAME_RE.test(s.key) || !s.label) fail('every setting needs a key (lowercase letters, digits, underscores) and a label');
    once(`setting ${s.key}`);
    if (s.type !== undefined && s.type !== 'url' && s.type !== 'text') fail(`setting ${s.key}: type must be url or text`);
    settingKeys.add(s.key);
  }
  for (const i of m.integrations ?? []) {
    if (!i?.key || !KEY_RE.test(i.key)) fail('every integration needs a key: 2 to 40 lowercase letters, digits, - and _, starting with a letter');
    once(`integration ${i.key}`);
    if (!i.label || i.label.length > 100) fail(`integration ${i.key} needs a label (up to 100 characters)`);
    if (typeof i.url !== 'string' || !i.url) fail(`integration ${i.key} needs a url`);
    for (const k of settingsIn(i.url)) if (!settingKeys.has(k)) fail(`integration ${i.key}: its url uses {{setting:${k}}}, which is not in settings`);
    if (i.audience !== undefined && i.audience !== 'admins' && i.audience !== 'everyone') fail(`integration ${i.key}: audience must be admins or everyone`);
    if (i.secret_header !== undefined && !/^[A-Za-z0-9-]{1,64}$/.test(i.secret_header)) fail(`integration ${i.key}: secret_header must be a header name like X-Webhook-Secret`);
  }
  const defaults = new Set<string>();
  for (const t of m.document_templates ?? []) {
    if (!t?.file || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(t.file)) fail('every document template needs a file (lowercase letters, digits, dashes)');
    if (!t.name || t.name.length > 200) fail(`document template ${t.file} needs a name (up to 200 characters)`);
    once(`document template ${t.name.toLowerCase()}`);
    const object = t.object ?? 'quotes';
    if (!(TEMPLATE_OBJECTS as readonly string[]).includes(object)) fail(`document template ${t.file}: templates can be made for ${TEMPLATE_OBJECTS.join(', ')}`);
    if (t.page_size !== undefined && !['letter', 'legal', 'a4'].includes(t.page_size)) fail(`document template ${t.file}: page_size must be letter, legal or a4`);
    if (t.orientation !== undefined && !['portrait', 'landscape'].includes(t.orientation)) fail(`document template ${t.file}: orientation must be portrait or landscape`);
    if (t.default) {
      if (defaults.has(object)) fail(`only one document template can be the default for ${object}`);
      defaults.add(object);
    }
  }
  const headers = new Set((m.integrations ?? []).map((i) => i.secret_header).filter(Boolean));
  if (headers.size > 1) fail('the integrations share one secret, so they must use the same secret_header');
  if (m.nav !== undefined) {
    if (!m.nav || !Array.isArray(m.nav.items)) fail('nav needs items');
    checkNav(m.nav.items, fail, 0);
    if (m.nav.bottom !== undefined) {
      const b = m.nav.bottom;
      if (!Array.isArray(b) || b.length > HOTBAR_MAX) fail(`nav.bottom must be a list of at most ${HOTBAR_MAX} items`);
      const lead = (it: NavSpec | undefined) => it?.type === 'menu' || it?.type === 'home';
      if (!lead(b[0])) fail('nav.bottom must start with menu or home');
      if (b.slice(1).some(lead)) fail('menu and home can only be the first nav.bottom item');
      if (b.some((it) => it.type === 'divider')) fail('nav.bottom cannot hold dividers (sections in it can)');
      checkNav(b.slice(1), fail, 0);
    }
  }
}

// the same rules as the menu editor (validateNav in routes/ui.ts): one level of sections, labels of 1 to 63 characters
function checkNav(items: NavSpec[], fail: (msg: string) => never, depth: number): void {
  if (items.length > 100) fail('a nav list takes at most 100 items');
  for (const it of items) {
    const label = (it as { label?: unknown }).label;
    if (label !== undefined && (typeof label !== 'string' || label.length < 1 || label.length > 63)) fail('nav labels must be 1 to 63 characters');
    switch (it?.type) {
      case 'home': case 'divider': case 'card_scanner': break;
      case 'object': if (!it.object) fail('a nav object item needs object'); break;
      case 'custom_view': if (!it.slug) fail('a nav custom_view item needs slug'); break;
      case 'section':
        if (depth > 0) fail('nav sections cannot be nested');
        if (!it.label) fail('nav sections need a label');
        if (it.icon !== undefined && !ICON_NAMES.has(it.icon)) fail(`nav section "${it.label}" icon "${it.icon}" is not a Lucide icon name`);
        if (!Array.isArray(it.items)) fail(`nav section "${it.label}" needs items`);
        checkNav(it.items, fail, depth + 1);
        break;
      default: fail(`unknown nav item type "${String((it as { type?: unknown })?.type)}"`);
    }
  }
}

// ---- settings ---------------------------------------------------------------------

const SETTING_RE = /\{\{setting:([a-z][a-z0-9_]{0,62})\}\}/g;

// The setting keys a text uses, in order, once each.
export function settingsIn(text: string): string[] {
  return [...new Set([...text.matchAll(SETTING_RE)].map((x) => x[1]))];
}

// The values given for an install, checked against the manifest's settings:
// unknown keys are refused, blank ones dropped, url ones must be https
// addresses and lose their final /.
export function readSettings(m: Manifest, given: Record<string, unknown> | undefined): Record<string, string> {
  const specs = new Map((m.settings ?? []).map((s) => [s.key, s]));
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(given ?? {})) {
    const spec = specs.get(key);
    if (!spec) throw badRequest(`package "${m.name}" has no setting "${key}"${specs.size ? ` (settings: ${[...specs.keys()].join(', ')})` : ''}`);
    if (raw === null || raw === undefined) continue;
    if (typeof raw !== 'string') throw badRequest(`setting ${key} must be text`);
    let value = raw.trim();
    if (!value) continue;
    if (spec.type === 'url') {
      value = value.replace(/\/+$/, '');
      try {
        checkUrl(value);
      } catch (err) {
        throw badRequest(`${spec.label}: ${(err as Error).message.replace(/^url /, 'the address ')}`);
      }
    }
    if (value.length > 1000) throw badRequest(`setting ${key} is too long`);
    out[key] = value;
  }
  return out;
}

// text with its {{setting:...}} filled, or null when a setting it uses was not given
export function fillSettings(text: string, settings: Record<string, string>): string | null {
  if (settingsIn(text).some((k) => !(k in settings))) return null;
  return text.replace(SETTING_RE, (_, k: string) => settings[k]);
}

// A package view's code and queries, from api/packages/<name>/views/.
export async function loadViewFiles(name: string, slug: string): Promise<{ source: string; queries: unknown }> {
  const dir = `${PACKAGES_DIR}${name}/views/`;
  let source: string;
  try {
    source = await readFile(`${dir}${slug}.tsx`, 'utf8');
  } catch {
    throw badRequest(`package "${name}": views/${slug}.tsx is missing`);
  }
  let queries: unknown = {};
  try {
    queries = JSON.parse(await readFile(`${dir}${slug}.queries.json`, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw badRequest(`package "${name}": views/${slug}.queries.json: ${(err as Error).message}`);
  }
  return { source, queries };
}

export async function loadTemplateFiles(name: string, file: string): Promise<{ source: string; queries: unknown }> {
  const dir = `${PACKAGES_DIR}${name}/templates/`;
  let source: string;
  try {
    source = await readFile(`${dir}${file}.liquid`, 'utf8');
  } catch {
    throw badRequest(`package "${name}": templates/${file}.liquid is missing`);
  }
  let queries: unknown = {};
  try {
    queries = JSON.parse(await readFile(`${dir}${file}.queries.json`, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw badRequest(`package "${name}": templates/${file}.queries.json: ${(err as Error).message}`);
  }
  return { source, queries };
}

// ---- install ----------------------------------------------------------------------

interface Ctx {
  c: pg.PoolClient;
  steps: Step[];
  items: { kind: Step['kind']; object_type_id: string; item_key: string; created: boolean }[];
  dryRun: boolean;
  // objects the manifest creates, before they exist (dry runs)
  planned: Map<string, string>;
  // the install's settings (readSettings), and who runs it: an admin signed in
  // to the CRM approves the integrations it creates; anyone else leaves them off
  settings: Record<string, string>;
  principal?: Principal;
  actor: string;
  // read before the transaction starts (installPackage): the registry loads on other connections, which
  // would wait forever on a table this install has already altered (users, when it adds a property to them)
  registry?: Registry;
  secret?: InstallResult['secret'];
}

async function objectCode(ctx: Ctx, api: string): Promise<string | null> {
  const { rows } = await ctx.c.query(
    `select object_type_id from meta.pc_0001 where lower(api_name) = lower($1) and record_status = 'active' and schema_name = 'crm'`, [api]);
  return rows[0]?.object_type_id ?? ctx.planned.get(api.toLowerCase()) ?? null;
}

async function requireObject(ctx: Ctx, api: string): Promise<string> {
  const code = await objectCode(ctx, api);
  if (!code) throw badRequest(`the package refers to object "${api}", which this CRM does not have and the package does not create`);
  return code;
}

const isPlanned = (code: string) => code.startsWith('new:');

async function findProperty(ctx: Ctx, code: string, api: string): Promise<{ pc_0002_id: string; type: string; options: Record<string, unknown> } | null> {
  if (isPlanned(code)) return null;
  const { rows } = await ctx.c.query(
    `select pc_0002_id, type, options from meta.pc_0002 where object_type_id = $1 and lower(api_name) = lower($2) and record_status = 'active'`, [code, api]);
  return rows[0] ?? null;
}

async function addOption(ctx: Ctx, objApi: string, code: string, propApi: string, propId: string | null, o: OptionSpec): Promise<void> {
  const target = `${objApi}.${propApi} = ${o.api_value} (${o.label})`;
  if (propId) {
    const { rows } = await ctx.c.query(
      `select api_value, label from meta.pc_0003 where property_id = $1 and (api_value = $2 or lower(label) = lower($3))`, [propId, o.api_value, o.label]);
    const same = rows.find((r) => r.api_value === o.api_value);
    if (same) {
      ctx.steps.push({ kind: 'option', target, action: 'exists', ...(same.label !== o.label ? { detail: `kept the tenant's label "${same.label}"` } : {}) });
      ctx.items.push({ kind: 'option', object_type_id: code, item_key: `${propApi}:${o.api_value}`, created: false });
      return;
    }
    if (rows[0]) {
      ctx.steps.push({ kind: 'option', target, action: 'conflict', detail: `the label "${o.label}" is already used by the choice "${rows[0].api_value}"` });
      return;
    }
  }
  ctx.steps.push({ kind: 'option', target, action: 'create' });
  ctx.items.push({ kind: 'option', object_type_id: code, item_key: `${propApi}:${o.api_value}`, created: true });
  if (ctx.dryRun) return;
  await ctx.c.query('select meta.add_option($1, $2, $3, $4, null, $5)', [code, propApi, o.api_value, o.label, o.description ?? null]);
  if (o.details && Object.keys(o.details).length) {
    await ctx.c.query('select meta.set_option_details($1, $2, $3, $4)', [code, propApi, o.api_value, JSON.stringify(o.details)]);
  }
}

async function runManifest(ctx: Ctx, m: Manifest): Promise<void> {
  for (const o of m.objects ?? []) {
    const code = await objectCode(ctx, o.api_name);
    if (code) {
      ctx.steps.push({ kind: 'object', target: o.api_name, action: 'exists' });
      ctx.items.push({ kind: 'object', object_type_id: code, item_key: o.api_name, created: false });
      // an object made before icons existed gets the package's; one already chosen stays
      if (o.icon && !ctx.dryRun) {
        await ctx.c.query('select meta.set_object_icon(object_type_id, $2) from meta.pc_0001 where object_type_id = $1 and icon is null', [code, o.icon]);
      }
      continue;
    }
    ctx.steps.push({ kind: 'object', target: o.api_name, action: 'create', detail: `${o.label_singular} / ${o.label_plural}` });
    let newCode = `new:${o.api_name}`;
    if (!ctx.dryRun) {
      const { rows } = await ctx.c.query('select meta.create_object($1, $2, $3, $4) as code', [o.api_name, o.label_singular, o.label_plural, o.description ?? null]);
      newCode = rows[0].code;
      if (o.icon) await ctx.c.query('select meta.set_object_icon($1, $2)', [newCode, o.icon]);
    } else {
      ctx.planned.set(o.api_name.toLowerCase(), newCode);
    }
    ctx.items.push({ kind: 'object', object_type_id: newCode, item_key: o.api_name, created: true });
  }

  for (const p of m.properties ?? []) {
    const code = await requireObject(ctx, p.object);
    const target = `${p.object}.${p.api_name}`;
    const found = await findProperty(ctx, code, p.api_name);
    if (found) {
      if (found.type !== p.type) {
        ctx.steps.push({ kind: 'property', target, action: 'conflict', detail: `exists as a ${found.type}, the package needs a ${p.type}` });
        continue;
      }
      ctx.steps.push({ kind: 'property', target, action: 'exists' });
      ctx.items.push({ kind: 'property', object_type_id: code, item_key: p.api_name, created: false });
      // a dropdown the tenant already has still gets the package's missing choices
      for (const o of p.dropdown_options ?? []) await addOption(ctx, p.object, code, p.api_name, found.pc_0002_id, o);
      continue;
    }
    ctx.steps.push({ kind: 'property', target, action: 'create', detail: `${p.label} (${p.type === 'calculation' ? `calculation, ${p.calc_output_type}` : p.type})` });
    ctx.items.push({ kind: 'property', object_type_id: code, item_key: p.api_name, created: true });
    if (ctx.dryRun) continue;
    const opts = (p.dropdown_options ?? []).map((o) => ({ api_value: o.api_value, label: o.label, ...(o.description ? { description: o.description } : {}) }));
    await ctx.c.query(
      `select meta.create_property(p_object => $1, p_api_name => $2, p_label => $3, p_type => $4, p_options => $5,
         p_description => $6, p_dropdown_options => $7, p_calc_sql => $8, p_calc_output_type => $9)`,
      [code, p.api_name, p.label, p.type, JSON.stringify(p.options ?? {}), p.description ?? null, JSON.stringify(opts), p.calc_sql ?? null, p.calc_output_type ?? null]
    );
    for (const o of p.dropdown_options ?? []) {
      ctx.items.push({ kind: 'option', object_type_id: code, item_key: `${p.api_name}:${o.api_value}`, created: true });
      if (o.details && Object.keys(o.details).length) {
        await ctx.c.query('select meta.set_option_details($1, $2, $3, $4)', [code, p.api_name, o.api_value, JSON.stringify(o.details)]);
      }
    }
  }

  // scope first, so the new choices (which name their own parents) are not caught
  for (const s of m.scope_existing_options ?? []) {
    const code = await requireObject(ctx, s.object);
    const prop = await findProperty(ctx, code, s.property);
    if (!prop) throw badRequest(`the package scopes ${s.object}.${s.property}, which this CRM does not have`);
    const { rows } = await ctx.c.query(
      `select api_value, label from meta.pc_0003 where property_id = $1 and record_status = 'active' and cardinality(coalesce(parent_values, '{}')) = 0 order by display_order`,
      [prop.pc_0002_id]);
    if (!rows.length) {
      ctx.steps.push({ kind: 'option_scope', target: `${s.object}.${s.property}`, action: 'exists', detail: 'every choice already names its parents' });
      continue;
    }
    ctx.steps.push({
      kind: 'option_scope', target: `${s.object}.${s.property}`, action: 'update',
      detail: `${rows.map((r) => r.label).join(', ')} will belong to "${s.parent_value}" only${s.note ? ` (${s.note})` : ''}`
    });
    for (const r of rows) {
      ctx.items.push({ kind: 'option_scope', object_type_id: code, item_key: `${s.property}:${r.api_value}`, created: true });
      if (!ctx.dryRun) {
        await ctx.c.query('select meta.set_option_details($1, $2, $3, $4)', [code, s.property, r.api_value, JSON.stringify({ parent_values: [s.parent_value] })]);
      }
    }
  }

  for (const o of m.options ?? []) {
    const code = await requireObject(ctx, o.object);
    const prop = await findProperty(ctx, code, o.property);
    if (!prop && !ctx.items.some((i) => i.kind === 'property' && i.object_type_id === code && i.item_key === o.property)) {
      throw badRequest(`the package adds choices to ${o.object}.${o.property}, which this CRM does not have`);
    }
    await addOption(ctx, o.object, code, o.property, prop?.pc_0002_id ?? null, o);
  }

  for (const l of m.option_lists ?? []) {
    const { rows: lists } = await ctx.c.query('select id, label from meta.option_lists where api_name = $1', [l.api_name]);
    let listId: string | null = lists[0]?.id ?? null;
    if (listId) {
      ctx.steps.push({ kind: 'option_list', target: l.api_name, action: 'exists', ...(lists[0].label !== l.label ? { detail: `kept the tenant's label "${lists[0].label}"` } : {}) });
    } else {
      ctx.steps.push({ kind: 'option_list', target: l.api_name, action: 'create', detail: l.label });
      if (!ctx.dryRun) {
        const { rows } = await ctx.c.query('select meta.create_option_list($1, $2, $3) as id', [l.api_name, l.label, l.description ?? null]);
        listId = rows[0].id;
      }
    }
    ctx.items.push({ kind: 'option_list', object_type_id: 'meta', item_key: l.api_name, created: !lists[0] });
    for (const d of l.dropdowns) {
      const code = await requireObject(ctx, d.object);
      const target = `${d.object}.${d.property} -> ${l.api_name}`;
      const prop = await findProperty(ctx, code, d.property);
      if (!prop && !ctx.items.some((i) => i.kind === 'property' && i.object_type_id === code && i.item_key === d.property)) {
        throw badRequest(`the package links ${d.object}.${d.property} to an option list, but this CRM does not have it`);
      }
      if (prop) {
        if (prop.type !== 'dropdown') {
          ctx.steps.push({ kind: 'option_list_link', target, action: 'conflict', detail: `${d.object}.${d.property} is a ${prop.type}, not a dropdown` });
          continue;
        }
        const { rows: cur } = await ctx.c.query(
          `select l.api_name from meta.option_list_members m join meta.option_lists l on l.id = m.list_id where m.property_id = $1`, [prop.pc_0002_id]);
        if (cur[0]?.api_name === l.api_name) {
          ctx.steps.push({ kind: 'option_list_link', target, action: 'exists' });
          ctx.items.push({ kind: 'option_list_link', object_type_id: code, item_key: `${d.property}:${l.api_name}`, created: false });
          continue;
        }
        if (cur[0]) {
          ctx.steps.push({ kind: 'option_list_link', target, action: 'conflict', detail: `already shares the list "${cur[0].api_name}"` });
          continue;
        }
      }
      ctx.steps.push({ kind: 'option_list_link', target, action: 'update', detail: 'choices merged with the list' });
      ctx.items.push({ kind: 'option_list_link', object_type_id: code, item_key: `${d.property}:${l.api_name}`, created: true });
      if (!ctx.dryRun) await ctx.c.query('select meta.link_option_list($1, $2, $3)', [listId, code, d.property]);
    }
  }

  for (const l of m.association_labels ?? []) {
    const from = await requireObject(ctx, l.from);
    const to = await requireObject(ctx, l.to);
    const target = `${l.from} -> ${l.to}: ${l.label}`;
    const key = `${to}:${l.label.toLowerCase()}`;
    const { rows } = isPlanned(from) || isPlanned(to) ? { rows: [] } : await ctx.c.query(
      `select 1 from meta.pc_0004 where record_status = 'active' and lower(label) = lower($3)
         and ((from_object_type = $1 and to_object_type = $2) or (from_object_type = $2 and to_object_type = $1))`, [from, to, l.label]);
    if (rows.length) {
      ctx.steps.push({ kind: 'association_label', target, action: 'exists' });
      ctx.items.push({ kind: 'association_label', object_type_id: from, item_key: key, created: false });
      continue;
    }
    ctx.steps.push({ kind: 'association_label', target, action: 'create', ...(l.inverse_label ? { detail: `inverse "${l.inverse_label}"` } : {}) });
    ctx.items.push({ kind: 'association_label', object_type_id: from, item_key: key, created: true });
    if (ctx.dryRun) continue;
    await ctx.c.query('select meta.create_association_label($1, $2, $3, $4, $5, $6, $7)', [
      from, to, l.label, l.inverse_label ?? null, l.is_symmetric ?? false, l.max_to_per_from ?? null, l.max_from_per_to ?? null
    ]);
  }

  for (const r of m.records ?? []) {
    const code = await requireObject(ctx, r.object);
    const target = `${r.object}: ${r.values.name}`;
    if (!isPlanned(code)) {
      const { rows } = await ctx.c.query(
        `select ${code}_id as id from crm.${code} where lower(name) = lower($1) and record_status = 'active' limit 1`, [r.values.name]);
      if (rows[0]) {
        ctx.steps.push({ kind: 'record', target, action: 'exists' });
        ctx.items.push({ kind: 'record', object_type_id: code, item_key: rows[0].id, created: false });
        continue;
      }
    }
    ctx.steps.push({ kind: 'record', target, action: 'create' });
    if (ctx.dryRun) {
      ctx.items.push({ kind: 'record', object_type_id: code, item_key: `new:${r.values.name}`, created: true });
      continue;
    }
    const id = await insertRecord(ctx.c, code, r.values);
    ctx.items.push({ kind: 'record', object_type_id: code, item_key: id, created: true });
  }

  for (const v of m.views ?? []) {
    const target = `${v.slug} (${v.name})`;
    const { source, queries } = await loadViewFiles(m.name, v.slug);
    const { rows } = await ctx.c.query(
      `select pc_0055_id as id, status, draft_source, draft_queries,
         exists (select 1 from meta.package_items i where i.package = $2 and i.kind = 'view' and i.item_key = pc_0055_id::text) as ours
       from crm.pc_0055 where lower(slug) = lower($1) and record_status <> 'deleted'`, [v.slug, m.name]);
    const found = rows[0];
    if (found) {
      ctx.items.push({ kind: 'view', object_type_id: 'pc_0055', item_key: found.id, created: false });
      // a draft this package installed that nobody published yet: publish what is in it
      if (m.publish_views && found.ours && !(found.status ?? []).includes('published') && found.draft_source) {
        const parsed = await checkViewOn(ctx.c, `view ${v.slug}`, found.draft_source, found.draft_queries ? JSON.parse(found.draft_queries) : {});
        ctx.steps.push({ kind: 'view', target, action: 'update', detail: `published the draft, ${Object.keys(parsed).length} queries checked` });
        if (!ctx.dryRun) {
          await ctx.c.query(
            `update crm.pc_0055 set source = draft_source, queries = draft_queries, status = '{published}', published_at = now() where pc_0055_id = $1`, [found.id]);
        }
        continue;
      }
      ctx.steps.push({ kind: 'view', target, action: 'exists', detail: 'kept as it is: update it from the view page, or archive it and install again' });
      continue;
    }
    const { source: filledSource, queries: filledQueries, unresolved } = await fillView(ctx, source, queries);
    // checked against this transaction, where the package's objects and properties already exist; a dry run
    // only plans them, so once it plans one the views' queries would fail on it and are checked when installing
    const planned = unresolved || (ctx.dryRun && ctx.steps.some((s) => (s.kind === 'object' || s.kind === 'property') && s.action === 'create'));
    const parsed = planned ? null : await checkViewOn(ctx.c, `view ${v.slug}`, filledSource, filledQueries);
    const state = m.publish_views ? 'published' : 'draft';
    ctx.steps.push({ kind: 'view', target, action: 'create', detail: parsed ? `${state}, ${Object.keys(parsed).length} queries checked` : `${state} (queries are checked when installing)` });
    if (ctx.dryRun) {
      ctx.items.push({ kind: 'view', object_type_id: 'pc_0055', item_key: `new:${v.slug}`, created: true });
      continue;
    }
    const queriesText = JSON.stringify(parsed, null, 2);
    const { rows: made } = await ctx.c.query(
      m.publish_views
        ? `insert into crm.pc_0055 (name, slug, icon, description, status, audience, draft_source, draft_queries, source, queries, published_at)
           values ($1, $2, $3, $4, '{published}', $5, $6, $7, $6, $7, now()) returning pc_0055_id as id`
        : `insert into crm.pc_0055 (name, slug, icon, description, status, audience, draft_source, draft_queries)
           values ($1, $2, $3, $4, '{draft}', $5, $6, $7) returning pc_0055_id as id`,
      [v.name, v.slug, v.icon ?? null, v.description ?? null, [v.audience ?? 'everyone'], filledSource, queriesText]);
    ctx.items.push({ kind: 'view', object_type_id: 'pc_0055', item_key: made[0].id, created: true });
  }

  if (m.automations?.length) await installAutomations(ctx, m);
  if (m.document_templates?.length) await installTemplates(ctx, m);
  if (m.integrations?.length) await installIntegrations(ctx, m);
  if (m.nav) await installNav(ctx, m, m.nav);
}

// Document templates, matched on name among active ones. Inserted as published
// (draft and published the same), never built in, so the tenant can edit,
// archive or delete them like their own.
// A package automation's files, from api/packages/<name>/automations/.
async function loadAutomationFiles(name: string, key: string): Promise<{ source: string; config: unknown; queries: unknown; handoff: string | null }> {
  const dir = `${PACKAGES_DIR}${name}/automations/`;
  let source: string;
  try {
    source = await readFile(`${dir}${key}.ts`, 'utf8');
  } catch {
    throw badRequest(`package "${name}": automations/${key}.ts is missing`);
  }
  let settings: { config?: unknown; queries?: unknown } = {};
  try {
    settings = JSON.parse(await readFile(`${dir}${key}.json`, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw badRequest(`package "${name}": automations/${key}.json: ${(err as Error).message}`);
  }
  let handoff: string | null = null;
  try {
    handoff = await readFile(`${dir}${key}.md`, 'utf8');
  } catch {
    // optional
  }
  return { source, config: settings.config ?? {}, queries: settings.queries ?? {}, handoff };
}

// Automations, matched on key: one that exists is left alone. New ones go in
// as drafts that are off, with a draft version, never published here.
async function installAutomations(ctx: Ctx, m: Manifest): Promise<void> {
  const reg = ctx.registry;
  if (!reg) throw new Error('installAutomations needs ctx.registry');
  for (const a of m.automations ?? []) {
    const target = `${a.key} (${a.name})`;
    const files = await loadAutomationFiles(m.name, a.key);
    compileAutomation(files.source);
    const config = parseAutomationConfig(reg, files.config);
    const queries = parseQueries(files.queries);
    await checkQueriesOn(ctx.c, `automation ${a.key}`, queries);
    const { rows } = await ctx.c.query(`select pc_0065_id as id from crm.pc_0065 where lower(key) = lower($1) and record_status <> 'deleted'`, [a.key]);
    if (rows[0]) {
      ctx.items.push({ kind: 'automation', object_type_id: 'pc_0065', item_key: rows[0].id, created: false });
      ctx.steps.push({ kind: 'automation', target, action: 'exists', detail: 'kept as it is: change it through the MCP or archive it and install again' });
      continue;
    }
    ctx.steps.push({ kind: 'automation', target, action: 'create', detail: `draft, off; scopes: ${config.scopes.join(', ') || 'none'}` });
    if (ctx.dryRun) {
      ctx.items.push({ kind: 'automation', object_type_id: 'pc_0065', item_key: `new:${a.key}`, created: true });
      continue;
    }
    const { rows: made } = await ctx.c.query(
      `insert into crm.pc_0065 (name, key, description, folder, status, state, draft_source, draft_queries, draft_config, draft_handoff)
       values ($1, $2, $3, $4, '{draft}', '{off}', $5, $6, $7, $8) returning pc_0065_id as id`,
      [a.name, a.key, a.description ?? null, a.folder ?? m.label ?? m.name, files.source, JSON.stringify(queries), JSON.stringify(config), files.handoff]
    );
    await ctx.c.query(
      `insert into ui.automation_versions (automation_id, kind, source, queries, config, handoff, created_by) values ($1, 'draft', $2, $3, $4, $5, $6)`,
      [made[0].id, files.source, JSON.stringify(queries), JSON.stringify(config), files.handoff, `package:${m.name}`]
    );
    ctx.items.push({ kind: 'automation', object_type_id: 'pc_0065', item_key: made[0].id, created: true });
  }
}

async function installTemplates(ctx: Ctx, m: Manifest): Promise<void> {
  for (const t of m.document_templates!) {
    const object = t.object ?? 'quotes';
    const target = `${t.name} (${object})`;
    const files = await loadTemplateFiles(m.name, t.file);
    const { rows } = await ctx.c.query(
      `select pc_0057_id as id from crm.pc_0057 where lower(name) = lower($1) and record_status = 'active' order by pc_0057_id limit 1`, [t.name]);
    if (rows[0]) {
      ctx.steps.push({ kind: 'document_template', target, action: 'exists', detail: 'kept as it is: edit it on its page, or archive it and install again' });
      ctx.items.push({ kind: 'document_template', object_type_id: 'pc_0057', item_key: rows[0].id, created: false });
      continue;
    }
    const filled = await fillView(ctx, files.source, files.queries);
    const sources = parseSources(filled.queries);
    await checkTemplate(filled.source, { queries: {}, integrations: sources.integrations });
    const planned = filled.unresolved || (ctx.dryRun && ctx.steps.some((s) => (s.kind === 'object' || s.kind === 'property') && s.action === 'create'));
    if (!planned) await checkQueriesOn(ctx.c, `document template ${t.file}`, sources.queries);
    const checked = planned ? 'queries are checked when installing' : `${Object.keys(sources.queries).length} queries checked`;
    ctx.steps.push({ kind: 'document_template', target, action: 'create', detail: `published${t.default ? `, the default for ${object}` : ''}, ${checked}` });
    if (ctx.dryRun) {
      ctx.items.push({ kind: 'document_template', object_type_id: 'pc_0057', item_key: `new:${t.file}`, created: true });
      continue;
    }
    const queriesText = sourcesText(sources);
    const { rows: made } = await ctx.c.query(
      `insert into crm.pc_0057 (name, description, object, status, is_default, is_builtin, page_size, orientation, page_margin,
         draft_source, draft_queries, source, queries, published_at)
       values ($1, $2, $3, '{published}', '{false}', '{false}', $4, $5, $6, $7, $8, $7, $8, now()) returning pc_0057_id as id`,
      [t.name, t.description ?? null, [object], [t.page_size ?? 'letter'], [t.orientation ?? 'portrait'], t.page_margin ?? '0.75in',
        filled.source, queriesText]);
    const id = made[0].id as string;
    if (t.default) {
      // the new default first, so there is never a moment without one (as setDefaultTemplate)
      await ctx.c.query(`update crm.pc_0057 set is_default = '{true}' where pc_0057_id = $1`, [id]);
      await ctx.c.query(`update crm.pc_0057 set is_default = '{false}' where object[1] = $1 and is_default[1] = 'true' and pc_0057_id <> $2`, [object, id]);
    }
    ctx.items.push({ kind: 'document_template', object_type_id: 'pc_0057', item_key: id, created: true });
  }
}

// View integrations, matched on key. The secret is one per install for all of
// the package's integrations: the one already stored on an integration this
// package made, else a new random one, returned once in the result.
async function installIntegrations(ctx: Ctx, m: Manifest): Promise<void> {
  const header = m.integrations!.find((i) => i.secret_header)?.secret_header ?? null;
  let secret: string | null = null;
  let secretIsNew = false;
  const made: string[] = [];
  for (const spec of m.integrations!) {
    const target = `${spec.key} (${spec.label})`;
    const { rows: found } = await ctx.c.query('select key from auth.view_integrations where key = $1', [spec.key]);
    if (found[0]) {
      ctx.steps.push({ kind: 'integration', target, action: 'exists', detail: 'kept as it is: change it in Settings > View integrations' });
      ctx.items.push({ kind: 'integration', object_type_id: 'auth', item_key: spec.key, created: false });
      continue;
    }
    const url = fillSettings(spec.url, ctx.settings);
    if (url === null) {
      const missing = settingsIn(spec.url).filter((k) => !(k in ctx.settings));
      const labels = missing.map((k) => m.settings?.find((s) => s.key === k)?.label ?? k);
      ctx.steps.push({ kind: 'integration', target, action: 'skip', detail: `no ${labels.join(', ')} given: the views that call it will not work until an install with it creates it` });
      continue;
    }
    const checked = checkUrl(url);
    if (spec.secret_header && !secretBoxReady()) {
      ctx.steps.push({ kind: 'integration', target, action: 'conflict', detail: 'the server cannot store secrets: MASTER_ENCRYPTION_KEY is not set' });
      continue;
    }
    if (spec.secret_header && secret === null) {
      // reuse the secret of an integration this package made before, so the other end keeps working
      const { rows: mine } = await ctx.c.query(
        `select v.secret_value from auth.view_integrations v
         join meta.package_items i on i.package = $1 and i.kind = 'integration' and i.item_key = v.key and i.created
         where v.secret_header = $2 and v.secret_value is not null order by v.created_at limit 1`, [m.name, spec.secret_header]);
      if (mine[0]) secret = open(mine[0].secret_value);
      else {
        secret = randomBytes(32).toString('base64url');
        secretIsNew = true;
      }
    }
    const approval = approvalFor(ctx);
    const state = approval.enabled ? 'on' : 'off until an admin signed in to the CRM turns it on in Settings > View integrations';
    const secretNote = spec.secret_header ? (secretIsNew ? `, header ${spec.secret_header} with a new secret (shown once below)` : `, header ${spec.secret_header} with the secret from the earlier install`) : '';
    ctx.steps.push({ kind: 'integration', target, action: 'create', detail: `${new URL(checked).host}, ${state}${secretNote}` });
    ctx.items.push({ kind: 'integration', object_type_id: 'auth', item_key: spec.key, created: true });
    if (spec.secret_header) made.push(spec.key);
    if (ctx.dryRun) continue;
    const dataExample = spec.data_example === undefined ? null : JSON.stringify(spec.data_example);
    await ctx.c.query(
      `insert into auth.view_integrations (key, label, description, url, secret_header, secret_value, audience, data_example, created_by,
         enabled, awaiting_approval, requested_by, requested_via, requested_at, approved_by, approved_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [spec.key, spec.label, spec.description ?? null, checked, spec.secret_header ?? null,
        spec.secret_header ? seal(secret!) : null, spec.audience ?? 'admins', dataExample, ctx.actor,
        approval.enabled, approval.awaiting_approval, approval.requested_by ?? null, approval.requested_via ?? null, approval.requested_at ?? null,
        approval.approved_by ?? null, approval.approved_at ?? null]);
  }
  // shown once: only a secret this install made, and only when it is kept
  if (secretIsNew && header && made.length && !ctx.dryRun) ctx.secret = { header, value: secret!, integrations: made };
}

// On when an admin signed in to the CRM (with a recent sign-in) installs, as
// when they add one in Settings; otherwise off, waiting for that admin.
function approvalFor(ctx: Ctx): { enabled: boolean; awaiting_approval: boolean; requested_by?: string; requested_via?: string | null; requested_at?: Date; approved_by?: string; approved_at?: Date } {
  const p = ctx.principal;
  if (p && canApprove(p)) {
    try {
      return { enabled: true, ...approveFields(p) };
    } catch {
      // not signed in recently enough to approve: it waits like any other
    }
  }
  if (p) return { enabled: false, ...requestFields(p) };
  return { enabled: false, awaiting_approval: true, requested_by: ctx.actor, requested_via: 'package installer', requested_at: new Date() };
}

// The default sidebar menu, after the views so its custom_view items can point
// at them. Set once: when this package set it before, the tenant's menu stays.
async function installNav(ctx: Ctx, m: Manifest, nav: NonNullable<Manifest["nav"]>): Promise<void> {
  const target = 'default menu';
  const { rows: before } = await ctx.c.query(`select 1 from meta.package_items where package = $1 and kind = 'nav'`, [m.name]);
  if (before.length) {
    ctx.steps.push({ kind: 'nav', target, action: 'exists', detail: 'the package set it before: kept as the tenant has it now' });
    ctx.items.push({ kind: 'nav', object_type_id: 'ui', item_key: 'default', created: false });
    return;
  }
  const skipped: string[] = [];
  const packageViews = new Set((m.views ?? []).map((v) => v.slug.toLowerCase()));
  const resolve = async (items: NavSpec[]): Promise<NavSpec[]> => {
    const out: NavSpec[] = [];
    for (const it of items) {
      if (it.type === 'object') {
        if (await objectCode(ctx, it.object)) out.push(it);
        else skipped.push(`object ${it.object}`);
      } else if (it.type === 'custom_view') {
        const { rows } = await ctx.c.query(`select slug from crm.pc_0055 where lower(slug) = lower($1) and record_status = 'active'`, [it.slug]);
        if (rows[0]) out.push({ ...it, slug: rows[0].slug });
        else if (ctx.dryRun && packageViews.has(it.slug.toLowerCase())) out.push(it);
        else skipped.push(`view ${it.slug}`);
      } else if (it.type === 'section') {
        out.push({ ...it, items: await resolve(it.items) });
      } else {
        out.push(it);
      }
    }
    return out;
  };
  const items = await resolve(nav.items);
  const bottom = nav.bottom ? await resolve(nav.bottom) : null;
  const { rows: [others] } = await ctx.c.query(
    `select count(*) filter (where scope = 'user')::int as users, count(*) filter (where scope = 'group')::int as groups from ui.nav_menus`);
  const notes = [`replaces the default menu`];
  if (others.users || others.groups) notes.push(`${others.users} own and ${others.groups} group menu(s) still show instead of it for their people`);
  if (skipped.length) notes.push(`left out (not in this CRM): ${skipped.join(', ')}`);
  ctx.steps.push({ kind: 'nav', target, action: 'update', detail: notes.join('; ') });
  ctx.items.push({ kind: 'nav', object_type_id: 'ui', item_key: 'default', created: true });
  if (ctx.dryRun) return;
  // A manifest's hotbar is the whole hotbar. Without one the menu keeps the hotbar it has.
  const args = [JSON.stringify(items), bottom && JSON.stringify(bottom)];
  const { rowCount } = await ctx.c.query(
    `update ui.nav_menus set items = $1,
       bottom_items = coalesce($2, bottom_items),
       updated_at = now(), updated_by = meta.actor() where scope = 'default'`, args);
  if (!rowCount) {
    await ctx.c.query(
      `insert into ui.nav_menus (scope, items, bottom_items)
       values ('default', $1, coalesce($2, '[{"type":"menu"}]'::jsonb))`, args);
  }
}

// A starter record: name plus text, number, date and dropdown values (a single
// value or a list). Written straight to the table inside the install's
// transaction, since the API's registry does not know new objects until it ends.
async function insertRecord(c: pg.PoolClient, code: string, values: Record<string, unknown>): Promise<string> {
  const { rows: props } = await c.query(
    `select api_name, type from meta.pc_0002 where object_type_id = $1 and record_status = 'active' and (not is_base or api_name = 'name')`, [code]);
  const types = new Map(props.map((p) => [String(p.api_name).toLowerCase(), { api: p.api_name as string, type: p.type as string }]));
  const cols: string[] = [];
  const vals: unknown[] = [];
  for (const [k, v] of Object.entries(values)) {
    const t = types.get(k.toLowerCase());
    if (!t) throw badRequest(`starter record "${values.name}": ${code} has no property "${k}"`);
    if (t.type === 'calculation' || t.type === 'file') throw badRequest(`starter record "${values.name}": ${k} cannot be set`);
    cols.push(`"${t.api.replace(/"/g, '""')}"`);
    vals.push(t.type === 'dropdown' ? (Array.isArray(v) ? v : [v]) : v);
  }
  const { rows } = await c.query(
    `insert into crm.${code} (${cols.join(', ')}) values (${vals.map((_, i) => `$${i + 1}`).join(', ')}) returning ${code}_id as id`, vals);
  return rows[0].id;
}

// Object codes differ per tenant: {{code:escalations}} and {{id:escalations}}
// become 'pc_2012' and pc_2012_id. unresolved: an object is only planned (dry run).
async function fillView(ctx: Ctx, source: string, queries: unknown): Promise<{ source: string; queries: unknown; unresolved: boolean }> {
  let unresolved = false;
  const fill = async (text: string) => {
    let out = text;
    for (const m of [...text.matchAll(/\{\{(code|id):([a-z][a-z0-9_]*)\}\}/g)]) {
      const code = await requireObject(ctx, m[2]);
      if (isPlanned(code)) unresolved = true;
      out = out.split(m[0]).join(m[1] === 'code' ? code : `${code}_id`);
    }
    return out;
  };
  return { source: await fill(source), queries: JSON.parse(await fill(JSON.stringify(queries))), unresolved };
}

// Compiles every view of an installed package and checks its queries against
// this database, changing nothing: for working on a package's views.
export async function checkPackageViews(name: string): Promise<{ slug: string; ok: boolean; queries?: number; error?: string }[]> {
  const m = await loadManifest(name);
  return withTx({ actor: 'system:package' }, async (c) => {
    const ctx: Ctx = { c, steps: [], items: [], dryRun: true, planned: new Map(), settings: {}, actor: 'system:package' };
    const out = [];
    for (const v of m.views ?? []) {
      try {
        const files = await loadViewFiles(m.name, v.slug);
        const filled = await fillView(ctx, files.source, files.queries);
        const parsed = await checkViewOn(c, `view ${v.slug}`, filled.source, filled.queries);
        out.push({ slug: v.slug, ok: true, queries: Object.keys(parsed).length });
      } catch (err) {
        out.push({ slug: v.slug, ok: false, error: (err as Error).message });
      }
    }
    await c.query('rollback');
    await c.query('begin');
    return out;
  });
}

// settings: values for the manifest's settings (readSettings); blank or left
// out means what needs them is skipped
export async function installPackage(name: string, opts: { dryRun?: boolean; ctx: TxContext; settings?: Record<string, unknown> }): Promise<InstallResult> {
  const m = await loadManifest(name);
  const dryRun = opts.dryRun === true;
  const settings = readSettings(m, opts.settings);
  const registry = m.automations?.length ? await getRegistry() : undefined;
  return withTx({ ...opts.ctx, source: 'package' }, async (c) => {
    const { rows: prev } = await c.query('select version from meta.packages where name = $1 for update', [m.name]);
    const ctx: Ctx = {
      c, steps: [], items: [], dryRun, planned: new Map(), settings, registry,
      principal: opts.ctx.principal, actor: opts.ctx.principal?.actor ?? opts.ctx.actor ?? 'system:package'
    };
    await runManifest(ctx, m);
    const counts: Record<StepAction, number> = { create: 0, exists: 0, conflict: 0, update: 0, skip: 0 };
    for (const s of ctx.steps) counts[s.action]++;
    const result: InstallResult = {
      package: m.name, version: m.version, dry_run: dryRun, installed: false,
      previous_version: prev[0]?.version ?? null, counts, steps: ctx.steps
    };
    if (counts.conflict > 0) {
      if (!dryRun) {
        throw badRequest(`package "${m.name}" was not installed: ${counts.conflict} conflict(s) to resolve first`, {
          conflicts: ctx.steps.filter((s) => s.action === 'conflict')
        });
      }
      return result;
    }
    if (dryRun) {
      // nothing ran, but roll back anyway in case a check had side effects
      await c.query('rollback');
      await c.query('begin');
      return result;
    }
    await c.query(
      `insert into meta.packages (name, label, version, manifest) values ($1, $2, $3, $4)
       on conflict (name) do update set label = excluded.label, version = excluded.version, manifest = excluded.manifest,
         updated_at = now(), updated_by = meta.actor()`,
      [m.name, m.label, m.version, JSON.stringify(m)]);
    for (const i of ctx.items) {
      await c.query(
        `insert into meta.package_items (package, kind, object_type_id, item_key, created, version) values ($1, $2, $3, $4, $5, $6)
         on conflict (package, kind, object_type_id, item_key) do nothing`,
        [m.name, i.kind, i.object_type_id, i.item_key, i.created, m.version]);
    }
    result.installed = true;
    if (ctx.secret) result.secret = ctx.secret;
    return result;
  });
}
