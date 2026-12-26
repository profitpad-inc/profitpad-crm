import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';
import Fastify from 'fastify';
import type { Principal } from './auth.js';

// What texts, task emails, campaign follow-ups, queued mail and the email
// preference page let someone see or do. Needs PCRM_TEST_DB=1 and a throwaway
// migrated database (db/test-local.sh): it leaves rows behind. Nothing is sent.
const skip = process.env.PCRM_TEST_DB !== '1';
process.env.MASTER_ENCRYPTION_KEY ??= randomBytes(32).toString('base64');

const { pool, withTx } = await import('./db.js');
const { ApiError } = await import('./errors.js');
const { getObject } = await import('./registry.js');
const { contactThread, decideStop, handleInbound, HIDDEN_NUMBER, messageMedia, messageOut, shownTo } = await import('./sms/send.js');
const { scheduledFor } = await import('./sms/scheduled.js');
const { write } = await import('./notifications/emails.js');
const { saveStep, loadSteps } = await import('./email/steps.js');
const { emailRoutes } = await import('./routes/email.js');
const { unsubscribeToken } = await import('./email/links.js');
const { deliver } = await import('./mailbox/send.js');
const { maySendFrom } = await import('./mailbox/senders.js');

const ALL = { read: true, create: true, edit: true, delete: true, readAll: true, editAll: true, deleteAll: true };
const sys = <T>(fn: (one: (sql: string, args?: unknown[]) => Promise<string>) => Promise<T>) =>
  withTx({ actor: 'system:test', source: 'sms' }, (c) => fn(async (sql, args = []) => String((await c.query(sql, args)).rows[0]?.id)));

// Someone who reads and edits everything but the properties given
async function person(userId: string, access: Record<string, 'hidden' | 'read_only'> = {}): Promise<Principal> {
  const propertyAccess = new Map<string, 'hidden' | 'read_only'>();
  for (const [path, a] of Object.entries(access)) {
    const [object, property] = path.split('.') as [string, string];
    propertyAccess.set((await getObject(object)).byName.get(property)!.pc_0002_id, a);
  }
  return {
    keyId: null, name: 'Someone', scopes: new Set(['read', 'write']), userId, actor: `user:${userId}`,
    permissions: {
      objects: new Map(['pc_0010', 'pc_0069', 'pc_0033', 'pc_0058', 'pc_0051'].map((x) => [x, ALL])), propertyAccess,
      ownScope: 'own', teamUserIds: [], granted: new Set(), sharingRules: [], knowledgeAccess: 'none'
    }
  };
}

const PHONE = '+14169671111';
let user = '';
let contact = '';
let text = '';
before(async () => {
  if (skip) return;
  await sys(async (one) => {
    user = await one("insert into crm.pc_0000 (name) values ('Reader') returning pc_0000_id as id");
    contact = await one("insert into crm.pc_0010 (first_name, phone, sms_opt_in) values ('Texter', $1, '{true}') returning pc_0010_id as id", [JSON.stringify([{ value: PHONE }])]);
    text = await one(
      `insert into crm.pc_0069 (name, body, direction, status, from_number, to_number, sent_at, media)
       values ('Hi', 'Secret words', '{inbound}', '{received}', $1, '+16475550100', now(), $2) returning pc_0069_id as id`,
      [PHONE, JSON.stringify([{ url: 'https://example.test/m', content_type: 'image/jpeg' }])]);
    await one("select meta.associate('pc_0069', $1, 'pc_0010', $2)::text as id", [text, contact]);
    await one("insert into auth.scheduled_texts (contact_id, user_id, to_number, body, media, send_at) values ($1, '00000000ff', $2, 'Later words', '[]', now() + interval '1 day') returning id", [contact, PHONE]);
  });
});
after(async () => { await pool.end(); });

