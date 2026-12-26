import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { FULL_OBJECT_ACCESS, type ObjectPermission, type Principal } from './auth.js';

// Signing, cloning and snippets against a real schema. Needs PCRM_TEST_DB=1 and
// a throwaway migrated database (db/test-local.sh): it leaves rows behind.
// Without a renderer the signed PDF itself is not printed (it is logged); the
// page it is printed from is checked.
const skip = process.env.PCRM_TEST_DB !== '1';

const { pool, withTx } = await import('./db.js');
const { getObject, getProperty } = await import('./registry.js');
const { createRecord, updateRecord } = await import('./records.js');
const { createTemplate, publishTemplate } = await import('./templates.js');
const signing = await import('./signing.js');
const { copyCloneContent } = await import('./clone-content.js');
const { renderSnippet } = await import('./snippets.js');

const admin: Principal = { keyId: null, name: 'Admin', scopes: new Set(['admin', 'read', 'write', 'schema']), userId: null, actor: 'system:test', permissions: null };
const ev = { ip: '203.0.113.9', userAgent: 'test' };
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const make = async (object: string, values: Record<string, unknown>) => {
  const obj = await getObject(object);
  return withTx({ principal: admin }, (c) => createRecord(c, obj, admin, values));
};
const change = async (object: string, id: string, values: Record<string, unknown>) => {
  const obj = await getObject(object);
  await withTx({ principal: admin }, (c) => updateRecord(c, obj, admin, id, values));
};

// a role: these objects, and these properties hidden ("object.property")
async function role(objects: Record<string, Partial<ObjectPermission>>, hide: string[], userId: string | null = null): Promise<Principal> {
  const access = new Map<string, ObjectPermission>();
  for (const [name, o] of Object.entries(objects)) access.set((await getObject(name)).object_type_id, { ...FULL_OBJECT_ACCESS, ...o });
  const propertyAccess = new Map<string, 'hidden' | 'read_only'>();
  for (const h of hide) {
    const [object, property] = h.split('.');
    propertyAccess.set(getProperty(await getObject(object), property)!.pc_0002_id, 'hidden');
  }
  return {
    keyId: null, name: 'Rep', scopes: new Set(['read', 'write']), userId, actor: 'user:0000000009',
    permissions: { objects: access, propertyAccess, ownScope: 'all' as never, teamUserIds: [], granted: new Set(), sharingRules: [], knowledgeAccess: 'none' }
  };
}

let n = 0;
async function request(roles: { key: string; order: number }[]) {
  n++;
  const template = await createTemplate(admin, {
    name: `Agreement ${n}`, object: 'signing_requests',
    source: '<p>Price {{ deal.amount }}</p>{% for q in queries.d %}<p>Query {{ q.amount }}</p>{% endfor %}{% for s in signer_list %}<p>{{ s.role }}: {% if s.signed %}signed by {{ s.name }}{% endif %}</p>{% endfor %}',
    queries: { d: { sql: 'select amount from deals order by created_at desc limit 1' } }
  });
  await publishTemplate(admin, template.id);
  const flow = await signing.saveFlow(admin, null, {
    name: `Flow ${n}`, config: { template_id: template.id, save_to: ['deals'], roles: roles.map((r) => ({ ...r, label: r.key, kind: 'external' })) }
  });
  const deal = await make('deals', { name: `Deal ${n}`, amount: 100 });
  const signers: Record<string, { contact_id: string }> = {};
  for (const r of roles) signers[r.key] = { contact_id: await make('contacts', { first_name: r.key, email: `${r.key}${n}-${Date.now()}@example.com` }) };
  const sent = await signing.sendRequest(admin, { flow_id: flow.id, deals: [deal], signers });
  const key = Object.fromEntries(sent.signers.map((s) => [s.role, s.link!.split('#')[1]]));
  return { id: sent.id, deal, key, flow: flow.id, contacts: signers };
}
const signAs = async (key: string, name: string, sha: string | null) =>
  signing.publicSign(key, { name, signature_png: png, consent: true, document_sha256: sha }, ev);

after(async () => {
  await pool.end();
});

test('a record changed after the first signature does not change what later signers and the PDF show', { skip }, async () => {
  const q = await request([{ key: 'buyer', order: 1 }, { key: 'guarantor', order: 2 }]);
  // nobody has signed: a change still shows, and an old page cannot be signed
  const first = await signing.publicView(q.key.buyer);
  assert.match(first.document_html!, /Price 100/);
  await change('deals', q.deal, { amount: 200 });
  await assert.rejects(signAs(q.key.buyer, 'Ann', first.document_sha256), /changed since you opened it/);
  const again = await signing.publicView(q.key.buyer);
  assert.match(again.document_html!, /Price 200/);
  await signAs(q.key.buyer, 'Ann', again.document_sha256);

  await change('deals', q.deal, { amount: 999 });
  const second = await signing.publicView(q.key.guarantor);
  assert.match(second.document_html!, /Price 200/);
  assert.match(second.document_html!, /Query 200/);
  assert.doesNotMatch(second.document_html!, /999/);
  // the first signature is in it
  assert.match(second.document_html!, /signed by Ann/);
  await signAs(q.key.guarantor, 'Bob', second.document_sha256);

  const done = await signing.currentDocument(await signing.loadRequest(pool, q.id));
  assert.match(done.html, /Price 200/);
  assert.match(done.html, /signed by Ann/);
  assert.match(done.html, /signed by Bob/);
});

