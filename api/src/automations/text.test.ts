import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Principal } from '../auth.js';
import type { Registry } from '../registry.js';
import type { SmsMessage, sendText } from '../sms/send.js';

// No database here: ui.mcp_request_ids (request-ids.ts) is this map
interface Kept { result: unknown; finished_at: Date | null; stale: boolean }
const kept = new Map<string, Kept>();
const { pool } = await import('../db.js');
(pool as unknown as { query: (sql: string, params: string[]) => Promise<{ rows: unknown[]; rowCount: number }> }).query = async (sql, params) => {
  if (/created_at < now\(\) - make_interval\(hours/.test(sql)) return { rows: [], rowCount: 0 };
  assert.match(sql, /ui\.mcp_request_ids/);
  const key = params.slice(0, 3).join('|');
  const row = kept.get(key);
  if (/^\s*insert/.test(sql)) {
    if (row) return { rows: [], rowCount: 0 };
    kept.set(key, { result: null, finished_at: null, stale: false });
    return { rows: [], rowCount: 1 };
  }
  if (/^\s*select/.test(sql)) return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
  if (/^\s*update/.test(sql)) kept.set(key, { result: JSON.parse(params[3]), finished_at: new Date(), stale: false });
  if (/^\s*delete/.test(sql)) kept.delete(key);
  return { rows: [], rowCount: 1 };
};

const { ApiError } = await import('../errors.js');
const { readText, textOnce, textRequestId, TEXT_SCOPES } = await import('./text.js');
const { parseConfig, scopeText } = await import('./model.js');
const { compileAutomation } = await import('./compile.js');
const { runInSandbox, stopSandboxes } = await import('./sandbox.js');
const { automationGuide } = await import('./guide.js');

after(() => stopSandboxes());
beforeEach(() => kept.clear());

const CONTACT = '00000000c1';
const principal = { actor: 'user:00000000a1', userId: '00000000a1' } as Principal;
const run = (id = '7') => ({ id, principal, ownerId: null, source: 'automation:reminder' });
const message = (o: Partial<SmsMessage> = {}): SmsMessage => ({
  id: '00000000f1', channel: 'sms', read_at: null, direction: 'outbound', body: 'Hi', status: 'queued', error: null, from_number: '+14165550100', to_number: '+14165550101',
  sent_at: '2026-12-22T15:00:00.000Z', delivered_at: null, sender: null, media: [], ...o
});
const sender = (answer: () => SmsMessage) => {
  const sent: Parameters<typeof sendText>[0][] = [];
  const send: typeof sendText = async (input) => {
    sent.push(input);
    return answer();
  };
  return { sent, send };
};
const text = (o: Record<string, unknown> = {}) => readText({ contact: CONTACT, body: 'Hi', ...o });

test('sendText takes one contact and a message, and says what is wrong', () => {
  assert.deepEqual(text(), { contactId: CONTACT, body: 'Hi' });
  assert.deepEqual(text({ to: '+14165550101' }), { contactId: CONTACT, body: 'Hi', to: '+14165550101' });
  assert.throws(() => text({ contact: [CONTACT, CONTACT] }), /one contact id, not a list/);
  assert.throws(() => text({ contact: undefined }), /needs contact/);
  assert.throws(() => text({ body: '  ' }), /needs body/);
  assert.throws(() => text({ body: 'x'.repeat(1601) }), /1601 characters; a text can have at most 1600/);
  assert.throws(() => text({ to: ['+14165550101'] }), /to is one of/);
  assert.throws(() => text({ media: 'x' }), /unknown keys: media/);
});

test('a text goes out once per run, however often the step or run is tried again', async () => {
  const { sent, send } = sender(() => message());
  const first = await textOnce(run(), text(), send);
  assert.deepEqual(first, { id: '00000000f1', status: 'queued', from_number: '+14165550100', to_number: '+14165550101', sent_at: '2026-12-22T15:00:00.000Z' });
  assert.deepEqual(await textOnce(run(), text(), send), first);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { principal, contactId: CONTACT, body: 'Hi', ownerId: null, source: 'automation:reminder' });
  // other words, another contact or another run is another text
  await textOnce(run(), text({ body: 'See you soon' }), send);
  await textOnce(run(), text({ contact: '00000000c2' }), send);
  await textOnce(run('8'), text(), send);
  assert.equal(sent.length, 4);
  assert.notEqual(textRequestId('7', text()), textRequestId('7', text({ to: '+14165550101' })));
});