test('texts leave out what the role hides, and still show the rest', { skip }, async () => {
  const full = await contactThread(await person(user), contact, {});
  assert.equal(full.results[0]!.body, 'Secret words');
  assert.equal(full.results[0]!.from_number, PHONE);
  assert.equal(full.results[0]!.media.length, 1);
  assert.equal(full.numbers[0]!.value, PHONE);

  const p = await person(user, { 'contacts.phone': 'hidden', 'sms_messages.body': 'hidden', 'sms_messages.media': 'hidden' });
  const part = await contactThread(p, contact, {});
  assert.doesNotMatch(JSON.stringify([part, await scheduledFor(p, contact)]), /4169671111|Secret words|Later words/);
  assert.equal(part.results[0]!.to_number, '+16475550100');
  assert.deepEqual(part.numbers.map((n) => [n.value, n.ok]), [[HIDDEN_NUMBER, true]]);
  assert.equal((await scheduledFor(await person(user), contact))[0]!.body, 'Later words');

  // a sent text: the contact's number is where it went
  const sent = messageOut({ id: 'x', direction: 'outbound', body: 'Hi', status: 'sent', from_number: '+16475550100', to_number: PHONE, sent_at: new Date() }, await shownTo(p));
  assert.deepEqual([sent.from_number, sent.to_number], ['+16475550100', null]);

  assert.equal(await messageMedia(p, text, 0), null);
  assert.ok(await messageMedia(await person(user), text, 0));
});

test('deciding on a stop request needs the consent properties; STOP itself does not', { skip }, async () => {
  const flags = async () => (await pool.query('select sms_stop_asked, sms_opt_out, sms_opt_in from crm.pc_0010 where pc_0010_id = $1', [contact])).rows[0];
  await sys((one) => one("update crm.pc_0010 set sms_stop_asked = '{true}' where pc_0010_id = $1", [contact]));
  for (const access of ['hidden', 'read_only'] as const) {
    const p = await person(user, { 'contacts.sms_opt_out': access });
    assert.equal((await contactThread(p, contact, {})).can_decide, false);
    for (const out of [true, false]) await assert.rejects(decideStop(p, contact, out), { status: 403 });
  }
  assert.deepEqual((await flags()).sms_stop_asked, ['true']);
  // agreeing to texts being read only does not keep someone from being opted out
  const p = await person(user, { 'contacts.sms_opt_in': 'read_only' });
  assert.equal((await contactThread(p, contact, {})).can_decide, true);
  await decideStop(p, contact, true);
  assert.deepEqual(await flags(), { sms_stop_asked: ['false'], sms_opt_out: ['true'], sms_opt_in: ['false'] });

  await handleInbound({ MessageSid: `SM${contact}1`, From: PHONE, To: '+16475550100', Body: 'START' });
  assert.deepEqual((await flags()).sms_opt_out, ['false']);
  await handleInbound({ MessageSid: `SM${contact}2`, From: PHONE, To: '+16475550100', Body: 'STOP' });
  assert.deepEqual((await flags()).sms_opt_out, ['true']);
});

test('a task email says only what the recipient may read of the task', { skip }, async () => {
  const task = await sys((one) => one(
    "insert into crm.pc_0033 (name, body, due_at, priority, owner) values ('Call Sam', 'Private notes', '2026-03-04T15:00:00Z', '{high}', $1) returning pc_0033_id as id", [[user]]));
  const row = { id: '1', kind: 'task_assigned' as const, source_object: 'pc_0033', source_id: task, user_id: user, actor_user_id: null, to_address: 'x@example.test', subject: null, html: null, link: null, attempts: 0 };
  const role = await sys(async (one) => {
    await one('delete from auth.role_assignments where user_id = $1 returning id', [user]); // the default role
    const r = await one('insert into auth.roles (name) values ($1) returning id', [`Tasks ${task}`]);
    await one('insert into auth.role_assignments (role_id, user_id) values ($1, $2) returning id', [r, user]);
    return r;
  });
  const none = await write(row) as { subject: string; html: string };
  assert.equal(none.subject, 'You were assigned a task');
  assert.doesNotMatch(none.html, /Call Sam|Private notes|Priority|Mar/);

  await sys((one) => one("insert into auth.role_object_permissions (role_id, object_type_id, can_read) values ($1, 'pc_0033', true) returning role_id as id", [role]));
  const all = await write(row) as { subject: string; html: string };
  assert.match(all.subject, /Call Sam/);
  assert.match(all.html, /Private notes/);
  assert.match(all.html, /Priority/);

  const tasks = await getObject('tasks');
  for (const k of ['body', 'priority', 'due_at']) {
    await sys((one) => one("insert into auth.role_property_permissions (role_id, property_id, access) values ($1, $2, 'hidden') returning role_id as id", [role, tasks.byName.get(k)!.pc_0002_id]));
  }
  const part = await write(row) as { subject: string; html: string };
  assert.match(part.subject, /Call Sam/);
  assert.doesNotMatch(part.html, /Private notes|Priority|Mar/);
});

