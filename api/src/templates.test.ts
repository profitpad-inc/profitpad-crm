import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FULL_OBJECT_ACCESS, type Principal } from './auth.js';
import { pool } from './db.js';
import { barcodeDataUrl, imageData, inlineImages, parseSources, localFont, renderTemplate, type TemplateRow } from './templates.js';

test('published documents query and render only readable associated objects', async (t) => {
  const quoteId = '0000000001';
  const contactId = '0000000002';
  const userId = '0000000003';
  const lineId = '0000000004';
  const readParams: unknown[][] = [];
  let lineReads = 0;
  t.mock.method(pool, 'query', async (sql: string, params: unknown[] = []) => {
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) return { rows: [
      { object_type_id: 'pc_0022', api_name: 'quotes', label_singular: 'Quote' },
      { object_type_id: 'pc_0010', api_name: 'contacts', label_singular: 'Contact' },
      { object_type_id: 'pc_0020', api_name: 'lines', label_singular: 'Line' }
    ].map((obj) => ({ ...obj, kind: 'native', activity_types: [], associates_with: [] })) };
    if (sql.includes('from meta.pc_0002')) return { rows: ['name', 'notes'].map((api_name) => ({
      pc_0002_id: api_name, object_type_id: 'pc_0010', api_name, type: 'text', options: {}, record_status: 'active'
    })) };
    if (/from (meta\.(pc_0003|option_list_members)|crm\.pc_0000|ui\.settings)\b/.test(sql)) return { rows: [] };
    if (sql.includes('from crm.pc_0022')) return { rows: [{ pc_0022_id: quoteId, created_by: `user:${userId}` }] };
    // the quote owner's role: quotes only, no lines or contacts
    if (sql.includes("other_object_type_id = 'pc_0006'")) return { rows: [] };
    if (sql.includes('from auth.roles r')) return { rows: [{ id: '1', is_admin: false, record_access: 'own', knowledge_access: 'none', permissions: [] }] };
    if (sql.includes('from auth.role_object_permissions')) return { rows: [{ object_type_id: 'pc_0022', can_read: true, can_read_all: true }] };
    if (sql.includes('from auth.')) return { rows: [] };
    if (sql.includes('from crm.associations_both')) return { rows: [{ code: 'pc_0010', ids: [contactId] }, { code: 'pc_0020', ids: [lineId] }] };
    if (sql.includes('from crm.pc_0020')) {
      lineReads++;
      return { rows: [{ pc_0020_id: lineId, name: 'Example line' }] };
    }
    if (sql.includes('from crm.pc_0010')) {
      readParams.push(params);
      assert.match(sql, /o\.created_by = any \(\$2::text\[\]\)/);
      assert.match(sql, /limit 500$/);
      return { rows: [{ pc_0010_id: contactId, name: 'Example contact', notes: 'Internal note' }] };
    }
    assert.fail(`Unexpected query: ${sql}`);
  });
  const template: TemplateRow = {
    id: 'template', name: 'Quote', description: null, object: 'quotes', status: 'published',
    is_default: true, page_size: 'letter', orientation: 'portrait', page_margin: null,
    draft_source: null, draft_queries: null, queries: null, published_at: new Date(), updated_at: new Date(),
    source: '<p>{{ contact.name | default: "No contact" }} {{ contact.notes }}</p>'
  };
  const objects = new Map([['pc_0022', FULL_OBJECT_ACCESS]]);
  const reader: Principal = {
    keyId: null, name: 'Reader', userId, actor: `user:${userId}`, scopes: new Set(['read']),
    permissions: { objects, propertyAccess: new Map([['notes', 'hidden']]), ownScope: 'own', teamUserIds: [], granted: new Set(), sharingRules: [], knowledgeAccess: 'none' }
  };

  const denied = await renderTemplate(template, quoteId, false, reader);
  assert.deepEqual(readParams, []);
  assert.deepEqual(denied.data.associated, {});
  assert.equal(lineReads, 0);
  assert.match(denied.html, /No contact/);

  // the customer's page reads as the owner, but keeps the quote's own lines
  const customer = await renderTemplate(template, quoteId, false);
  assert.deepEqual(Object.keys(customer.data.associated as object), ['lines']);
  assert.equal((customer.data.lines as unknown[]).length, 1);
  assert.deepEqual(readParams, []);

  objects.set('pc_0010', { ...FULL_OBJECT_ACCESS, readAll: false });
  const allowed = await renderTemplate(template, quoteId, false, reader);
  assert.deepEqual(readParams, [[[contactId], [`user:${userId}`]]]);
  assert.match(allowed.html, /Example contact/);
  assert.doesNotMatch(allowed.html, /Internal note/);
});