test('a refusal before sending keeps its message and may be tried again', async () => {
  let ready = false;
  const { sent, send } = sender(() => {
    if (!ready) throw new ApiError(409, 'This contact opted out of text messages.', 'sms_opted_out');
    return message();
  });
  await assert.rejects(textOnce(run(), text(), send), (e: any) => e.code === 'sms_opted_out' && e.status === 409 && /opted out/.test(e.message));
  ready = true;
  assert.equal((await textOnce(run(), text(), send)).status, 'queued');
  assert.equal(sent.length, 2);
});

test('a failed text is an error with the reason, and is not sent a second time', async () => {
  const { sent, send } = sender(() => message({ status: 'failed', error: 'Twilio did not answer in time.' }));
  const failed = (e: any) => e.code === 'sms_failed' && e.status === 422 && /Twilio did not answer in time/.test(e.message) && e.details.message_id === '00000000f1';
  await assert.rejects(textOnce(run(), text(), send), failed);
  await assert.rejects(textOnce(run(), text(), send), failed);
  assert.equal(sent.length, 1);
});

test('a send that broke off is not repeated', async () => {
  const { sent, send } = sender(() => { throw new Error('connection lost'); });
  const unsure = (e: any) => e.code === 'sms_unconfirmed' && e.status === 409 && /may or may not have been sent/.test(e.message);
  await assert.rejects(textOnce(run(), text(), send), unsure);
  await assert.rejects(textOnce(run(), text(), send), unsure);
  assert.equal(sent.length, 1);
  // the process stopped while sending: the id was taken and never finished
  for (const stale of [false, true]) {
    kept.set(`${principal.actor}|automation_text|${textRequestId('9', text())}`, { result: null, finished_at: null, stale });
    await assert.rejects(textOnce(run('9'), text(), send), unsure);
  }
  assert.equal(sent.length, 1);
});

test('WhatsApp can be named with a body or a template, Signal never', () => {
  assert.deepEqual(text({ channel: 'whatsapp' }), { contactId: CONTACT, body: 'Hi', channel: 'whatsapp' });
  assert.deepEqual(text({ channel: 'sms' }), { contactId: CONTACT, body: 'Hi' });
  assert.deepEqual(text({ body: undefined, channel: 'whatsapp', template: { sid: 'HX1' } }), { contactId: CONTACT, body: '', channel: 'whatsapp', template: { sid: 'HX1', variables: {} } });
  assert.throws(() => text({ channel: 'signal' }), /automatic/);
  assert.throws(() => text({ template: { sid: 'HX1' } }), /whatsapp/);
  assert.notEqual(textRequestId('1', text()), textRequestId('1', text({ channel: 'whatsapp' })));
});

test('its scopes are object scopes, and a read-only automation cannot have them', () => {
  assert.deepEqual(TEXT_SCOPES.map(scopeText), ['contacts:read', 'sms_messages:create']);
  const reg = { byKey: new Map([['contacts', { api_name: 'contacts' }], ['sms_messages', { api_name: 'sms_messages' }]]) } as unknown as Registry;
  assert.deepEqual(parseConfig(reg, { scopes: TEXT_SCOPES.map(scopeText) }).scopes, ['contacts:read', 'sms_messages:create']);
  assert.throws(() => parseConfig(reg, { callable: { read_only: true }, scopes: TEXT_SCOPES.map(scopeText) }), /read_only cannot go with scopes that change things: sms_messages:create/);
});