test('a follow-up on a campaign that went out is scheduled by an editor signed in to the CRM only', { skip }, async () => {
  const at = new Date(Date.now() + 86400_000).toISOString();
  const editor = await person(user); // no browser session: an API key or a connected app
  const signedIn = { ...editor, session: { id: '1', signedInAt: new Date() } } as Principal;
  const campaign = await sys((one) => one("insert into crm.pc_0058 (name, status) values ('Out', '{sent}') returning pc_0058_id as id"));
  const status = async () => (await pool.query('select status[1] as s from crm.pc_0058 where pc_0058_id = $1', [campaign])).rows[0].s;

  await assert.rejects(saveStep(campaign, null, { scheduled_at: at }, editor), { status: 403 });
  assert.equal((await loadSteps(pool, campaign)).length, 1);
  const { id } = await saveStep(campaign, null, {}, editor);
  assert.equal((await loadSteps(pool, campaign)).find((s) => s.id === id)!.status, 'draft');
  await assert.rejects(saveStep(campaign, id, { scheduled_at: at }, editor), { status: 403 });
  assert.equal(await status(), 'sent');

  await saveStep(campaign, id, { scheduled_at: at }, signedIn);
  assert.equal(await status(), 'sending');
  await assert.rejects(saveStep(campaign, id, { variants: [{ subject: 'Swapped' }] }, editor), { status: 403 });
  // taking it off the schedule stops a send, so an editor may
  await saveStep(campaign, id, { scheduled_at: null }, editor);
  assert.equal((await loadSteps(pool, campaign)).find((s) => s.id === id)!.status, 'draft');
  await sys((one) => one("update crm.pc_0058 set status = '{canceled}' where pc_0058_id = $1", [campaign]));

  const draft = await sys((one) => one("insert into crm.pc_0058 (name) values ('Draft') returning pc_0058_id as id"));
  await saveStep(draft, null, { scheduled_at: at }, editor);
});

test('whoever can edit a campaign can send it, signed in to the CRM; Integrations gives nothing', { skip }, async (t) => {
  const { canSendCampaign, requireCampaignSend } = await import('./email/steps.js');
  const { sendToMore } = await import('./email/campaigns.js');
  const campaign = await sys((one) => one("insert into crm.pc_0058 (name) values ('Mine') returning pc_0058_id as id"));
  const session = { id: '1', signedInAt: new Date() };
  const base = await person(user);
  const role = (campaigns: Partial<typeof ALL>, granted: string[] = []) => ({
    ...base, session, permissions: { ...base.permissions!, granted: new Set(granted), objects: new Map([...base.permissions!.objects, ['pc_0058', { ...ALL, ...campaigns }]]) }
  }) as unknown as Principal;
  const editor = role({});
  assert.equal(await canSendCampaign(editor, campaign), true);
  assert.equal(await canSendCampaign({ ...editor, permissions: null }, campaign), true);
  assert.equal(await canSendCampaign(role({ edit: false, editAll: false }, ['integrations']), campaign), false);
  assert.equal(await canSendCampaign(role({ editAll: false }), campaign), false); // someone else's campaign
  assert.equal(await canSendCampaign({ ...editor, session: undefined, keyId: '1' } as unknown as Principal, campaign), false);
  await assert.rejects(requireCampaignSend({ ...editor, oauth: { clientName: 'Claude' } } as unknown as Principal, campaign), { status: 403 });

  // the routes use it, before anything else
  let caller = role({ edit: false, editAll: false }, ['integrations']);
  const app = Fastify();
  t.after(() => app.close());
  app.addHook('onRequest', async (req) => { req.principal = caller; });
  app.setErrorHandler((err, _req, reply) => reply.code(err instanceof ApiError ? err.status : 500).send({ message: (err as Error).message }));
  await app.register(emailRoutes);
  const post = async (path: string, payload = {}) => (await app.inject({ method: 'POST', url: `/v1/email/campaigns/${campaign}/${path}`, payload })).statusCode;
  for (const path of ['send', 'send-more', 'cancel', 'steps/1/winner']) assert.equal(await post(path, { contact_ids: [contact] }), 403, path);
  caller = { ...editor, session: { id: '1', signedInAt: new Date(Date.now() - 30 * 86400_000) } } as Principal;
  assert.equal(await post('send'), 403); // an old sign-in
  caller = editor;
  assert.equal(await post('send'), 409); // allowed, but the campaign is not ready
  assert.equal(await post('cancel'), 200);

  await assert.rejects(sendToMore(campaign, { ...editor, permissions: { ...editor.permissions!, objects: new Map([['pc_0058', ALL]]) } } as Principal, [contact]), { status: 403 });
});

