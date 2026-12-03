import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allSigned, certificateHtml, readFlowConfig, readyNow, snapshotTemplate, withCertificate, type RecipientRow, type RequestRow } from './signing.js';

const role = (o: Record<string, unknown>) => ({ key: 'customer', label: 'Customer', kind: 'external', order: 1, ...o });

test('flow settings: defaults, roles, form rules', () => {
  const c = readFlowConfig({ template_id: 'abcdef0123', roles: [role({})] });
  assert.equal(c.form_id, null);
  assert.equal(c.review_required, false);
  assert.equal(c.link_expiry_days, 30);
  assert.deepEqual(c.save_to, ['contacts']);
  assert.match(c.consent_text, /electronically/);
  assert.equal(c.roles[0].fills_form, false);

  assert.throws(() => readFlowConfig({ roles: [] }), /at least one signer/);
  assert.throws(() => readFlowConfig({ roles: [role({}), role({})] }), /Two signers use the key "customer"/);
  assert.throws(() => readFlowConfig({ roles: [role({ key: 'Bad Key' })] }), /lowercase/);
  assert.throws(() => readFlowConfig({ review_required: true, roles: [role({})] }), /review needs a form/);
  assert.throws(() => readFlowConfig({ form_id: 'abcdef0123', roles: [role({})] }), /exactly one outside signer fills it in/);
  assert.throws(() => readFlowConfig({ roles: [role({ fills_form: true })] }), /No form is picked/);
  assert.throws(() => readFlowConfig({ form_id: 'abcdef0123', roles: [role({ kind: 'internal', fills_form: true })] }), /only an outside signer/);
  assert.throws(
    () => readFlowConfig({ form_id: 'abcdef0123', roles: [role({ order: 2, fills_form: true }), role({ key: 'us', kind: 'internal', order: 1 })] }),
    /among the first to sign/
  );
  assert.throws(() => readFlowConfig({ roles: [role({})], save_to: ['tickets'] }), /save_to/);
  assert.throws(() => readFlowConfig({ roles: [role({})], link_expiry_days: 0 }), /1 to 365/);
  assert.throws(() => readFlowConfig({ roles: [role({})], mappings: [{ field: 'a', object: 'deals', property: 'b' }] }), /has a form/);
  assert.throws(() => readFlowConfig('{nope'), /valid JSON/);
});

test('flow settings: the three shapes from the plan read cleanly', () => {
  // 1. form, review, customer only, saved on the contact
  const one = readFlowConfig({ form_id: 'f0000000a1', template_id: 'f0000000b1', review_required: true, save_to: ['contacts'], roles: [role({ fills_form: true })] });
  assert.equal(one.review_required, true);
  // 2. form, then countersigned by us, saved on the company
  const two = readFlowConfig({
    form_id: 'f0000000a1', template_id: 'f0000000b1', save_to: ['companies'],
    roles: [role({ fills_form: true }), { key: 'profitpad', label: 'ProfitPad', kind: 'internal', order: 2 }]
  });
  assert.deepEqual(two.roles.map((r) => [r.key, r.kind, r.order]), [['customer', 'external', 1], ['profitpad', 'internal', 2]]);
  // 3. staff prefill from the deal, saved on deal, company and contact
  const three = readFlowConfig({
    form_id: 'f0000000a1', template_id: 'f0000000b1', save_to: ['deals', 'companies', 'contacts'], prefill_fields: ['amount'],
    mappings: [{ field: 'amount', object: 'deals', property: 'amount' }], roles: [role({ fills_form: true })]
  });
  assert.deepEqual(three.prefill_fields, ['amount']);
  assert.throws(
    () => readFlowConfig({ form_id: 'f0000000a1', roles: [role({ fills_form: true })], mappings: [
      { field: 'a', object: 'deals', property: 'amount' }, { field: 'b', object: 'deals', property: 'amount' }] }),
    /Two form fields are saved to deals.amount/
  );
});

test('signing order: lowest unsigned group signs together, nobody after a decline', () => {
  const rows = [
    { id: 'a', order: 1, status: 'waiting' },
    { id: 'b', order: 1, status: 'waiting' },
    { id: 'c', order: 2, status: 'waiting' }
  ];
  assert.deepEqual(readyNow(rows), ['a', 'b']);
  assert.deepEqual(readyNow([{ ...rows[0], status: 'signed' }, { ...rows[1], status: 'ready' }, rows[2]]), []);
  assert.deepEqual(readyNow([{ ...rows[0], status: 'signed' }, { ...rows[1], status: 'signed' }, rows[2]]), ['c']);
  assert.deepEqual(readyNow([{ ...rows[0], status: 'declined' }, rows[1], rows[2]]), []);
  assert.equal(allSigned(rows.map((r) => ({ ...r, status: 'signed' }))), true);
  assert.equal(allSigned([]), false);
});

const request = (o: Partial<RequestRow> = {}): RequestRow => ({
  id: 'r000000001', name: 'Credit <application>', owner: null, status: 'awaiting_signatures', flow_id: null, flow_config: null, prefill: null,
  answers: null, review_note: null, template_id: 'f0000000b1', template_source: '<p>{{ answers.x }}</p>', template_queries: null,
  template_page: '{"page_size":"a4","orientation":"portrait","page_margin":"10mm"}', sent_at: new Date('2026-12-01T10:00:00Z'), submitted_at: null,
  fixed_at: new Date('2026-12-01T11:00:00Z'), completed_at: null, expires_at: null, final_file_id: null, final_sha256: null, decline_reason: null,
  ended_by: null, ended_at: null, record_status: 'active', ...o
});

test('the fixed document draws from the copy on the request, never the live template', () => {
  const t = snapshotTemplate(request());
  assert.equal(t.source, '<p>{{ answers.x }}</p>');
  assert.equal(t.page_size, 'a4');
  assert.equal(t.object, 'signing_requests');
  assert.throws(() => snapshotTemplate(request({ template_source: null })), /not been fixed/);
});

test('certificate: every signer, escaped, after the document', () => {
  const signer: RecipientRow = {
    id: 's1', request_id: 'r000000001', role: 'customer', role_label: 'Customer', kind: 'external', order: 1, fills_form: true, contact_id: null,
    user_id: null, name: 'Ann <b>', email: 'ann@example.com', status: 'signed', public_key: 'k', signing_fields: null, signed_fields: null,
    signature: 'data:image/png;base64,iVBORw0KGgo=', signed_name: 'Ann "A"', viewed_at: new Date(), signed_at: new Date(), signer_ip: '203.0.113.9',
    user_agent: 'UA', consent_text: 'I agree', document_sha256: 'abc', decline_reason: null
  };
  const cert = certificateHtml(request(), [signer], 'deadbeef');
  assert.match(cert, /Certificate of completion/);
  assert.match(cert, /Credit &lt;application&gt;/);
  assert.match(cert, /Ann &quot;A&quot;/);
  assert.match(cert, /deadbeef/);
  assert.match(cert, /203\.0\.113\.9/);
  assert.match(cert, /I agree/);
  assert.equal(withCertificate('<html><body><p>doc</p></body></html>', '<x>'), '<html><body><p>doc</p><x></body></html>');
  assert.equal(withCertificate('<p>doc</p>', '<x>'), '<p>doc</p><x>');
});