// ---- the guide's examples, run in the sandbox -------------------------------------------

const example = (heading: string) => {
  const part = automationGuide('examples').split(`## ${heading}\n`)[1];
  assert.ok(part, `no example "${heading}"`);
  return part.split('```ts\n')[1].split('```')[0];
};
const runExample = async (heading: string, id: string, onOp: (op: string, args: any) => unknown) => {
  const calls: { op: string; args: any }[] = [];
  const r = await runInSandbox({
    runId: String(Math.random()), code: compileAutomation(example(heading)), ctx: { record: { id, properties: {} } }, timeoutMs: 10_000,
    onCall: async (op, args: any) => {
      calls.push({ op, args });
      if (op === 'step_begin') return { replay: false };
      if (op === 'delay') return { done: true };
      return onOp(op, args) ?? null;
    }
  });
  return { r, calls, of: (op: string) => calls.filter((c) => c.op === op).map((c) => {
    // added by the kit for the retry id (send-once.ts)
    const { __from, ...args } = c.args;
    return args;
  }) };
};
const HOUR = 3.6e6;

test('guide example: the appointment reminder texts the one contact, and follows a moved appointment', async () => {
  // two days out, then moved to in 20 hours by the time it wakes
  const starts = [48, 20];
  let reads = 0;
  const { r, of } = await runExample('A text the day before an appointment', '00000000d1', (op) => {
    if (op === 'api') {
      return { id: '00000000d1', properties: { status: 'scheduled', started_at: new Date(Date.now() + starts[reads++] * HOUR).toISOString() }, associations: { contacts: [{ id: CONTACT, labels: [], properties: { first_name: 'Sam' } }] } };
    }
    if (op === 'send_text') return { id: '00000000f1', status: 'queued' };
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(of('delay').length, 1);
  assert.equal(of('send_text').length, 1);
  const sent = readText(of('send_text')[0]);
  assert.equal(sent.contactId, CONTACT);
  assert.match(sent.body, /^Hi Sam, this is Acme\. A reminder of your appointment on \w{3}, \w{3} \d/);
});

test('guide example: the reminder skips a contact who opted out', async () => {
  const { r } = await runExample('A text the day before an appointment', '00000000d1', (op) => {
    if (op === 'api') return { properties: { status: 'scheduled', started_at: new Date(Date.now() + 5 * HOUR).toISOString() }, associations: { contacts: [{ id: CONTACT, properties: {} }] } };
    if (op === 'send_text') throw new ApiError(409, 'This contact opted out of text messages.', 'sms_opted_out');
  });
  assert.deepEqual(r.ok && r.value, { skipped: 'This contact opted out of text messages.' });
});

test('guide example: an incoming text notifies the owner, or the fallback when no contact has the number', async () => {
  const arrive = (contacts: unknown[]) => runExample('Tell the owner when a text arrives', '00000000f2', (op) =>
    op === 'api' ? { id: '00000000f2', properties: { body: 'Running late', from_number: '+14165550101' }, ...(contacts.length ? { associations: { contacts } } : {}) } : { ids: ['1'] });
  const known = await arrive([{ id: CONTACT, labels: [], properties: { name: 'Sam Lee', owner: '00000000a2' } }]);
  assert.equal(known.r.ok, true, JSON.stringify(known.r));
  assert.deepEqual(known.of('notify'), [{ to: ['00000000a2'], subject: 'Text message: Sam Lee', text: 'Running late', link: `/objects/contacts/${CONTACT}` }]);
  const unknown = await arrive([]);
  assert.deepEqual(unknown.of('notify'), [{ to: ['<user id>'], subject: 'Text message: +14165550101', text: 'Running late', link: '/objects/sms_messages/00000000f2' }]);
});
