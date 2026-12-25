import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Permissions, Principal } from '../auth.js';
import { pool } from '../db.js';
import { previewAudience, recentAudience } from './campaigns.js';
import { previewContactData } from './render.js';
import { previewCampaign, sendCampaignTest } from '../routes/email.js';
import { previewVariantTemplate, saveStep, type VariantRow } from './steps.js';

const OWN = { read: true, create: true, edit: true, delete: true, readAll: false, editAll: false, deleteAll: false };

test('campaign samples and previews only reach contacts and fields the caller can read', async (t) => {
  const queries: string[] = [];
  const listReads: { sql: string; params: unknown[] }[] = [];
  const campaignId = '0000000003';
  const listQueries: unknown[][] = [];
  const campaignQueries: unknown[][] = [];
  let readableList = true;
  t.mock.method(pool, 'query', async (sql: string, params: unknown[] = []) => {
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) {
      return { rows: [['pc_0010', 'contacts'], ['pc_0058', 'email_campaigns'], ['pc_0064', 'lists']].map(([object_type_id, api_name]) => (
        { object_type_id, api_name, label_plural: api_name, kind: 'native', record_status: 'active', activity_types: [], associates_with: [] })) };
    }
    if (sql.includes('from meta.pc_0002')) {
      return { rows: ['name', 'email', 'owner'].map((api_name) => (
        { pc_0002_id: `${api_name}-id`, object_type_id: 'pc_0010', api_name, type: api_name === 'owner' ? 'dropdown' : 'text', options: {}, record_status: 'active' })) };
    }
    assert.doesNotMatch(sql, /pc_0000_id = any/);
    if (sql.includes('from crm."pc_0058" t')) {
      assert.match(sql, /t\.created_by = any/);
      campaignQueries.push(params);
      return { rows: [{ n: 0 }] };
    }
    if (/from (meta\.(pc_0003|option_list_members)|crm\.pc_0000)\b/.test(sql)) return { rows: [] };
    if (sql.includes('from crm.pc_0005 a')) {
      assert.match(sql, /t\.created_by = any/);
      listQueries.push(params);
      return { rows: readableList ? [{ id: 'list' }] : [] };
    }
    if (sql.includes('from crm.pc_0064')) {
      listReads.push({ sql, params });
      if (params[0] === 'private' && sql.includes('t.created_by = any')) return { rows: [] };
      return { rows: [{ id: params[0], name: 'List', list_object: 'contacts', list_type: 'static', record_status: 'active' }] };
    }
    assert.match(sql, /from crm\.pc_0010/);
    queries.push(sql);
    if (sql.startsWith('select count(*)')) return { rows: [{ n: 3 }] };
    if (sql.startsWith('select contact_id as id, email')) return { rows: [{ id: 'contact', email: 'reader@example.test' }] };
    return { rows: [] };
  });
  const caller = (over: Partial<Permissions> = {}): Principal => ({
    keyId: null, name: 'rep', userId: '0000000001', actor: 'user:0000000001', scopes: new Set(['read', 'write']),
    permissions: {
      objects: new Map([['pc_0010', OWN], ['pc_0058', OWN], ['pc_0064', OWN]]), propertyAccess: new Map(), ownScope: 'own', teamUserIds: [], granted: new Set(),
      sharingRules: [], knowledgeAccess: 'none', ...over
    }
  });

  await assert.rejects(previewAudience(caller({ objects: new Map([['pc_0064', OWN]]) }), ['list']), { status: 403 });
  await assert.rejects(previewAudience(caller({ objects: new Map([['pc_0010', OWN]]) }), ['list']), { status: 403 });
  await assert.rejects(previewAudience({ ...caller(), scopes: new Set(['write']) }, ['list']), { status: 403 });
  assert.equal(listReads.length, 0);

  await assert.rejects(previewAudience(caller(), ['list', 'private']), { status: 404 });
  assert.deepEqual(listReads.map(({ params }) => params), [['list', ['user:0000000001']], ['private', ['user:0000000001']]]);
  for (const { sql } of listReads) assert.match(sql, /t\.created_by = any \(\$2::text\[\]\)/);
  assert.equal(queries.length, 0);

  const noEmail = caller({ propertyAccess: new Map([['email-id', 'hidden']]) });
  assert.deepEqual(await previewAudience(noEmail, ['list']), { count: 3, sample: [] });
  assert.equal(queries.length, 1);
  assert.match(queries[0], /^select count/);

  assert.deepEqual(await previewAudience(caller(), ['list']), {
    count: 3, sample: [{ id: 'contact', email: 'reader@example.test' }]
  });
  assert.match(queries.find((sql) => sql.startsWith('select contact_id as id, email'))!, /"owner" && \$/);
  await recentAudience(caller(), campaignId);
  assert.match(queries.at(-1)!, /"owner" && \$/);

  await recentAudience(noEmail, campaignId);
  assert.match(queries.at(-1)!, /null as email/);
  await assert.rejects(previewContactData(noEmail, '0000000002'), { status: 404 });
  assert.match(queries.at(-1)!, /"owner" && \$/);
  assert.doesNotMatch(queries.at(-1)!, /"email"/);
  await assert.rejects(previewContactData(caller({ objects: new Map() }), null), { status: 403 });

  // An unreadable campaign is rejected before reading steps, contacts or test recipients.
  await assert.rejects(previewCampaign(caller({ objects: new Map() }), campaignId, null), { status: 403 });
  assert.equal(campaignQueries.length, 0);
  await assert.rejects(previewCampaign(caller(), campaignId, null), { status: 404 });
  await assert.rejects(sendCampaignTest(caller(), campaignId, null, ['0000000004']), { status: 404 });
  assert.deepEqual(campaignQueries, [
    [[campaignId], ['user:0000000001']],
    [[campaignId], ['user:0000000001']]
  ]);

  // No list object access skips list lookup; an out-of-scope list never supplies members.
  const contactReads = queries.length;
  const lookups = listQueries.length;
  assert.deepEqual(await recentAudience(caller({ objects: new Map([['pc_0010', OWN]]) }), campaignId), []);
  assert.equal(listQueries.length, lookups);
  readableList = false;
  assert.deepEqual(await recentAudience(caller(), campaignId), []);
  assert.deepEqual(listQueries.at(-1), [campaignId, ['user:0000000001']]);
  assert.equal(queries.length, contactReads);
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
      objects: new Map([['pc_0051', OWN], ['pc_0058', OWN]]), propertyAccess: new Map(), ownScope: 'own', teamUserIds: [],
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
    if (Array.isArray(params[0])) {
      // saving: templates already in use ($2) pass, new ones need record access
      const checked = params.length > 1;
      if (checked) {
        assert.match(sql, /t\.pc_0051_id = any\(\$2\) or t\.created_by = any \(\$3::text\[\]\)/);
        assert.deepEqual(params[2], [p.actor]);
      }
      const inUse = checked ? params[1] as string[] : [];
      return { rows: params[0].filter((id) => !checked || id === ownId || inUse.includes(id)).map((id) => ({ pc_0051_id: id })) };
    }
    assert.match(sql, /t\.created_by = any \(\$2::text\[\]\)/);
    assert.deepEqual(params[1], [p.actor]);
    contentReads++;
    return { rows: params[0] === ownId ? [{ id: ownId, body: '<p>Allowed</p>' }] : [] };
  };
  t.mock.method(pool, 'query', async (sql: string, params: unknown[]) => {
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: 'email-template-test' }] };
    if (sql.includes('from meta.pc_0001 o')) return {
      rows: [['pc_0051', 'email_templates'], ['pc_0058', 'email_campaigns']].map(([object_type_id, api_name]) => (
        { object_type_id, api_name, kind: 'native', record_status: 'active', activity_types: [], associates_with: [] }))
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

  const noRead = { ...p, permissions: { ...permission, objects: new Map([['pc_0058', OWN]]) } };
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
  assert.equal(writes.length, 0);

  // a template the email already uses is no obstacle to changing the rest of it
  variant.template_id = privateId;
  for (const who of [p, noRead]) {
    writes.length = 0;
    await saveStep(campaign, '1', { variants: [{ id: '1', template_id: privateId, subject: 'New subject' }] }, who);
    assert.ok(writes.some((sql) => sql.startsWith('update auth.email_campaign_variants')));
  }
  await assert.rejects(saveStep(campaign, '1', { variants: [{ id: '1', template_id: privateId }, { template_id: '0000000053' }] }, p), { status: 400 });
  variant.template_id = null;

  associated = [privateId, ownId];
  assert.equal((await previewVariantTemplate(pool, campaign, variant, p)).problem, 'pick its email template');
  associated = [ownId];
  assert.equal((await previewVariantTemplate(pool, campaign, variant, p)).template?.id, ownId);
  await saveStep(campaign, '1', input(ownId), p);
  assert.ok(writes.some((sql) => sql.includes('meta.associate')));
});