test('data sources: SQL gets :record_id built in, automations kept, integrations refused, names checked', () => {
  const s = parseSources({
    lines: { sql: 'select 1 as n from view_data.quotes where pc_0022_id = :record_id' },
    rate: { automation: 'fx-rate', input: { quote: '{{ quote.name }}' } }
  });
  assert.deepEqual(s.queries.lines.params, { record_id: 'text' });
  assert.deepEqual(s.automations.rate, { automation: 'fx-rate', input: { quote: '{{ quote.name }}' } });
  assert.throws(() => parseSources({ rate: { integration: 'fx-rate' } }), /integrations were removed/);
  assert.throws(() => parseSources({ Bad: { sql: 'select 1' } }), /lowercase/);
  assert.throws(() => parseSources({ q: { sql: 'select :other' } }), /not in its params/);
  assert.throws(() => parseSources('{nope'), /JSON/);
  assert.deepEqual(parseSources(''), { queries: {}, automations: {} });
});

test('barcodes are drawn here: linear ones stretch, 2D ones keep their shape', () => {
  const svg = (u: string) => Buffer.from(u.slice(u.indexOf(',') + 1), 'base64').toString();
  const line = barcodeDataUrl('code128', 'S2741474.0001');
  assert.match(line, /^data:image\/svg\+xml;base64,/);
  assert.match(svg(line), /preserveAspectRatio="none"/);
  assert.doesNotMatch(svg(barcodeDataUrl('qrcode', 'hello')), /preserveAspectRatio/);
  assert.throws(() => barcodeDataUrl('ean13', 'not digits'), /barcode ean13/);
  assert.throws(() => barcodeDataUrl('../x', '1'), /unknown barcode type/);
});

test('barcode addresses become data URLs in the page; unreachable images are left and reported', async () => {
  assert.match(String(await imageData('https://barcode.invalid/code39?text=ABC&amp;height=8')), /^data:image\/svg\+xml/);
  const warnings: string[] = [];
  const html = await inlineImages(
    '<img src="https://barcode.invalid/qrcode?text=Q-1"><div style="background:url(https://localhost/x.png)"></div>',
    warnings
  );
  assert.match(html, /<img src="data:image\/svg\+xml;base64,/);
  // a private address is refused, so it stays as written and the builder is told
  assert.match(html, /url\(https:\/\/localhost\/x\.png\)/);
  assert.equal(warnings.length, 1);
});

test('localFont serves bundled fonts, including the old jsDelivr addresses, and nothing else', () => {
  const a = localFont('https://fonts.invalid/inter-latin-400-normal.woff2');
  assert.ok(a?.startsWith('data:font/woff2;base64,'));
  assert.equal(localFont('https://cdn.jsdelivr.net/npm/@fontsource/montserrat@5.3.0/files/montserrat-latin-700-normal.woff2')?.slice(0, 23), 'data:font/woff2;base64,');
  assert.equal(localFont('https://fonts.invalid/../../etc/passwd'), null);
  assert.equal(localFont('https://fonts.invalid/inter-latin-300-normal.woff2'), null);
  assert.equal(localFont('https://cdn.jsdelivr.net/npm/@fontsource/inter@5.2.0/files/inter-latin-400-normal.woff2'), null);
});
