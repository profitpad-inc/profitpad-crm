import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import Fastify from 'fastify';
import type { Principal } from '../auth.js';

// WhatsApp and Signal from end to end, with a stand-in for Twilio and one for
// signal-cli. Needs PCRM_TEST_DB=1 and a throwaway migrated database
// (db/test-local.sh): it leaves rows behind. Nobody is messaged.
const skip = process.env.PCRM_TEST_DB !== '1';
process.env.MASTER_ENCRYPTION_KEY ??= randomBytes(32).toString('base64');
process.env.PUBLIC_API_URL = 'https://crm.test';
process.env.FILES_DIR = mkdtempSync(path.join(tmpdir(), 'pcrm-channels-'));

const OURS_SMS = '+16475550100';
const OURS_WA = '+16475550101';
const OURS_SIGNAL = '+16475550102';
const PHONE = '+14169671111';
const UUID = '11111111-1111-4111-8111-111111111111';
const HIDDEN = '33333333-3333-4333-8333-333333333333';
const HX = `HX${'a'.repeat(32)}`;

// ---- the stand-ins ----
const twilio: { url: string; form: URLSearchParams; json: any }[] = [];
const signal: { method: string; params: any }[] = [];
let signalFails: string | null = null;
let cliVersion = '0.14.11';
// what Twilio says about the WhatsApp sender, and the templates' category
let sender: Record<string, unknown> = { status: 'ONLINE', properties: { quality_rating: 'HIGH' } };
let category = 'UTILITY';
// the numbers registered in signal-cli, and what the next registration calls answer
let accounts: string[] = [];
const says: string[] = [];
let events: ServerResponse | null = null;
let lastEventId: string | undefined;
let stamp = 1000;
const read = async (req: IncomingMessage) => { let b = ''; for await (const c of req) b += c; return b; };
const server = createServer(async (req, res) => {
  const url = req.url!;
  const body = await read(req);
  const json = (v: unknown, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
  if (url.startsWith('/api/v1/events')) {
    lastEventId = req.headers['last-event-id'] as string | undefined;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(':\n\n');
    events = res;
    return;
  }
  if (url === '/signal.txt') { res.writeHead(200); res.end('0.14.12\n'); return; }
  if (url === '/api/v1/rpc') {
    const { method, params, id } = JSON.parse(body);
    signal.push({ method, params });
    if (signalFails === 'too old' && method === 'send') return json({ id, error: { code: -1, message: 'StatusCode: 499 (DeprecatedVersionException)' } });
    if (signalFails && signalFails !== 'too old') return json({ jsonrpc: '2.0', id, error: { code: -1, message: 'Failed to send message', data: { response: { results: [{ type: signalFails }] } } } });
    if (['register', 'verify', 'updateProfile'].includes(method) && says.length) {
      const message = says.shift()!;
      if (message) return json({ id, error: { code: -1, message, data: null } });
    }
    if (method === 'version') return json({ id, result: { version: cliVersion } });
    if (method === 'listAccounts') return json({ id, result: accounts.map((number) => ({ number, aci: '77777777-7777-4777-8777-777777777777' })) });
    if (method === 'deleteLocalAccountData') accounts = accounts.filter((a) => a !== params.account);
    if (method === 'verify') accounts.push(params.account);
    if (['register', 'verify', 'updateProfile', 'deleteLocalAccountData'].includes(method)) return json({ id, result: {} });
    if (method === 'getAttachment') return json({ id, result: { data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64') } });
    if (method === 'startLink') return json({ id, result: { deviceLinkUri: 'sgnl://linkdevice?uuid=X&pub_key=Y' } });
    if (method === 'finishLink') return json({ id, result: { number: OURS_SIGNAL, aci: '22222222-2222-4222-8222-222222222222' } });
    return json({ id, result: { timestamp: ++stamp, results: [{ type: 'SUCCESS', recipientAddress: { uuid: UUID, number: PHONE } }] } });
  }
  twilio.push({ url, form: new URLSearchParams(body), json: body.startsWith('{') ? JSON.parse(body) : null });
  if (url.startsWith('/v1/ContentAndApprovals')) return json({ contents: [{ sid: HX, friendly_name: 'Visit', language: 'en', variables: { 1: 'Ana' }, types: { 'twilio/text': { body: 'Hi {{1}}, are you free?' } }, approval_requests: { status: 'approved', category } }] });
  if (url.startsWith('/v2/Channels/Senders/')) return json({ sid: 'XE1' }, 202);
  if (url.startsWith('/v2/Channels/Senders')) return json({ senders: [{ sid: 'XE1', ...sender, sender_id: `whatsapp:${OURS_WA}`, webhook: { callback_url: 'https://old.test', fallback_url: 'https://keep.test' } }], meta: {} });
  json({ sid: `SM${randomBytes(16).toString('hex')}`, status: 'queued' }, 201);
});

const { pool, withTx } = await import('../db.js');
const { ApiError } = await import('../errors.js');
const { seal } = await import('../secret-box.js');
const { saveFileBytes } = await import('../files.js');
const { smsRoutes } = await import('./routes.js');
const { channelRoutes, handleSignal } = await import('./channel-routes.js');
const { handleInbound, handleStatus, contactThread, sendText } = await import('./send.js');
const { startSignal } = await import('./signal.js');
const { checkWhatsApp } = await import('./whatsapp-health.js');
const { forgetTemplates } = await import('./whatsapp.js');
const { startSaveMedia } = await import('./save-media.js');
const { sendDueTexts } = await import('./scheduled.js');

let me: Principal;
let ana = '';
let secret = '';
let stop = () => undefined as void;
const app = Fastify();
app.addHook('onRequest', async (req) => { req.principal = me; });
app.setErrorHandler((err, _req, reply) => reply.code(err instanceof ApiError ? err.status : 500).send({ message: (err as Error).message, code: (err as { code?: string }).code }));
const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => {
  const r = await app.inject({ method, url, ...(payload ? { payload } : {}) });
  return { status: r.statusCode, body: r.body ? r.json() : null };
};
const send = (body: object, contact = ana) => call('POST', `/v1/contacts/${contact}/sms`, body);
const until = async (ok: () => unknown) => { for (let i = 0; i < 100; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 30)); } assert.fail('it did not happen in time'); };
const contact = (id: string) => pool.query('select * from crm.pc_0010 where pc_0010_id = $1', [id]).then((r) => r.rows[0]);

before(async () => {
  if (skip) return;
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.TWILIO_API_URL = base;
  process.env.PCRM_SIGNAL_URL = base;
  process.env.PCRM_SIGNAL_WANTED_URL = `${base}/signal.txt`;
  const updates = mkdtempSync(path.join(tmpdir(), 'pcrm-updates-'));
  process.env.PCRM_UPDATE_DIR = updates;
  process.env.PCRM_UPDATE_STATUS_FILE = path.join(updates, 'status.json');
  await app.register(smsRoutes);
  await app.register(channelRoutes);
  // the numbers of another run would be on its contacts too
  await withTx({ actor: 'system:test', source: 'sms' }, async (c) => {
    await c.query("update crm.pc_0010 set phone = null, signal_id = null where phone @> jsonb_build_array(jsonb_build_object('value', $1::text)) or signal_id is not null", [PHONE]);
    const user = (await c.query("insert into crm.pc_0000 (name) values ('Sender') returning pc_0000_id as id")).rows[0].id;
    ana = (await c.query("insert into crm.pc_0010 (first_name, phone) values ('Ana', $1) returning pc_0010_id as id", [JSON.stringify([{ value: PHONE }])])).rows[0].id;
    secret = (await c.query("insert into crm.pc_0010 (first_name, signal_id) values ('Hidden', $1) returning pc_0010_id as id", [HIDDEN])).rows[0].id;
    me = { keyId: null, name: 'Sender', scopes: new Set(['read', 'write', 'admin']), userId: user, actor: `user:${user}`, permissions: null };
  });
  await pool.query("update auth.twilio_account set account_sid = $1, auth_token = $2, token_hint = 'aaaa'", [`AC${'a'.repeat(32)}`, seal('b'.repeat(32))]);
  await pool.query('update auth.sms_settings set enabled = true, from_number = $1', [OURS_SMS]);
  await pool.query("update auth.message_channels set enabled = true, number = $1 where channel = 'whatsapp'", [OURS_WA]);
  await pool.query("update auth.message_channels set enabled = true, number = $1, last_event_id = null where channel = 'signal'", [OURS_SIGNAL]);
});
after(async () => {
  stop();
  if (!skip) await pool.query('update auth.message_channels set enabled = false, number = null, account_id = null, last_event_id = null');
  if (!skip) { await pool.query('update auth.sms_settings set enabled = false, from_number = null'); await pool.query('update auth.twilio_account set account_sid = null, auth_token = null, token_hint = null'); }
  events?.end();
  server.closeAllConnections();
  server.close();
  await app.close();
  await pool.end();
});

test('WhatsApp needs a template until they write, then takes words for 24 hours', { skip }, async () => {
  const early = await send({ body: 'Hello', channel: 'whatsapp' });
  assert.deepEqual([early.status, early.body.code], [409, 'whatsapp_window']);

  assert.deepEqual((await call('GET', '/v1/sms/whatsapp-templates')).body.results.map((t: any) => t.name), ['Visit']);
  // nobody said she agreed, and she never wrote
  const template = { sid: HX, variables: { 1: 'Ana' } };
  const asks = async () => (await contactThread(me, ana, {})).channels.find((c) => c.channel === 'whatsapp')!.ask;
  assert.equal(await asks(), true);
  assert.equal((await send({ channel: 'whatsapp', template })).body.code, 'whatsapp_permission');
  const t = await send({ channel: 'whatsapp', template, agreed: true });
  assert.equal(await asks(), false, 'asked once');
  assert.deepEqual([(await contact(ana)).whatsapp_opt_in, (await contact(ana)).whatsapp_opt_in_source], [['true'], 'Sender said the contact agreed']);
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.deepEqual([t.body.channel, t.body.body, t.body.from_number, t.body.to_number], ['whatsapp', 'Hi Ana, are you free?', OURS_WA, PHONE]);
  const sent = twilio.at(-1)!.form;
  assert.deepEqual([sent.get('To'), sent.get('From'), sent.get('ContentSid'), sent.get('ContentVariables'), sent.get('Body')], [`whatsapp:${PHONE}`, `whatsapp:${OURS_WA}`, HX, '{"1":"Ana"}', null]);

  await handleInbound({ MessageSid: 'SMwa1', From: `whatsapp:${PHONE}`, To: `whatsapp:${OURS_WA}`, Body: 'Yes!', NumMedia: '0' });
  assert.equal(await handleInbound({ MessageSid: 'SMwa1', From: `whatsapp:${PHONE}`, To: `whatsapp:${OURS_WA}`, Body: 'Yes!' }), false, 'once only');
  const page = await contactThread(me, ana, {});
  assert.equal(page.channel, 'whatsapp', 'they wrote there last');
  assert.deepEqual(page.channels.map((c) => [c.channel, c.used]), [['sms', false], ['whatsapp', true], ['signal', false]]);
  assert.ok(new Date(page.channels[1]!.numbers[0]!.window_until!) > new Date());
  assert.deepEqual(page.results.map((m) => [m.channel, m.direction]), [['whatsapp', 'outbound'], ['whatsapp', 'inbound']]);

  const free = await send({ body: 'Great', channel: 'whatsapp' });
  assert.equal(free.status, 200);
  assert.equal(twilio.at(-1)!.form.get('Body'), 'Great', 'no line about STOP');
  await handleStatus({ MessageSid: (await pool.query('select twilio_sid from crm.pc_0069 where pc_0069_id = $1', [free.body.id])).rows[0].twilio_sid, MessageStatus: 'read' }, null);
  const after = (await contactThread(me, ana, {})).results.at(-1)!;
  assert.equal(after.status, 'delivered');
  assert.ok(after.read_at);
});

test('WhatsApp: not by automations or keys, no marketing to the US, and a pause when the number is in trouble', { skip }, async () => {
  const template = { sid: HX, variables: { 1: 'Ana' } };
  for (const principal of [{ ...me, automation: 'x' } as unknown as Principal, { ...me, keyId: 'k' } as unknown as Principal]) {
    await assert.rejects(sendText({ principal, contactId: ana, body: '', channel: 'whatsapp', template, source: 'x' }), { code: 'whatsapp_by_hand' });
  }
  const reminder = { principal: { ...me, userId: null }, contactId: ana, body: '', channel: 'whatsapp', template, source: 'booking_page', automatic: true, booking: true };
  assert.equal((await sendText(reminder)).channel, 'whatsapp', 'a meeting reminder may');

  const american = await withTx({ actor: 'system:test', source: 'sms' }, async (c) => (await c.query(
    `insert into crm.pc_0010 (first_name, phone, whatsapp_opt_in) values ('Joe', '[{"value": "+12125550123"}]', '{true}') returning pc_0010_id as id`)).rows[0].id);
  category = 'MARKETING';
  forgetTemplates();
  assert.match((await send({ channel: 'whatsapp', template }, american)).body.message, /United States/);
  assert.equal((await send({ channel: 'whatsapp', template })).status, 200, 'Canada is fine');
  await assert.rejects(sendText(reminder), /Utility/);
  category = 'UTILITY';
  forgetTemplates();
  assert.equal((await send({ channel: 'whatsapp', template }, american)).status, 200);

  const state = async () => (await call('GET', '/v1/sms/channels')).body.whatsapp.paused;
  sender = { status: 'ONLINE', properties: { quality_rating: 'LOW' } };
  await checkWhatsApp();
  assert.equal(await state(), 'quality');
  assert.equal((await send({ channel: 'whatsapp', template })).body.code, 'whatsapp_paused');
  sender = { status: 'ONLINE', properties: { quality_rating: 'HIGH' } };
  await checkWhatsApp();
  assert.equal(await state(), null, 'ends by itself');
  sender = { status: 'OFFLINE' };
  await checkWhatsApp();
  assert.equal(await state(), 'offline');
  // a lock reported by a message stays until an admin looks at it
  const m = (await pool.query("select pc_0069_id as id from crm.pc_0069 where channel[1] = 'whatsapp' and direction[1] = 'outbound' order by created_at desc limit 1")).rows[0].id;
  sender = { status: 'ONLINE' };
  await handleStatus({ MessageStatus: 'undelivered', MessageSid: 'SMx', ErrorCode: '63112' }, m);
  await checkWhatsApp();
  assert.equal(await state(), 'locked');
  assert.equal((await call('POST', '/v1/sms/channels/whatsapp/check')).body.whatsapp.paused, null);
});

test('WhatsApp usernames: kept with the number, and enough without it', { skip }, async () => {
  const ID = `CA.${'Ab1'.repeat(30)}`;
  await handleInbound({ MessageSid: 'SMu1', From: `whatsapp:${PHONE}`, ExternalUserId: `whatsapp:${ID}`, To: `whatsapp:${OURS_WA}`, Body: 'Hi' });
  assert.equal((await contact(ana)).whatsapp_id, ID);
  const numbers = async (id: string) => (await contactThread(me, id, {})).channels.find((c) => c.channel === 'whatsapp')!.numbers.map((n) => n.value);
  assert.deepEqual(await numbers(ana), [PHONE], 'the ID is not a second number to pick');
  await new Promise((r) => setTimeout(r, 5));
  await handleInbound({ MessageSid: 'SMu2', From: `whatsapp:${ID}`, ExternalUserId: `whatsapp:${ID}`, To: `whatsapp:${OURS_WA}`, Body: 'Now hidden' });
  assert.deepEqual(await numbers(ana), [ID, PHONE]);
  assert.equal((await contactThread(me, ana, {})).results.at(-1)!.body, 'Now hidden');
  assert.equal((await send({ body: 'Hello', channel: 'whatsapp', to: ID })).status, 200);
  assert.equal(twilio.at(-1)!.form.get('To'), `whatsapp:${ID}`);

  // nobody has this one until someone writes it on a contact
  const other = `CA.${'Zz9'.repeat(10)}`;
  await handleInbound({ MessageSid: 'SMu3', From: `whatsapp:${other}`, To: `whatsapp:${OURS_WA}`, Body: 'Who am I' });
  const zoe = await withTx({ actor: 'system:test', source: 'sms' }, async (c) => (await c.query("insert into crm.pc_0010 (first_name, whatsapp_id) values ('Zoe', $1) returning pc_0010_id as id", [other])).rows[0].id);
  const page = await contactThread(me, zoe, {});
  assert.deepEqual([page.results.map((m) => m.body), page.channel, page.channels.find((c) => c.channel === 'whatsapp')!.ask], [['Who am I'], 'whatsapp', false]);
});

test('attachments on WhatsApp: one at a time, a PDF as itself, no GIF', { skip }, async () => {
  const jpg = await saveFileBytes(me, 'a.jpg', 'image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
  const gif = await saveFileBytes(me, 'a.gif', 'image/gif', Buffer.from('GIF89a......'));
  const pdf = await saveFileBytes(me, 'Quote.pdf', 'application/pdf', Buffer.from('%PDF-1.4 x'));
  const mp3 = await saveFileBytes(me, 'v.mp3', 'audio/mpeg', Buffer.from('ID3.........'));
  assert.match((await send({ body: '', files: [jpg, pdf], channel: 'whatsapp' })).body.message, /one attachment/);
  assert.match((await send({ body: '', files: [gif], channel: 'whatsapp' })).body.message, /GIF/);
  assert.match((await send({ body: 'Listen', files: [mp3], channel: 'whatsapp' })).body.message, /voice note/);
  const r = await send({ body: 'The quote', files: [pdf], channel: 'whatsapp' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.media.map((m: any) => m.content_type), ['application/pdf']);
  assert.match(twilio.at(-1)!.form.get('MediaUrl')!, new RegExp(`^https://crm.test/v1/files/${pdf}/raw`));
  assert.equal(r.body.body, 'The quote', 'no public link');

  const s = await send({ body: 'Both', files: [jpg, pdf], channel: 'signal' });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.deepEqual(signal.at(-1)!.params.attachments.map((x: string) => x.split(',')[0]), ['data:image/jpeg;filename=a.jpg;base64', 'data:application/pdf;filename=Quote.pdf;base64']);
});

test('SMS goes on as before, and STOP counts for its own channel', { skip }, async () => {
  const r = await send({ body: 'By text' });
  assert.deepEqual([r.body.channel, r.body.body], ['sms', 'By text\nReply STOP to opt out.'], 'WhatsApp messages do not count as the first text');
  assert.equal(twilio.at(-1)!.form.get('To'), PHONE);

  await handleInbound({ MessageSid: 'SMwa2', From: `whatsapp:${PHONE}`, To: `whatsapp:${OURS_WA}`, Body: 'STOP' });
  assert.equal((await send({ body: 'Hi', channel: 'whatsapp' })).body.code, 'sms_opted_out');
  assert.equal((await send({ body: 'Hi' })).status, 200);
  const page = await contactThread(me, ana, {});
  assert.equal(page.opted_out, false);
  assert.notEqual(page.channel, 'whatsapp');
  await handleInbound({ MessageSid: 'SMwa3', From: `whatsapp:${PHONE}`, To: `whatsapp:${OURS_WA}`, Body: 'START' });
  assert.deepEqual((await contact(ana)).whatsapp_opt_out, ['false']);
});

test('meeting reminders: on WhatsApp for who picked it, by text when WhatsApp cannot', { skip }, async () => {
  const { queueBookingTexts, sendDueBookingTexts } = await import('../calendar/booking-texts.js');
  await pool.query("update auth.booking_texts set status = 'cancelled' where status = 'queued'");
  const start = new Date(Date.now() + 2 * 3_600_000);
  const settings = { confirm: true, reminders: [], text_reminders: [60], note: null, whatsapp_template: HX };
  const info = { pageName: 'Intro', hostName: 'Ann', attendeeName: 'Ana', start, end: start, timezone: 'America/Toronto', meetingUrl: null, locationType: null, locationDetails: null, manageUrl: null };
  const book = async (whatsapp: boolean) => {
    await withTx({ actor: 'system:test', source: 'sms' }, async (c) => {
      const call = (await c.query("insert into crm.pc_0030 (name, started_at, status) values ('Intro', $1, '{scheduled}') returning pc_0030_id as id", [start])).rows[0].id;
      await c.query("select meta.associate('pc_0030', $1, 'pc_0010', $2)", [call, ana]);
      await queueBookingTexts(c, { callId: call, contactId: ana, host: me.userId!, number: PHONE, whatsapp }, info, settings);
      // moved to another time: still the way they picked
      await queueBookingTexts(c, { callId: call, contactId: ana, host: me.userId! }, info, settings);
      assert.deepEqual((await c.query('select channel from auth.booking_texts where call_id = $1', [call])).rows.map((r) => r.channel), Array(2).fill(whatsapp ? 'whatsapp' : 'sms'));
    });
  };
  const due = async () => {
    await pool.query("update auth.booking_texts set send_at = now() where status = 'queued'");
    const before = twilio.length;
    await sendDueBookingTexts();
    return twilio.slice(before).filter((x) => x.url.includes('/Messages')).map((x) => [x.form.get('To'), x.form.get('ContentSid') ?? x.form.get('Body')!.slice(0, 24)]);
  };
  await pool.query("update crm.pc_0010 set sms_opt_in = '{true}', sms_opt_out = null, sms_stop_asked = null, whatsapp_opt_in = '{true}', whatsapp_opt_out = null where pc_0010_id = $1", [ana]);
  await book(true);
  const sent = await due();
  assert.ok(sent.length >= 1 && sent.every(([to, sid]) => to === `whatsapp:${PHONE}` && sid === HX), JSON.stringify(sent));
  await pool.query("update auth.message_channels set paused = 'offline', paused_reason = 'x' where channel = 'whatsapp'");
  await book(true);
  const byText = await due();
  assert.ok(byText.length >= 1 && byText.every(([to, words]) => to === PHONE && words!.startsWith('Reminder: Intro with Ann')), JSON.stringify(byText));
  await pool.query("update auth.message_channels set paused = null, paused_reason = null where channel = 'whatsapp'");
});

test('Signal: only by hand, with receipts, and reasons in words', { skip }, async () => {
  const sendAs = (p: Principal, more = {}) => sendText({ principal: p, contactId: ana, body: 'Hi', channel: 'signal', source: 'sms', ...more });
  const byHand = (e: InstanceType<typeof ApiError>) => e.code === 'signal_by_hand';
  await assert.rejects(sendAs({ ...me, automation: { id: '1' } } as unknown as Principal), byHand);
  await assert.rejects(sendAs({ ...me, userId: null }), byHand);
  await assert.rejects(sendAs({ ...me, keyId: 1 }), byHand, 'an API key');
  await assert.rejects(sendAs(me, { automatic: true }), byHand);
  assert.equal((await call('POST', `/v1/contacts/${ana}/sms/scheduled`, { body: 'Later', channel: 'signal', send_at: new Date(Date.now() + 3600_000).toISOString() })).body.code, 'signal_by_hand');

  const r = await send({ body: 'Hi', channel: 'signal' });
  assert.deepEqual([r.status, r.body.status, r.body.from_number], [200, 'sent', OURS_SIGNAL]);
  assert.deepEqual(signal.at(-1), { method: 'send', params: { account: OURS_SIGNAL, recipient: [PHONE], message: 'Hi' } });
  await handleSignal({ kind: 'receipt', keys: [`${UUID}:${stamp}`], read: true, at: new Date() });
  const m = (await contactThread(me, ana, {})).results.find((x) => x.id === r.body.id)!;
  assert.equal(m.status, 'delivered');
  assert.ok(m.read_at);

  signalFails = 'UNREGISTERED_FAILURE';
  const no = await send({ body: 'Hi', channel: 'signal' });
  signalFails = null;
  assert.equal(no.body.status, 'failed');
  assert.match(no.body.error, /not on Signal/);
});

test('signal-cli: a newer one is asked for, also at once when Signal refuses this one', { skip }, async () => {
  const { checkSignalVersion, noteTooOld } = await import('./signal-version.js');
  const { onSignalTooOld } = await import('./signal.js');
  const dir = process.env.PCRM_UPDATE_DIR!;
  const asked = () => existsSync(path.join(dir, 'signal'));
  const state = async () => (await call('GET', '/v1/sms/channels')).body.signal.client;
  let noted: Promise<void> | null = null;
  onSignalTooOld(() => { noted = noteTooOld(); });
  await checkSignalVersion();
  assert.deepEqual(await state(), { version: '0.14.11', newest: '0.14.12', updates_itself: false, refused: false });
  assert.equal(asked(), false, 'this server cannot do it yet');
  writeFileSync(path.join(dir, 'features.json'), '{"maintenance": 1, "signal": 1}');
  await checkSignalVersion();
  assert.equal(asked(), true);
  rmSync(path.join(dir, 'signal'));
  signalFails = 'too old';
  const r = await send({ body: 'Hi', channel: 'signal' });
  signalFails = null;
  assert.match(r.body.error, /no longer takes messages/);
  await noted;
  assert.deepEqual([(await state()).refused, asked()], [true, true]);
  rmSync(path.join(dir, 'signal'));
  cliVersion = '0.14.12';
  await checkSignalVersion();
  assert.deepEqual(await state(), { version: '0.14.12', newest: '0.14.12', updates_itself: true, refused: false });
  assert.equal(asked(), false, 'nothing newer');
  onSignalTooOld(() => undefined);
});

test('what signal-cli hears arrives, whoever it is from, and goes on after a break', { skip }, async () => {
  const errors: unknown[] = [];
  const log = { error: (o: unknown) => errors.push(o), info: () => undefined };
  const stopSaving = startSaveMedia(log);
  const stopListening = startSignal(log, handleSignal);
  stop = () => { stopSaving(); stopListening(); };
  await until(() => events);
  assert.equal(lastEventId, '0', 'the first time: all it kept');
  let n = 0;
  const say = (envelope: object) => events!.write(`id: 9-${++n}\nevent: receive\ndata: ${JSON.stringify({ envelope: { sourceNumber: PHONE, sourceUuid: UUID, ...envelope }, account: OURS_SIGNAL })}\n\n`);
  const t = Date.now() - 5000;
  say({ timestamp: t, dataMessage: { timestamp: t, message: 'A photo', attachments: [{ id: 'p.jpg', contentType: 'image/jpeg' }, { id: 'q.jpg', contentType: 'image/jpeg' }] } });
  say({ timestamp: t + 1, sourceNumber: null, dataMessage: { timestamp: t + 1, message: 'Same person, number hidden now' } });
  say({ timestamp: t + 2, sourceNumber: null, sourceUuid: HIDDEN, dataMessage: { timestamp: t + 2, message: 'From a hidden number' } });
  say({ timestamp: t + 3, sourceNumber: OURS_SIGNAL, sourceUuid: '22222222-2222-4222-8222-222222222222', syncMessage: { sentMessage: { destinationNumber: PHONE, destinationUuid: UUID, timestamp: t + 3, message: 'From the phone' } } });
  await until(async () => (await pool.query("select last_event_id as id from auth.message_channels where channel = 'signal'")).rows[0].id === '9-4');
  const bodies = (await contactThread(me, ana, {})).results.filter((m) => /photo|phone|Same/.test(m.body ?? '')).map((m) => [m.body, m.direction, m.channel]);
  assert.deepEqual(bodies.sort(), [['A photo', 'inbound', 'signal'], ['From the phone', 'outbound', 'signal'], ['Same person, number hidden now', 'inbound', 'signal']]);

  const hidden = await contactThread(me, secret, {});
  assert.equal(hidden.results[0]!.body, 'From a hidden number');
  assert.equal(hidden.channel, 'signal');
  assert.equal((await send({ body: 'Hello', channel: 'signal', to: HIDDEN }, secret)).status, 200);
  assert.deepEqual(signal.at(-1)!.params.recipient, [HIDDEN]);

  // the picture becomes a file on the contact, by the job that runs in the API
  const photo = (await pool.query("select pc_0069_id as id from crm.pc_0069 where signal_message_id = $1", [`${UUID}:${t}`])).rows[0].id;
  await until(async () => /file_id.*file_id/.test((await pool.query('select media from crm.pc_0069 where pc_0069_id = $1', [photo])).rows[0].media));
  assert.equal((await app.inject({ method: 'GET', url: `/v1/sms/messages/${photo}/media/0` })).headers['content-type'], 'image/jpeg');
  assert.deepEqual(errors, []);
});

test('someone new is kept without a contact until their Signal ID is on one', { skip }, async () => {
  const uuid = '44444444-4444-4444-8444-444444444444';
  const now = Date.now();
  await handleSignal({ kind: 'message', direction: 'inbound', address: uuid, number: null, uuid, key: `${uuid}:${now}`, at: new Date(now), body: 'It is Vera', media: [] });
  assert.equal((await pool.query("select 1 from crm.pc_0010 where signal_id = $1 and record_status = 'active'", [uuid])).rowCount, 0);
  const vera = await withTx({ principal: me, source: 'test' }, async (c) => {
    const id = (await c.query("insert into crm.pc_0010 (first_name) values ('Vera') returning pc_0010_id as id")).rows[0].id as string;
    await c.query('update crm.pc_0010 set signal_id = $2 where pc_0010_id = $1', [id, uuid]);
    return id;
  });
  const page = await contactThread(me, vera, {});
  assert.deepEqual(page.results.map((m) => m.body), ['It is Vera']);
  assert.equal(page.channel, 'signal');
});

test('a scheduled WhatsApp message must fall inside the 24 hours', { skip }, async () => {
  const at = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
  const url = `/v1/contacts/${ana}/sms/scheduled`;
  assert.equal((await call('POST', url, { body: 'Later', channel: 'whatsapp', send_at: at(30) })).body.code, 'whatsapp_window');
  const ok = await call('POST', url, { body: 'Soon', channel: 'whatsapp', send_at: at(1) });
  assert.deepEqual([ok.status, ok.body.channel], [200, 'whatsapp'], JSON.stringify(ok.body));
  await pool.query('update auth.scheduled_texts set send_at = now() where id = $1', [ok.body.id]);
  // the worker sends as the user, who has no role here: allowed or not, never by SMS
  const before = twilio.length;
  await sendDueTexts();
  for (const x of twilio.slice(before)) assert.equal(x.form.get('To'), `whatsapp:${PHONE}`);
});

test('settings: the sender is pointed at the CRM and an account is linked', { skip }, async () => {
  const s = (await call('GET', '/v1/sms/channels')).body;
  assert.equal(s.whatsapp.sender, 'missing');
  assert.equal(s.signal.installed, true);
  assert.equal((await call('POST', '/v1/sms/channels/whatsapp/webhook')).status, 200);
  const hook = twilio.find((x) => x.url === '/v2/Channels/Senders/XE1')!.json.webhook;
  assert.deepEqual([hook.callback_url, hook.status_callback_url, hook.fallback_url], ['https://crm.test/v1/twilio/inbound', 'https://crm.test/v1/twilio/status', 'https://keep.test']);

  assert.equal((await call('DELETE', '/v1/sms/channels/signal/link')).body.signal.ready, false);
  assert.match((await call('PUT', '/v1/sms/channels/signal', { enabled: true })).body.message, /linked Signal account/);
  assert.match((await call('POST', '/v1/sms/channels/signal/link')).body.qr, /^data:image\/svg/);
  await until(async () => (await call('GET', '/v1/sms/channels')).body.signal.number === OURS_SIGNAL);
  assert.equal((await call('PUT', '/v1/sms/channels/signal', { enabled: true })).body.signal.ready, true);
  assert.equal((await call('PUT', '/v1/sms/channels/whatsapp', { number: '' })).body.whatsapp.enabled, false, 'nothing to send from');
});

test('a number is registered without a phone: captcha, code, PIN, name', { skip }, async () => {
  const number = '+16475550103';
  const url = '/v1/sms/channels/signal';
  assert.equal((await call('POST', `${url}/register`, { number })).status, 409, 'one is linked');
  signal.length = 0;
  accounts = [OURS_SIGNAL, number];
  assert.equal((await call('DELETE', `${url}/link`)).body.deleted, true);
  assert.deepEqual(signal.at(-1), { method: 'deleteLocalAccountData', params: { account: OURS_SIGNAL, ignoreRegistered: true } });
  assert.deepEqual(accounts, [number]);

  assert.equal((await call('POST', `${url}/register`, { number: '12' })).status, 400);
  says.push('Captcha required for verification, use --captcha CAPTCHA');
  assert.deepEqual((await call('POST', `${url}/register`, { number: '647-555-0103' })).body, { step: 'captcha', message: null });
  assert.deepEqual(accounts, [], 'what was left of it is gone first');
  says.push('Invalid captcha given.');
  assert.match((await call('POST', `${url}/register`, { number, captcha: 'signalcaptcha://old' })).body.message, /solve a new one/);
  const code = async (since: string) => (await call('GET', `${url}/code?number=${encodeURIComponent(number)}&since=${encodeURIComponent(since)}`)).body;
  await handleInbound({ MessageSid: `SMold${Date.now()}`, From: '+18333390090', To: number, Body: 'SIGNAL code: 111111.' });
  const asked = (await call('POST', `${url}/register`, { number, captcha: ' signalcaptcha://ok ' })).body;
  assert.equal(asked.step, 'code');
  assert.deepEqual(await code(asked.asked_at), { comes_here: true, code: null }, 'not the one from before');
  await handleInbound({ MessageSid: `SMnow${Date.now()}`, From: '+18333390090', To: number, Body: 'SIGNAL code: 123456. Do not share this code with anyone.' });
  assert.deepEqual(await code(asked.asked_at), { comes_here: true, code: '123456' });
  assert.deepEqual(signal.filter((x) => x.method === 'register').at(-1)!.params, { account: number, voice: false, captcha: 'signalcaptcha://ok' });
  says.push('Rate limit reached\nNext attempt may be tried at 2027-01-01');
  const wait = await call('POST', `${url}/register`, { number, voice: true });
  assert.deepEqual([wait.status, wait.body.message], [429, 'Signal wants you to wait before asking for another code. Next attempt may be tried at 2027-01-01']);

  assert.equal((await call('POST', `${url}/verify`, { number, code: '12345', name: 'Acme' })).status, 400);
  says.push('Verification failed! This number is locked with a pin. Hours remaining until reset: 5');
  assert.equal((await call('POST', `${url}/verify`, { number, code: '123-456', name: 'Acme' })).body.step, 'pin');
  says.push('Verify error: Verification code expired, please request a new one by registering again.');
  assert.match((await call('POST', `${url}/verify`, { number, code: '123-456', pin: '9', name: 'Acme' })).body.message, /Ask for a new one/);
  assert.equal((await call('GET', '/v1/sms/channels')).body.signal.number, null, 'nothing is saved before it worked');
  assert.deepEqual((await call('POST', `${url}/verify`, { number, code: '123-456', pin: '2468', name: 'Acme' })).body, { step: 'done', message: null });
  assert.deepEqual(signal.filter((x) => x.method === 'verify').at(-1)!.params, { account: number, verificationCode: '123456', pin: '2468' });
  assert.deepEqual(signal.at(-1), { method: 'updateProfile', params: { account: number, givenName: 'Acme' } });
  const s = (await call('GET', '/v1/sms/channels')).body.signal;
  assert.deepEqual([s.number, s.account_id, s.registered_here, s.enabled], [number, '77777777-7777-4777-8777-777777777777', true, false]);
  assert.equal((await call('PUT', url, { enabled: true })).body.signal.ready, true);
});
