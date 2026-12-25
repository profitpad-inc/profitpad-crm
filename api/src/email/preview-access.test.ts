import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Permissions, Principal } from '../auth.js';
import { pool } from '../db.js';
import { recentAudience, sampleAudience } from './campaigns.js';
import { previewContactData } from './render.js';
import { previewVariantTemplate, saveStep, type VariantRow } from './steps.js';

const OWN = { read: true, create: true, edit: true, delete: true, readAll: false, editAll: false, deleteAll: false };

test('campaign samples and previews only reach contacts and fields the caller can read', async (t) => {
  const queries: string[] = [];
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) {
      return { rows: [{ object_type_id: 'pc_0010', api_name: 'contacts', kind: 'native', record_status: 'active', activity_types: [], associates_with: [] }] };
    }
    if (sql.includes('from meta.pc_0002')) {
      return { rows: ['name', 'email', 'owner'].map((api_name) => (
        { pc_0002_id: `${api_name}-id`, object_type_id: 'pc_0010', api_name, type: api_name === 'owner' ? 'dropdown' : 'text', options: {}, record_status: 'active' })) };
    }
    if (/from (meta\.(pc_0003|option_list_members)|crm\.pc_0000)\b/.test(sql)) return { rows: [] };
    if (sql.includes('from crm.pc_0064')) {
      return { rows: [{ id: 'list', name: 'List', list_object: 'contacts', list_type: 'static', record_status: 'active' }] };
    }
    queries.push(sql);
    return { rows: [] };
  });
  const caller = (over: Partial<Permissions> = {}): Principal => ({
    keyId: null, name: 'rep', userId: '0000000001', actor: 'user:0000000001', scopes: new Set(['read', 'write']),
    permissions: {
      objects: new Map([['pc_0010', OWN]]), propertyAccess: new Map(), ownScope: 'own', teamUserIds: [], granted: new Set(),
      sharingRules: [], knowledgeAccess: 'none', ...over
    }
  });

  // a role that cannot read contacts, or their email, gets no examples
  assert.deepEqual(await sampleAudience(caller({ objects: new Map() }), ['list']), []);
  const noEmail = caller({ propertyAccess: new Map([['email-id', 'hidden']]) });
  assert.deepEqual(await sampleAudience(noEmail, ['list']), []);
  assert.equal(queries.length, 0);

  // "records they own" is part of the query
  await sampleAudience(caller(), ['list']);
  await recentAudience(caller(), ['list']);
  for (const sql of queries) assert.match(sql, /"owner" && \$/);

  await recentAudience(noEmail, ['list']);
  assert.match(queries.at(-1)!, /null as email/);
  await assert.rejects(previewContactData(noEmail, '0000000002'), { status: 404 });
  assert.match(queries.at(-1)!, /"owner" && \$/);
  assert.doesNotMatch(queries.at(-1)!, /"email"/);
  await assert.rejects(previewContactData(caller({ objects: new Map() }), null), { status: 403 });
});

test('campaign template access gates previews and variant writes', async (t) => {
  const campaign = '0000000058';
  const privateId = '0000000051';
  const ownId = '0000000052';
  const variant: VariantRow = {
    id: '1', step_id: '1', label: 'A', template_id: null,
    subject: null, preheader: null, from_name: null, from_address: null
  };
  const p: Principal = {
    keyId: null, name: 'rep', userId: '0000000001', actor: 'user:0000000001', scopes: new Set(['read', 'write']),
    permissions: {
      objects: new Map([['pc_0051', OWN]]), propertyAccess: new Map(), ownScope: 'own', teamUserIds: [],
      granted: new Set(), sharingRules: [], knowledgeAccess: 'none'
    }
  };
  const permission = p.permissions!;
  let associated = [privateId];
  let contentReads = 0;
  const writes: string[] = [];
  const templateQuery = (sql: string, params: unknown[]) => {
    if (sql.includes('from crm.associations_both')) return { rows: associated.map((id) => ({ id })) };
    assert.match(sql, /t\.record_status = 'active'/);
    assert.match(sql, /t\.created_by = any \(\$2::text\[\]\)/);
    assert.deepEqual(params[1], [p.actor]);
    if (Array.isArray(params[0])) return { rows: params[0].filter((id) => id === ownId).map((id) => ({ pc_0051_id: id })) };
    contentReads++;
    return { rows: params[0] === ownId ? [{ id: ownId, body: '<p>Allowed</p>' }] : [] };
  };
  t.mock.method(pool, 'query', async (sql: string, params: unknown[]) => {
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: 'email-template-test' }] };
    if (sql.includes('from meta.pc_0001 o')) return {
      rows: [{ object_type_id: 'pc_0051', api_name: 'email_templates', kind: 'native', record_status: 'active', activity_types: [], associates_with: [] }]
    };
    if (sql.includes('from meta.pc_0002')) return {
      rows: ['subject', 'body'].map((api_name) => (
        { pc_0002_id: api_name, object_type_id: 'pc_0051', api_name, type: 'text', options: {}, record_status: 'active' }))
    };
    if (/from (meta\.(pc_0003|option_list_members)|crm\.pc_0000)\b/.test(sql)) return { rows: [] };
    return templateQuery(sql, params);
  });
  t.mock.method(pool, 'connect', async () => ({
    release() {},
    async query(sql: string, params: unknown[]) {
      if (sql.includes('from crm.pc_0058')) return { rows: [{ status: 'draft' }] };
      if (sql.includes('from auth.email_campaign_steps')) return { rows: [{ id: '1', position: 1, status: 'draft' }] };
      if (sql.includes('from auth.email_campaign_variants') && sql.startsWith('select')) return { rows: [variant] };
      if (/crm\.(associations_both|pc_0051)/.test(sql)) return templateQuery(sql, params);
      if (/^(update|insert|delete) |meta\.associate/.test(sql)) writes.push(sql);
      return { rows: [] };
    }
  }));

  const noRead = { ...p, permissions: { ...permission, objects: new Map() } };
  await assert.rejects(previewVariantTemplate(pool, campaign, variant, noRead), { status: 403 });
  const hiddenBody: Principal = { ...p, permissions: { ...permission, propertyAccess: new Map([['body', 'hidden']]) } };
  await assert.rejects(previewVariantTemplate(pool, campaign, variant, hiddenBody), { status: 403 });
  assert.equal(contentReads, 0);
  assert.equal((await previewVariantTemplate(pool, campaign, { ...variant, template_id: privateId }, p)).template, null);
  assert.equal((await previewVariantTemplate(pool, campaign, variant, p)).template, null);
  assert.equal((await previewVariantTemplate(pool, campaign, { ...variant, template_id: ownId }, p)).template?.id, ownId);

  const input = (id: string) => ({ variants: [{ template_id: id }] });
  await assert.rejects(saveStep(campaign, '1', input(privateId), noRead), { status: 403 });
  await assert.rejects(saveStep(campaign, '1', input(privateId), p), { status: 400 });
  await assert.rejects(saveStep(campaign, '1', { variants: [{}, { template_id: ownId }] }, p), { status: 400 });
  assert.equal(writes.length, 0);

  associated = [privateId, ownId];
  assert.equal((await previewVariantTemplate(pool, campaign, variant, p)).problem, 'pick its email template');
  associated = [ownId];
  assert.equal((await previewVariantTemplate(pool, campaign, variant, p)).template?.id, ownId);
  await saveStep(campaign, '1', input(ownId), p);
  assert.ok(writes.some((sql) => sql.includes('meta.associate')));
});