test('queued mail from a shared mailbox stops when access to it is taken away', { skip }, async (t) => {
  const address = `team-${contact}@example.test`;
  await pool.query("insert into auth.mailbox_providers (provider) values ('google') on conflict do nothing");
  await pool.query("update auth.mailbox_providers set enabled = true, domains = '{example.test}', google_key = 'x', google_client_id = 'x', google_client_email = 'x@example.test' where provider = 'google'");
  const box = String((await pool.query("insert into auth.shared_mailboxes (provider, address) values ('google', $1) returning id", [address])).rows[0].id);
  await pool.query('insert into auth.shared_mailbox_users (mailbox_id, user_id) values ($1, $2)', [box, user]);
  assert.equal(await maySendFrom(user, 'google', address), true);
  await pool.query('update auth.shared_mailboxes set enabled = false where id = $1', [box]);
  assert.equal(await maySendFrom(user, 'google', address), false);
  await pool.query('update auth.shared_mailboxes set enabled = true where id = $1', [box]);
  await pool.query('delete from auth.shared_mailbox_users where mailbox_id = $1', [box]);

  const email = await withTx({ actor: `user:${user}`, source: 'mailbox_send' }, async (c) => {
    const id = (await c.query("insert into crm.pc_0031 (name, subject, body, direction, status, to_addresses) values ('Hi', 'Hi', 'Hi', '{outbound}', '{sending}', 'a@example.test') returning pc_0031_id as id")).rows[0].id as string;
    await c.query("insert into auth.mailbox_sends (email_id, user_id, provider, mailbox, from_address, status, track) values ($1, $2, 'google', $3, $3, 'sending', false)", [id, user, address]);
    return id;
  });
  const fetched = t.mock.method(globalThis, 'fetch', async () => { throw new Error('nothing may be sent'); });
  const out = await deliver(email, { retry: true });
  assert.equal(out.ok, false);
  assert.match(out.error!, /can no longer send from/);
  assert.equal(fetched.mock.callCount(), 0);
  assert.equal((await pool.query('select status from auth.mailbox_sends where email_id = $1', [email])).rows[0].status, 'failed');

  // their own mailbox, as booking reminders use, needs no grant
  await pool.query("insert into auth.linked_mailboxes (user_id, email) values ($1, $2)", [user, `own-${address}`]);
  assert.equal(await maySendFrom(user, 'google', `own-${address}`), true);
  await pool.query("update auth.mailbox_providers set enabled = false, domains = '{}', google_key = null where provider = 'google'");
});