test('a request someone had signed before this version keeps what the next signer sees', { skip }, async () => {
  const q = await request([{ key: 'buyer', order: 1 }, { key: 'guarantor', order: 2 }, { key: 'witness', order: 3 }]);
  // signed the old way: no data was kept
  await pool.query(`update crm.pc_0068 set status = '{signed}', signature = $2, signed_name = 'Ann', signed_at = now() where request_id = $1 and role = 'buyer'`, [q.id, png]);
  await pool.query(`update crm.pc_0068 set status = '{ready}' where request_id = $1 and role = 'guarantor'`, [q.id]);
  const second = await signing.publicView(q.key.guarantor);
  await signAs(q.key.guarantor, 'Bob', second.document_sha256);
  await change('deals', q.deal, { amount: 999 });
  assert.match((await signing.publicView(q.key.witness)).document_html!, /Price 100/);
});

test('two people signing at once: the second, who read other data, is asked to reload', { skip }, async () => {
  const q = await request([{ key: 'buyer', order: 1 }, { key: 'guarantor', order: 1 }]);
  const r = await signing.loadRequest(pool, q.id);
  const a = await signing.currentDocument(r);
  await change('deals', q.deal, { amount: 999 });
  const b = await signing.currentDocument(r);
  await withTx({ actor: 'public' }, (c) => signing.keepData(c, q.id, a));
  await assert.rejects(withTx({ actor: 'public' }, (c) => signing.keepData(c, q.id, b)), /changed since you opened it/);
  assert.match((await signing.currentDocument(r)).html, /Price 100/);
});

test('preparing a request leaves out what the caller may not read', { skip }, async () => {
  const q = await request([{ key: 'buyer', order: 1 }]);
  const contact = q.contacts.buyer.contact_id;
  await withTx({ principal: admin }, (c) => c.query(`select meta.associate('pc_0012', $1, 'pc_0010', $2)`, [q.deal, contact]));
  const all = await signing.prepareSend(admin, q.flow, 'deals', q.deal);
  assert.match(all.records.contacts[0].email!, /@example\.com$/);

  const noEmail = await role({ signing_flows: {}, deals: {}, contacts: {} }, ['contacts.email']);
  const [c] = (await signing.prepareSend(noEmail, q.flow, 'deals', q.deal)).records.contacts;
  assert.deepEqual([c.id, c.email, c.email_hidden], [contact, null, true]);

  const noContacts = await role({ signing_flows: {}, deals: {} }, []);
  assert.deepEqual((await signing.prepareSend(noContacts, q.flow, 'deals', q.deal)).records.contacts, []);
  await assert.rejects(signing.prepareSend(noContacts, q.flow, 'contacts', contact), /cannot read contacts/);

  // staff answers read from properties
  const flow = (hide: string[]) => role({ signing_flows: {}, deals: {} }, hide);
  await pool.query(`update crm.pc_0066 set config = (config::jsonb || $2::jsonb)::text where pc_0066_id = $1`,
    [q.flow, JSON.stringify({ prefill_fields: ['price'], mappings: [{ field: 'price', object: 'deals', property: 'amount' }] })]);
  assert.deepEqual((await signing.prepareSend(await flow([]), q.flow, 'deals', q.deal)).prefill, { price: 100 });
  assert.deepEqual((await signing.prepareSend(await flow(['deals.amount']), q.flow, 'deals', q.deal)).prefill, {});
});

test('cloning a template never puts published code the caller cannot see in the draft', { skip }, async () => {
  const t = await createTemplate(admin, { name: 'Published only', object: 'quotes', source: '<p>secret</p>' });
  await publishTemplate(admin, t.id);
  await pool.query('update crm.pc_0057 set draft_source = null where pc_0057_id = $1', [t.id]);
  const copy = async (p: Principal) => {
    const id = await make('document_templates', { name: 'Copy' });
    await withTx({ principal: admin }, (c) => copyCloneContent(c, 'document_templates', t.id, id, p));
    return (await pool.query('select draft_source from crm.pc_0057 where pc_0057_id = $1', [id])).rows[0].draft_source;
  };
  assert.equal(await copy(admin), '<p>secret</p>');
  assert.equal(await copy(await role({ document_templates: {} }, [])), '<p>secret</p>');
  assert.equal(await copy(await role({ document_templates: {} }, ['document_templates.source'])), null);
});

test('snippets: a hidden property of your own user uses its fallback, your name still fills in', { skip }, async () => {
  const id = await make('users', { first_name: 'Ann', email: `ann${Date.now()}@example.com`, timezone: 'America/Toronto', user_type: 'regular' }).catch(() =>
    make('users', { first_name: 'Ann', email: `ann${Date.now()}@example.com`, timezone: 'America/Toronto' }));
  const text = '{{me.first_name}} {{me.timezone|none}} {{me.status|none}}';
  assert.equal(await renderSnippet(await role({ users: {} }, [], id), text), 'Ann America/Toronto Active');
  assert.equal(await renderSnippet(await role({ users: {} }, ['users.timezone', 'users.status'], id), text), 'Ann none none');
  // a role without access to users
  assert.equal(await renderSnippet(await role({}, [], id), text), 'Ann America/Toronto none');
});
