import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { checkManifest, fillSettings, loadManifest, loadTemplateFiles, readSettings, settingsIn, type Manifest } from './packages.js';
import { checkTemplate, parseSources, renderLiquid } from './templates.js';
import { compileAutomation, handoffGaps } from './automations/compile.js';
import { parseConfig as parseAutomationConfig } from './automations/model.js';
import type { Registry } from './registry.js';

const API_RE = /^[a-z][a-z0-9_]{0,62}$/;
const OPTION_RE = /^[A-Za-z0-9._]{1,63}$/;
const TYPES = ['text', 'number', 'dropdown', 'date', 'datetime', 'calculation', 'file', 'email', 'phone'];

test('every package in api/packages loads and passes the manifest check', async () => {
  // the folders only: listPackages also reads the database, which tests never touch
  const dir = fileURLToPath(new URL('../packages/', import.meta.url));
  const names = (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  assert.ok(names.includes('defense'));
  for (const name of names) await loadManifest(name);
});

test('the defense manifest uses valid names, types and choices', async () => {
  const m = await loadManifest('defense');
  for (const o of m.objects ?? []) assert.match(o.api_name, API_RE, o.api_name);
  for (const p of m.properties ?? []) {
    assert.match(p.api_name, API_RE, `${p.object}.${p.api_name}`);
    assert.ok(TYPES.includes(p.type), `${p.object}.${p.api_name} type ${p.type}`);
    assert.ok(p.label.length >= 1 && p.label.length <= 63, `${p.object}.${p.api_name} label`);
    const labels = new Set<string>();
    for (const o of p.dropdown_options ?? []) {
      assert.match(o.api_value, OPTION_RE, `${p.object}.${p.api_name} = ${o.api_value}`);
      assert.ok(!labels.has(o.label.toLowerCase()), `${p.object}.${p.api_name} label "${o.label}" twice`);
      labels.add(o.label.toLowerCase());
    }
    const def = p.options?.default_value;
    if (def !== undefined) assert.ok((p.dropdown_options ?? []).some((o) => o.api_value === def), `${p.object}.${p.api_name} default ${def}`);
  }
  // property labels are unique per object
  const seen = new Set<string>();
  for (const p of m.properties ?? []) {
    const key = `${p.object}:${p.label.toLowerCase()}`;
    assert.ok(!seen.has(key), `label "${p.label}" twice on ${p.object}`);
    seen.add(key);
  }
});

test('the manifest check refuses duplicates and missing parts', () => {
  const base: Manifest = { name: 'x', label: 'X', version: '1' };
  assert.throws(() => checkManifest('y', base), /name is "x"/);
  assert.throws(() => checkManifest('x', { ...base, objects: [{ api_name: 'a', label_singular: 'A', label_plural: 'As' }, { api_name: 'a', label_singular: 'A', label_plural: 'As' }] }), /twice/);
  assert.throws(() => checkManifest('x', { ...base, properties: [{ object: 'deals', api_name: 'c', label: 'C', type: 'calculation' }] }), /calc_sql/);
  assert.throws(() => checkManifest('x', { ...base, properties: [{ object: 'deals', api_name: 'c', label: 'C', type: 'text', dropdown_options: [{ api_value: 'a', label: 'A' }] }] }), /dropdown_options/);
  assert.throws(() => checkManifest('x', { ...base, properties: [{ object: 'users', api_name: 'boss', label: 'Boss', type: 'dropdown', options: { auto_append_users: true } }] }), /users itself/);
  assert.doesNotThrow(() => checkManifest('x', base));
});

test('the manifest check covers the activities an object turns on', () => {
  const m = (activities: string[]) => ({ name: 'x', label: 'X', version: '1', objects: [{ api_name: 'a', label_singular: 'A', label_plural: 'As', activities }] }) as never;
  assert.doesNotThrow(() => checkManifest('x', m(['calls', 'sms_messages'])));
  assert.throws(() => checkManifest('x', m(['signing_requests'])), /not an activity/);
});

test('the manifest check covers option lists', () => {
  const base: Manifest = { name: 'x', label: 'X', version: '1' };
  const list = (dropdowns: { object: string; property: string }[], api_name = 'cats') => ({ ...base, option_lists: [{ api_name, label: 'Cats', dropdowns }] });
  assert.throws(() => checkManifest('x', list([])), /needs dropdowns/);
  assert.throws(() => checkManifest('x', list([{ object: 'deals', property: 'cat' }], 'Bad Name')), /api_name/);
  assert.throws(() => checkManifest('x', list([{ object: 'deals', property: 'cat' }, { object: 'deals', property: 'cat' }])), /twice/);
  assert.throws(() => checkManifest('x', { ...list([{ object: 'deals', property: 'cat' }]), properties: [{ object: 'deals', api_name: 'cat', label: 'Cat', type: 'text' }] }), /not a dropdown/);
  assert.doesNotThrow(() => checkManifest('x', list([{ object: 'deals', property: 'cat' }, { object: 'products', property: 'cat' }])));
});

test('the defense product categories are one shared list', async () => {
  const m = await loadManifest('defense');
  const l = m.option_lists?.find((x) => x.api_name === 'product_categories');
  assert.ok(l);
  const linked = new Set(l.dropdowns.map((d) => `${d.object}.${d.property}`));
  for (const p of m.properties ?? []) {
    if (p.api_name === 'product_category') assert.ok(linked.has(`${p.object}.${p.api_name}`), `${p.object}.product_category is not on the list`);
  }
});

test('the manifest check covers the default menu', () => {
  const base: Manifest = { name: 'x', label: 'X', version: '1' };
  const nav = (items: unknown[], extra: Record<string, unknown> = {}) => ({ ...base, nav: { items, ...extra } } as Manifest);
  assert.doesNotThrow(() => checkManifest('x', nav([{ type: 'custom_view', slug: 'a', label: 'A' }, { type: 'section', label: 'S', items: [{ type: 'object', object: 'contacts' }, { type: 'card_scanner' }] }])));
  assert.throws(() => checkManifest('x', nav([{ type: 'section', label: 'S', items: [{ type: 'section', label: 'T', items: [] }] }])), /nested/);
  assert.throws(() => checkManifest('x', nav([{ type: 'section', items: [] }])), /need a label/);
  assert.doesNotThrow(() => checkManifest('x', nav([{ type: 'section', label: 'S', icon: 'briefcase', items: [] }])));
  assert.throws(() => checkManifest('x', nav([{ type: 'section', label: 'S', icon: 'not-an-icon', items: [] }])), /not a Lucide icon/);
  assert.throws(() => checkManifest('x', nav([{ type: 'link' }])), /unknown nav item/);
  assert.throws(() => checkManifest('x', nav([{ type: 'object', object: 'contacts', label: '' }])), /1 to 63/);
  const sec = { type: 'section', label: 'S', items: [{ type: 'object', object: 'contacts' }] };
  assert.doesNotThrow(() => checkManifest('x', nav([], { bottom: [{ type: 'menu' }, sec, sec, sec] })));
  assert.doesNotThrow(() => checkManifest('x', nav([], { bottom: [{ type: 'home' }, { type: 'card_scanner' }] })));
  assert.throws(() => checkManifest('x', nav([], { bottom: [{ type: 'menu' }, sec, sec, sec, sec] })), /at most 4/);
  assert.throws(() => checkManifest('x', nav([], { bottom: [sec] })), /start with menu or home/);
  assert.throws(() => checkManifest('x', nav([], { bottom: [{ type: 'menu' }, { type: 'home' }] })), /only be the first/);
  assert.throws(() => checkManifest('x', nav([], { bottom: [{ type: 'menu' }, { type: 'divider' }] })), /dividers/);
  assert.throws(() => checkManifest('x', nav([{ type: 'menu' }])), /unknown nav item/);
});

test('the defense menu points only at its own views, core views and known objects', async () => {
  const m = await loadManifest('defense');
  assert.equal(m.publish_views, true);
  const slugs = new Set((m.views ?? []).map((v) => v.slug));
  const objects = new Set([...(m.objects ?? []).map((o) => o.api_name), 'contacts', 'quotes', 'products']);
  const flat = [...(m.nav?.items ?? []), ...(m.nav?.bottom ?? [])].flatMap((it) => (it.type === 'section' ? it.items : [it]));
  for (const it of flat) {
    if (it.type === 'custom_view') assert.ok(slugs.has(it.slug) || it.slug === 'reporting', it.slug);
    if (it.type === 'object') assert.ok(objects.has(it.object), it.object);
  }
  // the phone hotbar: Menu, then Business dev, Toolkit (tools and resources together) and Operations, Business dev led by the two dashboards
  const bottom = m.nav?.bottom ?? [];
  assert.equal(bottom[0]?.type, 'menu');
  assert.deepEqual(bottom.slice(1).map((it) => (it.type === 'section' ? it.label : it.type)), ['Business dev', 'Toolkit', 'Operations']);
  const bd = bottom[1]?.type === 'section' ? bottom[1].items.map((it) => (it.type === 'custom_view' ? it.slug : it.type)) : [];
  assert.deepEqual(bd.slice(0, 2), ['command-dashboard', 'my-dashboard']);
});

test('the manifest check covers settings and refuses integrations', () => {
  const base: Manifest = { name: 'x', label: 'X', version: '1', settings: [{ key: 'n8n_url', label: 'n8n address', type: 'url' }] };
  assert.doesNotThrow(() => checkManifest('x', base));
  assert.throws(() => checkManifest('x', { ...base, integrations: [{ key: 'ai-report' }] } as Manifest), /integrations were removed/);
  assert.throws(() => checkManifest('x', { ...base, settings: [{ key: 'Bad', label: 'B' }] }), /every setting/);
  assert.throws(() => checkManifest('x', { ...base, settings: [{ key: 'a', label: 'A', type: 'number' as 'url' }] }), /url or text/);
});

test('install settings are checked and filled in', () => {
  const m: Manifest = { name: 'x', label: 'X', version: '1', settings: [{ key: 'n8n_url', label: 'n8n address', type: 'url' }, { key: 'region', label: 'Region' }] };
  assert.deepEqual(readSettings(m, { n8n_url: ' https://n8n.example.com/ ', region: '' }), { n8n_url: 'https://n8n.example.com' });
  assert.deepEqual(readSettings(m, undefined), {});
  assert.throws(() => readSettings(m, { other: 'a' }), /no setting "other"/);
  assert.throws(() => readSettings(m, { n8n_url: 'http://n8n.example.com' }), /n8n address: .*https/);
  assert.throws(() => readSettings(m, { n8n_url: 'not an address' }), /n8n address/);
  assert.throws(() => readSettings(m, { n8n_url: 5 }), /must be text/);
  assert.deepEqual(settingsIn('{{setting:a}}/x/{{setting:b}}/{{setting:a}}'), ['a', 'b']);
  assert.equal(fillSettings('{{setting:n8n_url}}/webhook/a', { n8n_url: 'https://n8n.example.com' }), 'https://n8n.example.com/webhook/a');
  assert.equal(fillSettings('{{setting:n8n_url}}/webhook/a', {}), null);
  assert.equal(fillSettings('https://fixed.example.com/a', {}), 'https://fixed.example.com/a');
});

test('the defense automations are the ones its views call, callable from views by everyone', async () => {
  const m = await loadManifest('defense');
  assert.equal((m.settings ?? []).length, 0);
  const keys = new Set((m.automations ?? []).map((a) => a.key));
  const dir = fileURLToPath(new URL('../packages/defense/views/', import.meta.url));
  const called = new Set<string>();
  for (const f of (await readdir(dir)).filter((f) => f.endsWith('.tsx'))) {
    const src = await readFile(dir + f, 'utf8');
    for (const x of src.matchAll(/runAi\(\s*['"]([a-z0-9-]+)['"]/g)) called.add(x[1]);
  }
  assert.deepEqual([...called].sort(), [...keys].sort());
  // no objects needed: these automations name no object scopes or triggers
  const reg = { byKey: new Map() } as unknown as Registry;
  const adir = fileURLToPath(new URL('../packages/defense/automations/', import.meta.url));
  for (const a of m.automations ?? []) {
    compileAutomation(await readFile(`${adir}${a.key}.ts`, 'utf8'));
    const { config: raw } = JSON.parse(await readFile(`${adir}${a.key}.json`, 'utf8'));
    const config = parseAutomationConfig(reg, raw);
    assert.equal(config.callable.from_views, true, a.key);
    assert.equal(config.callable.audience, 'everyone', a.key);
    assert.deepEqual(handoffGaps(await readFile(`${adir}${a.key}.md`, 'utf8')), [], a.key);
  }
});

test('the manifest check covers document templates', () => {
  const base: Manifest = { name: 'x', label: 'X', version: '1' };
  const tpl = (t: Partial<NonNullable<Manifest['document_templates']>[number]>) => ({ ...base, document_templates: [{ file: 'q', name: 'Q', ...t }] });
  assert.doesNotThrow(() => checkManifest('x', tpl({})));
  assert.throws(() => checkManifest('x', tpl({ file: 'Bad File' })), /needs a file/);
  assert.throws(() => checkManifest('x', tpl({ name: '' })), /needs a name/);
  assert.throws(() => checkManifest('x', tpl({ object: 'deals' })), /templates can be made for quotes/);
  assert.throws(() => checkManifest('x', tpl({ page_size: 'a3' as never })), /page_size/);
  assert.throws(() => checkManifest('x', { ...base, document_templates: [{ file: 'a', name: 'Q' }, { file: 'b', name: 'q' }] }), /twice/);
  assert.throws(() => checkManifest('x', { ...base, document_templates: [{ file: 'a', name: 'A', default: true }, { file: 'b', name: 'B', default: true }] }), /only one document template/);
});

test('the defense quote template parses, its query reads only part names and quantities, and it draws the defense fields', async () => {
  const m = await loadManifest('defense');
  const spec = (m.document_templates ?? []).find((t) => t.file === 'defense-quote');
  assert.ok(spec?.default, 'the defense quote is the default quote template');
  const { source, queries } = await loadTemplateFiles('defense', 'defense-quote');
  const sources = parseSources(JSON.parse(JSON.stringify(queries).replace(/\{\{id:lines\}\}/g, 'pc_0020_id')));
  assert.deepEqual(Object.keys(sources.queries), ['kit_parts']);
  // customer-facing: never a cost or price column from the BOM's parts
  assert.doesNotMatch(sources.queries.kit_parts.sql, /unit_cost|unit_price|amount|total_cogs/);
  await checkTemplate(source, { queries: {}, automations: {} });

  const text = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v ?? '')]));
  const quote = {
    id: '0000000042', name: 'C-UAS sensor kit', status: 'sent', currency: 'USD', amount: 9000, expiration_date: '2099-01-31', created_at: '2026-11-28T12:00:00Z',
    payment_terms: 'net_30', lead_time: '6 to 8 weeks ARO', berry_compliant: 'yes', country_of_origin: 'USA', price_list: 'gsa',
    shipping_address: '1 Main St\nFort Liberty, NC', ship_length: 24, ship_width: 18, ship_height: null, ship_weight: 40, ship_units: 'in_lb',
    est_freight: 250, notes_terms: 'Excludes training.\nITAR terms apply.', discount_type: 'percent', discount_value: 10
  };
  const line = { name: 'Radar head', sku: 'RH-1', quantity: 2, unit_price: 5000, amount: 10000, discount: 0, berry_compliant: 'no', country_of_origin: 'Canada', lead_time: '4 weeks', customizations: 'Desert tan', uom: null };
  const html = await renderLiquid(source, {
    quote: { ...quote, _text: { ...text(quote), payment_terms: 'Net 30', berry_compliant: 'Yes', price_list: 'GSA' } },
    lines: [{ ...line, _text: { ...text(line), berry_compliant: 'No' } }],
    associated: { partnerships: [{ name: 'Acme VAR' }], boms: [{ name: 'Sensor kit BOM' }] },
    company: { name: 'US Army' }, contact: null, deal: null,
    queries: { kit_parts: [{ name: 'Tripod', sku: 'TP-2', quantity: 1, uom: null }] },
    org: { logo: null, theme: {} }, today: '2026-11-28', now: '2026-11-28T12:00:00Z'
  });
  for (const want of ['Quote 0000000042', 'Through partner', 'Acme VAR', 'Net 30', '6 to 8 weeks ARO', 'GSA', 'Fort Liberty', '24 × 18 × ? in', '40 lb',
    'Made in Canada · Lead time 4 weeks', 'Desert tan', '<td>No</td>', 'Estimated freight', '$250.00', '$9,250.00', 'Kit contents: Sensor kit BOM', 'Tripod',
    'Notes and special terms', 'ITAR terms apply.', 'Discount (10%)']) {
    assert.ok(html.includes(want), `missing "${want}"`);
  }
  assert.ok(html.includes('-$1,000.00'), 'the discount row is the subtotal less the total');
  // a total that is not the subtotal less the discount (the amount was kept when
  // "Update amounts?" was cancelled) hides the rows instead of printing a discount
  // the total does not reflect
  const kept = await renderLiquid(source, {
    quote: { ...quote, amount: 10000, _text: { ...text(quote), amount: '10000' } },
    lines: [{ ...line, _text: { ...text(line) } }],
    associated: {}, company: null, contact: null, deal: null,
    queries: { kit_parts: [] }, org: { logo: null, theme: {} }, today: '2026-11-28', now: '2026-11-28T12:00:00Z'
  });
  assert.ok(!kept.includes('Discount (10%)'), 'a discount the total does not reflect is not printed');
  // nothing defense-specific shows when the fields are empty
  const bare = await renderLiquid(source, {
    quote: { id: '1', name: 'Plain', status: 'draft', currency: 'USD', amount: 0, _text: {} }, lines: [], associated: {}, company: null, contact: null, deal: null,
    queries: { kit_parts: [] }, org: { logo: null, theme: {} }, today: '2026-11-28', now: '2026-11-28T12:00:00Z'
  });
  for (const gone of ['Terms and shipping', 'Kit contents', 'Estimated freight', 'Notes and special terms', 'Through partner']) assert.ok(!bare.includes(gone), `"${gone}" on an empty quote`);
});

test('the healthcare manifest marks health fields as PHI and consent fields not', async () => {
  const m = await loadManifest('healthcare');
  const phi = (object: string, name: string) => m.properties?.find((p) => p.object === object && p.api_name === name)?.options?.phi === true;
  for (const name of ['date_of_birth', 'medications', 'medical_conditions', 'allergies', 'patient_id', 'emergency_contact_phone']) assert.ok(phi('contacts', name), `contacts.${name} should be PHI`);
  for (const name of ['consent_to_email', 'consent_to_text', 'privacy_notice_acknowledged']) assert.ok(!phi('contacts', name), `contacts.${name} should not be PHI`);
  assert.ok(phi('services', 'notes') && phi('insurance_policies', 'member_id'));
});

test('the manifest check covers card scanner fields', () => {
  const base: Manifest = { name: 'x', label: 'X', version: '1' };
  const scan = (fields: unknown) => ({ ...base, card_scanner: { fields } } as Manifest);
  const rank = { property: 'rank', label: 'Rank', hint: 'military rank as printed, e.g. COL, Lt Col, SGT' };
  assert.doesNotThrow(() => checkManifest('x', scan([rank, { property: 'branch', label: 'Branch' }])));
  assert.throws(() => checkManifest('x', scan([])), /at least one field/);
  assert.throws(() => checkManifest('x', scan('rank')), /must be a list/);
  assert.throws(() => checkManifest('x', scan([rank, rank])), /twice/);
  assert.throws(() => checkManifest('x', scan([{ property: 'Bad Name', label: 'B' }])), /api_name/);
  assert.throws(() => checkManifest('x', scan([{ property: 'job_title', label: 'Title' }])), /already reads job_title/);
  assert.throws(() => checkManifest('x', scan([{ property: 'rank', label: '' }])), /label/);
  assert.throws(() => checkManifest('x', scan([{ property: 'rank', label: 'Rank', hint: 'x'.repeat(201) }])), /hint/);
  assert.throws(() => checkManifest('x', scan(Array.from({ length: 11 }, (_, i) => ({ property: `f${i}`, label: `F${i}` })))), /at most 10/);
  assert.throws(() => checkManifest('x', { ...scan([{ property: 'met_on', label: 'Met on' }]), properties: [{ object: 'contacts', api_name: 'met_on', label: 'Met on', type: 'date' }] }), /not text, number or dropdown/);
});

test('the defense card scanner reads branch, command or unit and rank from its own contact properties', async () => {
  const m = await loadManifest('defense');
  const fields = m.card_scanner?.fields ?? [];
  assert.deepEqual(fields.map((f) => f.property), ['branch', 'command_unit', 'rank']);
  for (const f of fields) {
    const p = m.properties?.find((x) => x.object === 'contacts' && x.api_name === f.property);
    assert.ok(p, `contacts.${f.property} is not in the package`);
    assert.ok(f.hint, `${f.property} needs a hint`);
  }
});