test('queued mail stops when its sender is deactivated, and can go once they are back', { skip }, async (t) => {
  const { senderIsActive } = await import('./mailbox/senders.js');
  const gone = await sys((one) => one("insert into crm.pc_0000 (name) values ('Leaving') returning pc_0000_id as id"));
  const address = `leaving-${contact}@example.test`;
  await pool.query("insert into auth.mailbox_providers (provider) values ('google') on conflict do nothing");
  await pool.query("update auth.mailbox_providers set enabled = true, domains = '{example.test}', google_key = 'x', google_client_id = 'x', google_client_email = 'x@example.test' where provider = 'google'");
  await pool.query('insert into auth.linked_mailboxes (user_id, email) values ($1, $2)', [gone, address]);
  const email = await withTx({ actor: `user:${gone}`, source: 'mailbox_send' }, async (c) => {
    const id = (await c.query("insert into crm.pc_0031 (name, subject, body, direction, status, to_addresses) values ('Hi', 'Hi', 'Hi', '{outbound}', '{sending}', 'a@example.test') returning pc_0031_id as id")).rows[0].id as string;
    await c.query("insert into auth.mailbox_sends (email_id, user_id, provider, mailbox, from_address, status, track) values ($1, $2, 'google', $3, $3, 'sending', false)", [id, gone, address]);
    return id;
  });
  assert.equal(await senderIsActive(gone), true);
  await sys((one) => one("update crm.pc_0000 set status = '{deactivated}' where pc_0000_id = $1", [gone]));
  assert.equal(await senderIsActive(gone), false);
  assert.equal(await maySendFrom(gone, 'google', address), true); // the mailbox alone would still let it go
  const fetched = t.mock.method(globalThis, 'fetch', async () => { throw new Error('nothing may be sent'); });
  const out = await deliver(email, { retry: true });
  assert.equal(out.ok, false);
  assert.match(out.error!, /can no longer use the CRM/);
  assert.equal(fetched.mock.callCount(), 0);
  assert.equal((await pool.query('select status from auth.mailbox_sends where email_id = $1', [email])).rows[0].status, 'failed');
  await sys((one) => one("update crm.pc_0000 set status = '{active}' where pc_0000_id = $1", [gone]));
  assert.equal(await senderIsActive(gone), true);
  await pool.query("update auth.mailbox_providers set enabled = false, domains = '{}', google_key = null where provider = 'google'");
});

test('subscribing again never undoes an opt-out made by hand meanwhile', { skip }, async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  app.setErrorHandler((err, _req, reply) => reply.code(err instanceof ApiError ? err.status : 500).send({ message: (err as Error).message }));
  await app.register(emailRoutes);
  const person = await sys((one) => one("insert into crm.pc_0010 (first_name, email, email_opt_out, email_opt_out_reason) values ('Left', $1, '{true}', '{unsubscribed}') returning pc_0010_id as id", [JSON.stringify([{ value: `left-${contact}@example.test` }])]));
  const url = `/v1/public/unsubscribe/${unsubscribeToken(person, null)}`;
  const save = () => app.inject({ method: 'POST', url, payload: { action: 'save', unsubscribed: [], resubscribe: true } });
  const now = async () => (await pool.query('select email_opt_out[1] as o, email_opt_out_reason[1] as r from crm.pc_0010 where pc_0010_id = $1', [person])).rows[0];

  // staff opt them out by hand after the page read the contact, before it saves
  type Connect = (cb?: unknown) => Promise<import('pg').PoolClient>;
  const connect = pool.connect.bind(pool) as Connect;
  const mock = t.mock.method(pool, 'connect', (async (cb?: unknown) => {
    if (cb) return connect(cb); // pool.query's own
    mock.mock.restore();
    await sys((one) => one("update crm.pc_0010 set email_opt_out_reason = '{manual}' where pc_0010_id = $1", [person]));
    return connect();
  }) as Connect as never);
  const res = await save();
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(await now(), { o: 'true', r: 'manual' });

  await sys((one) => one("update crm.pc_0010 set email_opt_out_reason = '{unsubscribed}' where pc_0010_id = $1", [person]));
  assert.equal((await save()).json().opted_out, false);
  assert.equal((await now()).o, 'false');
  assert.equal((await app.inject({ method: 'POST', url, payload: { action: 'unsubscribe_all' } })).json().opted_out, true);
});
