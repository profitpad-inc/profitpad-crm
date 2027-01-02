import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify, { type FastifyInstance } from 'fastify';

// Sandbox mode is read when sandbox-mode.ts loads (Strict mode too, which the
// sandbox overrides), so the environment is set before anything is imported.
process.env.PCRM_SANDBOX_MODE = '1';
process.env.PCRM_STRICT_MODE = '1';
process.env.MASTER_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
process.env.UI_URL = 'https://sandbox.example.com';
process.env.PUBLIC_API_URL = 'https://sandbox.example.com';
process.env.GOOGLE_CLIENT_ID = 'test-client';
process.env.GOOGLE_CLIENT_SECRET = 'test-secret';

// No database: every query answers with no rows, and the SQL is kept so the
// tests can see what would have been written.
const { pool } = await import('./db.js');
const sent: string[] = [];
// who signed in with which address (auth.identities), for the email rule
const identities = new Map<string, string>([['visitor@example.com', 'u1'], ['other@example.com', 'u2']]);
const answer = async (sql: unknown, params?: unknown[]) => {
  const text = typeof sql === 'string' ? sql : String((sql as { text?: string })?.text ?? sql);
  sent.push(text);
  if (/from auth\.identities where lower\(email\)/.test(text)) {
    const user = identities.get(String(params?.[0]));
    return { rows: user ? [{ user_id: user }] : [], rowCount: user ? 1 : 0 };
  }
  return { rows: [], rowCount: 0 };
};
const stub = pool as unknown as { query: typeof answer; connect: () => Promise<unknown> };
stub.query = answer;
stub.connect = async () => ({ query: async (sql: unknown) => {
  const s = String(sql);
  sent.push(s);
  if (/insert into crm\.pc_0000/.test(s)) return { rows: [{ id: 'new-user' }], rowCount: 1 };
  return { rows: [], rowCount: 0 };
}, release: () => {} });

const sandbox = await import('./sandbox-mode.js');
const { STRICT_MODE } = await import('./strict-mode.js');
const { ApiError } = await import('./errors.js');
const { addressRoutes } = await import('./address.js');
const { cardScanRoutes } = await import('./card-scan.js');
const { emailRoutes } = await import('./routes/email.js');
const { paymentRoutes } = await import('./routes/payments.js');
const { mailboxRoutes } = await import('./mailbox/routes.js');
const { userConnectionRoutes } = await import('./routes/user-connections.js');
const { calendarRoutes } = await import('./calendar/connect.js');
const { meetingAdminRoutes } = await import('./calendar/admin.js');
const { automationRoutes } = await import('./automations/routes.js');
const { ssoRoutes } = await import('./sso.js');
const { userRoutes } = await import('./routes/users.js');
const { smsRoutes } = await import('./sms/routes.js');
const { channelRoutes } = await import('./sms/channel-routes.js');
const { callingRoutes } = await import('./calling/routes.js');
const { updateRoutes } = await import('./update.js');
const { maintenanceRoutes } = await import('./maintenance.js');
const postmark = await import('./email/postmark.js');
type Principal = import('./auth.js').Principal;

// Everyone who signs in to the sandbox is a Super Admin with a fresh sign-in
const admin: Principal = {
  keyId: null, name: 'session', scopes: new Set(['read', 'write', 'schema', 'admin']), userId: 'u1', actor: 'user:u1',
  permissions: null, session: { id: 's1', signedInAt: new Date() }
};

let app: FastifyInstance;
async function build(): Promise<FastifyInstance> {
  const a = Fastify();
  a.addHook('onRequest', async (req) => { req.principal = admin; });
  a.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) return reply.code(err.status).send({ error: err.code, message: err.message, details: err.details });
    return reply.code(500).send({ error: 'internal', message: (err as Error).message });
  });
  sandbox.trackSandboxSender(a);
  // a route that sends one email as the signed-in person, as a one-off send does
  a.post<{ Body: { to: string } }>('/test/send', async (req) => {
    try {
      await postmark.sendOne('token', { From: 'crm@example.com', To: req.body.to, Subject: 's', TextBody: 't', MessageStream: 'outbound' });
      return { sent: true };
    } catch (err) {
      return { sent: false, why: (err as Error).message };
    }
  });
  for (const r of [addressRoutes, cardScanRoutes, emailRoutes, paymentRoutes, mailboxRoutes, userConnectionRoutes,
    calendarRoutes, meetingAdminRoutes, automationRoutes, ssoRoutes, userRoutes, smsRoutes, channelRoutes, callingRoutes, updateRoutes, maintenanceRoutes]) await a.register(r);
  await a.ready();
  return a;
}

const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) => {
  app ??= await build();
  return app.inject({ method, url, payload: payload as Record<string, unknown> | undefined, headers: { host: 'sandbox.example.com' } });
};

// A refusal from the sandbox lock itself, not a missing setting or a bad body
async function assertLocked(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload: unknown, lock: string) {
  const res = await call(method, url, payload);
  assert.equal(res.statusCode, 403, `${method} ${url}: ${res.body}`);
  const body = res.json();
  assert.equal(body.error, 'sandbox_locked', `${method} ${url}: ${res.body}`);
  assert.equal(body.details?.lock, lock);
}

test('sandbox: Strict mode stays off even when PCRM_STRICT_MODE asks for it', () => {
  assert.equal(sandbox.SANDBOX_MODE, true);
  assert.equal(STRICT_MODE, false);
});

test('sandbox: the Google Maps keys cannot be changed or removed', async () => {
  await assertLocked('PUT', '/v1/address/settings', { google_key: 'AIzaSyDtestkeytestkeytestkeytestkey12' }, 'google_maps_key');
  await assertLocked('PUT', '/v1/address/settings', { google_key: null }, 'google_maps_key');
  await assertLocked('PUT', '/v1/address/settings', { maps_browser_key: 'AIzaSyDtestkeytestkeytestkeytestkey12' }, 'google_maps_key');
  await assertLocked('PUT', '/v1/address/settings', { maps_map_id: 'othermap123' }, 'google_maps_key');
});

test('sandbox: Suggest addresses cannot be turned off', async () => {
  await assertLocked('PUT', '/v1/address/settings', { enabled: false }, 'address_suggestions');
});

test('sandbox: other address settings still save', async () => {
  const res = await call('PUT', '/v1/address/settings', { enabled: true, countries: ['US'], maps_browser_key: null, maps_map_id: null });
  assert.equal(res.statusCode, 200, res.body);
});

test('sandbox: the Anthropic API key cannot be changed or removed', async () => {
  await assertLocked('PUT', '/v1/card-scans/settings', { anthropic_key: 'sk-ant-api03-testtesttesttesttesttest' }, 'anthropic_key');
  await assertLocked('PUT', '/v1/card-scans/settings', { anthropic_key: null }, 'anthropic_key');
});

test('sandbox: the Postmark server token cannot be changed or removed', async () => {
  await assertLocked('PUT', '/v1/email/settings', { server_token: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }, 'postmark_token');
  await assertLocked('PUT', '/v1/email/settings', { server_token: null }, 'postmark_token');
});

test('sandbox: Send email cannot be switched; other email settings still save', async () => {
  const now = (await call('GET', '/v1/email/settings')).json().enabled as boolean;
  await assertLocked('PUT', '/v1/email/settings', { enabled: !now }, 'email_sending');
  const res = await call('PUT', '/v1/email/settings', { enabled: now, mailing_address: '1 Main St' });
  assert.equal(res.statusCode, 200, res.body);
});

test('sandbox: the Postmark stream IDs cannot be changed', async () => {
  await assertLocked('PUT', '/v1/email/settings', { broadcast_stream: 'other-stream' }, 'postmark_streams');
  await assertLocked('PUT', '/v1/email/settings', { transactional_stream: 'other-stream' }, 'postmark_streams');
});

test('sandbox: the sender and stream IDs copied from the live CRM are written at startup', async () => {
  const given: Record<string, string> = {
    PCRM_SANDBOX_POSTMARK_TOKEN: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    PCRM_SANDBOX_EMAIL_MARKETING_FROM: 'News@Example.com',
    PCRM_SANDBOX_EMAIL_MARKETING_FROM_NAME: 'Example News',
    PCRM_SANDBOX_EMAIL_MAILING_ADDRESS_B64: Buffer.from('1 Main St #2\nMontréal').toString('base64'),
    PCRM_SANDBOX_EMAIL_BROADCAST_STREAM: 'news',
    PCRM_SANDBOX_EMAIL_TRANSACTIONAL_STREAM: 'outbound'
  };
  Object.assign(process.env, given);
  const log = { info: () => {}, error: () => {} } as unknown as import('fastify').FastifyBaseLogger;
  const before = stub.query;
  let wrote: unknown[] | undefined;
  stub.query = async (sql: unknown, p?: unknown[]) => { if (/update auth\.email_settings/.test(String(sql))) wrote = p; return answer(sql); };
  try {
    await sandbox.applySandboxSettings(log);
  } finally {
    stub.query = before;
    for (const k of Object.keys(given)) delete process.env[k];
  }
  assert.deepEqual(wrote?.slice(5), ['news@example.com', 'Example News', '1 Main St #2\nMontréal', 'news', 'outbound']);
});

test('sandbox: calling cannot be set up or used', async () => {
  await assertLocked('PUT', '/v1/calls/settings', { enabled: true }, 'calling');
  await assertLocked('POST', '/v1/calls/settings/connect', {}, 'calling');
  await assertLocked('POST', '/v1/calls/dial', { to: '+16135550100' }, 'calling');
});

test('sandbox: text messages cannot be set up', async () => {
  await assertLocked('PUT', '/v1/sms/settings', { account_sid: `AC${'a'.repeat(32)}`, auth_token: 'b'.repeat(32) }, 'sms');
  await assertLocked('POST', '/v1/sms/settings/webhook', {}, 'sms');
  await assertLocked('PUT', '/v1/sms/channels/whatsapp', { number: '+16135550100' }, 'sms');
  await assertLocked('PUT', '/v1/sms/channels/signal', { enabled: false }, 'sms');
  await assertLocked('POST', '/v1/sms/channels/whatsapp/webhook', {}, 'sms');
  await assertLocked('POST', '/v1/sms/channels/signal/link', {}, 'sms');
  await assertLocked('DELETE', '/v1/sms/channels/signal/link', {}, 'sms');
  await assertLocked('POST', '/v1/sms/channels/signal/register', { number: '+16135550100' }, 'sms');
  await assertLocked('GET', '/v1/sms/channels/signal/code?number=%2B16135550100', undefined, 'sms');
  await assertLocked('POST', '/v1/sms/channels/signal/verify', { number: '+16135550100', code: '123456' }, 'sms');
  // everyone is an admin here, so whose account it is only shows shortened
  const before = stub.query;
  const saved = { enabled: true, account_sid: `AC${'a'.repeat(28)}1234`, auth_token: null, token_hint: '9999', from_number: '+16135550100', messaging_service_sid: `MG${'b'.repeat(28)}5678` };
  stub.query = async (sql: unknown, p?: unknown[]) => (/from auth\.sms_settings s cross join/.test(String(sql)) ? { rows: [saved], rowCount: 1 } as never : answer(sql, p));
  try {
    const r = await call('GET', '/v1/sms/settings');
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().enabled, true);
    assert.equal(r.json().account_sid, 'AC...1234');
    assert.equal(r.json().messaging_service_sid, 'MG...5678');
    assert.equal(r.json().token_hint, null);
  } finally {
    stub.query = before;
  }
});

test('sandbox: a text says what it is, and links, attachments and automations are refused', () => {
  const text = (over: Partial<Parameters<typeof sandbox.sandboxText>[0]> = {}) =>
    sandbox.sandboxText({ userId: 'texter', source: 'sms', to: '+16135550100', body: 'Hi there. See you at 3 p.m.', files: 0, ...over });
  const refused = (over: Parameters<typeof text>[0]) => assert.throws(() => text(over), (err: InstanceType<typeof ApiError>) => err.status === 403 && err.code === 'sandbox_locked');
  assert.equal(text(), `${sandbox.SANDBOX_TEXT_INTRO}Hi there. See you at 3 p.m.`);
  for (const body of ['https://evil.example', 'go to www.evil', 'win at evil.com now', 'bit.ly/abc', 'EVIL.CO/x', 'x'.repeat(301)]) refused({ body });
  refused({ files: 1 });
  refused({ source: 'automation' });
  refused({ userId: null });
});

test('sandbox: texts have a daily limit for each number, each person and everyone', () => {
  process.env.PCRM_SANDBOX_SMS_PER_DAY = '9';
  try {
    const text = (userId: string, n: number) => sandbox.sandboxText({ userId, source: 'sms', to: `+1613555020${n}`, body: 'Hi', files: 0 });
    const over = (scope: string) => (err: InstanceType<typeof ApiError>) => err.status === 429 && err.code === 'sandbox_limit' && (err.details as { scope?: string })?.scope === scope;
    for (let i = 0; i < 3; i++) text('a', 1);
    assert.throws(() => text('b', 1), over('number'));
    text('a', 2);
    text('a', 2);
    assert.throws(() => text('a', 3), over('you'), 'five a day each');
    for (let i = 0; i < 3; i++) text('c', 4); // with the one in the test above, nine
    assert.throws(() => text('d', 5), over('everyone'));
  } finally {
    delete process.env.PCRM_SANDBOX_SMS_PER_DAY;
  }
});

test('sandbox: the Twilio account is written at startup only when all of it is given', async () => {
  const log = { info: () => {}, error: () => {} } as unknown as import('fastify').FastifyBaseLogger;
  const wrote = async () => { sent.length = 0; await sandbox.applySandboxSettings(log); return sent.some((s) => /update auth\.twilio_account/.test(s)); };
  try {
    process.env.PCRM_SANDBOX_TWILIO_SID = `AC${'a'.repeat(32)}`;
    process.env.PCRM_SANDBOX_TWILIO_TOKEN = 'b'.repeat(32);
    assert.equal(await wrote(), false);
    process.env.PCRM_SANDBOX_TWILIO_FROM = '+16135550199';
    assert.equal(await wrote(), true);
    process.env.PCRM_SANDBOX_TWILIO_SERVICE = `MG${'c'.repeat(32)}`;
    const before = stub.query;
    let params: unknown[] | undefined;
    stub.query = async (sql: unknown, p?: unknown[]) => { if (/update auth\.twilio_account/.test(String(sql))) params = p; return answer(sql); };
    try { await sandbox.applySandboxSettings(log); } finally { stub.query = before; }
    assert.deepEqual(params?.slice(3), ['+16135550199', `MG${'c'.repeat(32)}`], 'the number and its Messaging Service');
  } finally {
    for (const k of ['SID', 'TOKEN', 'FROM', 'SERVICE']) delete process.env[`PCRM_SANDBOX_TWILIO_${k}`];
  }
});

test('sandbox: payments cannot be connected', async () => {
  await assertLocked('POST', '/v1/payments/stripe/onboard', { country: 'CA', business_name: 'Acme', email: 'a@example.com' }, 'payments');
});

test('sandbox: mailboxes cannot be connected', async () => {
  await assertLocked('PUT', '/v1/mailboxes/settings/google', { enabled: true }, 'mailbox');
  await assertLocked('PUT', '/v1/mailboxes/settings/microsoft', { ms_tenant_id: 'x' }, 'mailbox');
  await assertLocked('POST', '/v1/mailboxes/shared', { provider: 'google', address: 'sales@example.com' }, 'mailbox');
  await assertLocked('POST', '/v1/users/u1/linked-mailboxes', { address: 'me@example.com' }, 'mailbox');
});

test('sandbox: calendars cannot be connected (back to Settings with the reason)', async () => {
  for (const provider of ['google', 'microsoft']) {
    const res = await call('GET', `/v1/calendar/${provider}/connect`);
    assert.equal(res.statusCode, 302, res.body);
    const to = new URL(String(res.headers.location));
    assert.equal(to.searchParams.get('calendar_error'), 'sandbox_locked');
    assert.ok(!String(res.headers.location).includes('accounts.google.com'));
    assert.ok(!String(res.headers.location).includes('login.microsoftonline.com'));
  }
});

test('sandbox: new connections cannot be added, nor secrets given to old ones', async () => {
  await assertLocked('POST', '/v1/connections', { name: 'openai', type: 'bearer', allowed_hosts: ['api.openai.com'] }, 'connections');
  await assertLocked('PUT', '/v1/connections/openai/secret', { secret: 'sk-test' }, 'connections');
  await assertLocked('PUT', '/v1/meetings/settings/zoom', { zoom_account_id: 'a', zoom_client_id: 'b', zoom_client_secret: 'c' }, 'zoom');
});

test('sandbox: the same locks hold for MCP and automations, which call the functions directly', async () => {
  const { createConnection } = await import('./automations/connections.js');
  await assert.rejects(() => createConnection(admin, { name: 'slack', type: 'webhook_url' }), (err: InstanceType<typeof ApiError>) => err.code === 'sandbox_locked');
  assert.throws(() => sandbox.requireNotSandbox('strict_mode'), (err: InstanceType<typeof ApiError>) => err.status === 403 && err.code === 'sandbox_locked');
});

test('sandbox: an automation that texts, or emails anyone but CRM users, is refused when it is saved', async () => {
  const { checkSandboxAutomation } = await import('./automations/demo-rules.js');
  const reg = { byKey: new Map([['sms_messages', { api_name: 'sms_messages' }], ['pc_0069', { api_name: 'sms_messages' }], ['deals', { api_name: 'deals' }]]) } as unknown as import('./registry.js').Registry;
  const code = (body: string, names = 'step, api, notify') => `import { ${names} } from '@pcrm/automation';\nexport default async function run(ctx) {\n  ${body}\n}`;
  const refused = (source: string | null, scopes: string[], lock: string) => assert.throws(() => checkSandboxAutomation(reg, source, scopes),
    (err: InstanceType<typeof ApiError>) => err.status === 403 && err.code === 'sandbox_locked' && (err.details as { lock?: string }).lock === lock, `${source} ${scopes}`);
  refused(null, ['sms_messages:create'], 'automation_texts');
  refused(null, ['pc_0069:create'], 'automation_texts');
  refused(code("await sendText({ contact: ctx.record.id, body: 'Hi' });", 'sendText'), [], 'automation_texts');
  refused(code("await t({ contact: ctx.record.id, body: 'Hi' });", 'sendText as t'), [], 'automation_texts');
  refused(code("await api.post('/v1/contacts/' + ctx.record.id + '/sms', { body: 'Hi' });"), [], 'automation_texts');
  refused(code('await api.post(`/v1/contacts/${ctx.record.id}/sms`, {});'), [], 'automation_texts');
  for (const who of ['self', 'record_owner', 'any_user', '00000000a1']) refused(null, [`mailbox:send:${who}`], 'automation_emails');
  refused(code("await sendEmail({ to: 'x@example.org' });", 'sendEmail'), [], 'automation_emails');
  refused(code("await api.post('/v1/signing/requests', {});"), [], 'automation_emails');
  // notify() only reaches CRM users; reading texts and naming the calls in a comment are fine
  checkSandboxAutomation(reg, code("// not sendText() or sendEmail()\n  await step('Tell', () => notify({ to: [ctx.user.id], subject: 'sendText', text: 'x' }));"), ['notify_users', 'deals:read', 'sms_messages:read']);
  checkSandboxAutomation(reg, null, []);
});

test('sandbox: saving through the API refuses it too, before anything is written', async () => {
  sent.length = 0;
  const { createAutomation } = await import('./automations/store.js');
  // an empty registry: only its version is asked for by name
  const before = stub.query;
  stub.query = async (sql: unknown, p?: unknown[]) => (/meta\.schema_changes/.test(String(sql)) ? { rows: [{ v: '1' }], rowCount: 1 } as never : answer(sql, p));
  try {
    await assert.rejects(() => createAutomation(admin, { name: 'Text them', source: "import { sendText } from '@pcrm/automation';\nexport default async function run() { await sendText({}); }" }),
      (err: InstanceType<typeof ApiError>) => err.code === 'sandbox_locked');
  } finally {
    stub.query = before;
  }
  assert.ok(!sent.some((s) => /insert into (crm\.pc_0065|ui\.automation_versions)/.test(s)));
});

test('sandbox: an automation cannot text or send signature requests through the CRM API either', async () => {
  const { sendText } = await import('./sms/send.js');
  const { approve, sendRequest } = await import('./signing.js');
  const running: Principal = { ...admin, automation: { id: '0000000001', runId: '1', name: 'Test' } };
  const locked = (lock: string) => (err: InstanceType<typeof ApiError>) => err.code === 'sandbox_locked' && (err.details as { lock?: string }).lock === lock;
  await assert.rejects(() => sendText({ principal: running, contactId: '00000000c1', body: 'Hi', source: 'sms' }), locked('automation_texts'));
  await assert.rejects(() => sendRequest(running, {}), locked('automation_emails'));
  await assert.rejects(() => approve(running, '00000000e1'), locked('automation_emails'));
  // a person still can: they get past the lock
  await assert.rejects(() => sendText({ principal: admin, contactId: '00000000c1', body: 'Hi', source: 'sms' }), (err: InstanceType<typeof ApiError>) => err.code !== 'sandbox_locked');
});

test('sandbox: the automations guide says so', async () => {
  const { automationGuide } = await import('./automations/guide.js');
  for (const topic of ['overview', 'code'] as const) assert.match(automationGuide(topic), /^> This CRM is the public sandbox/);
});

test('sandbox: the sign-in page learns when the next wipe is', async () => {
  const res = await call('GET', '/v1/auth/config');
  assert.equal(res.statusCode, 200);
  const at = new Date(res.json().sandbox.next_wipe_at);
  assert.equal(at.getUTCDay(), 0);
  assert.equal(at.getUTCHours(), 0);
  assert.ok(at.getTime() > Date.now());
  assert.ok(at.getTime() - Date.now() <= 7 * 24 * 3600_000);
});

test('sandbox: the next wipe is the coming Sunday at 00:00 UTC', () => {
  // Saturday 23:59 -> Sunday the next minute
  assert.equal(sandbox.nextWipeAt(new Date('2026-12-19T23:59:00Z')).toISOString(), '2026-12-20T00:00:00.000Z');
  // Sunday right after a wipe -> a week later
  assert.equal(sandbox.nextWipeAt(new Date('2026-12-20T00:00:00Z')).toISOString(), '2026-12-27T00:00:00.000Z');
  assert.equal(sandbox.nextWipeAt(new Date('2026-12-20T15:30:00Z')).toISOString(), '2026-12-27T00:00:00.000Z');
  // Wednesday
  assert.equal(sandbox.nextWipeAt(new Date('2026-12-23T08:00:00Z')).toISOString(), '2026-12-27T00:00:00.000Z');
});

test('sandbox: a first sign-in makes the user and gives them the admin role', async () => {
  sent.length = 0;
  const id = await sandbox.signUpSandboxUser({ email: ' Visitor@Example.COM ', firstName: 'Vee', lastName: 'Sitor' });
  assert.equal(id, 'new-user');
  const insert = sent.find((s) => /insert into crm\.pc_0000/.test(s));
  assert.ok(insert, 'the user is made');
  const grant = sent.find((s) => /insert into auth\.role_assignments/.test(s));
  assert.ok(grant && /where is_admin/.test(grant), 'the admin role is given');
  assert.ok(sent.some((s) => /delete from auth\.role_assignments/.test(s) && /d\.is_default/.test(s)), 'the default role is taken away');
});

test('sandbox: the startup step writes the keys sealed, never in the clear', async () => {
  process.env.PCRM_SANDBOX_ANTHROPIC_KEY = 'sk-ant-api03-plaintextplaintextplain';
  process.env.PCRM_SANDBOX_GOOGLE_MAPS_KEY = 'AIzaSyDplaintextplaintextplaintext12';
  sent.length = 0;
  const params: unknown[][] = [];
  const before = stub.query;
  stub.query = async (sql: unknown, p?: unknown[]) => { params.push(p ?? []); return answer(sql); };
  const logs: string[] = [];
  const log = { info: (m: string) => logs.push(m), error: (m: string) => logs.push(m) } as unknown as import('fastify').FastifyBaseLogger;
  try {
    await sandbox.applySandboxSettings(log);
  } finally {
    stub.query = before;
    delete process.env.PCRM_SANDBOX_ANTHROPIC_KEY;
    delete process.env.PCRM_SANDBOX_GOOGLE_MAPS_KEY;
  }
  assert.ok(sent.some((s) => /card_scan_settings/.test(s) && /claude-haiku-5-5/.test(s)), 'card scanner set to Claude Haiku');
  assert.ok(sent.some((s) => /address_settings/.test(s) && /enabled = true/.test(s)), 'suggestions on');
  const flat = params.flat().map((v) => (Buffer.isBuffer(v) ? v.toString('latin1') : String(v)));
  assert.ok(!flat.some((v) => v.includes('plaintextplaintext')), 'no key is written in the clear');
  assert.match(logs.join('\n'), /card scanner \(Claude Haiku\), Google Maps/);
});

test('sandbox: visitors cannot update the CRM', async () => {
  await assertLocked('POST', '/v1/system/update', undefined, 'update');
  await assertLocked('PUT', '/v1/system/maintenance', { enabled: true }, 'update');
});

test('sandbox: "Sign in as" is off; editing other users is not locked', async () => {
  await assertLocked('POST', '/v1/users/u2/sign-in-as', undefined, 'sign_in_as');
});

// Postmark itself is never called: fetch records what would have gone out
const delivered: string[] = [];
const realFetch = globalThis.fetch;
const fakePostmark = async (_url: unknown, init?: { body?: unknown }) => {
  const body = JSON.parse(String(init?.body ?? 'null'));
  const msgs = Array.isArray(body) ? body : [body];
  for (const m of msgs) delivered.push(m.To);
  const one = (m: { To: string }) => ({ To: m.To, MessageID: `id-${m.To}`, ErrorCode: 0, Message: 'OK', SubmittedAt: new Date().toISOString() });
  return new Response(JSON.stringify(Array.isArray(body) ? msgs.map(one) : one(msgs[0])), { status: 200 });
};
const msg = (to: string) => ({ From: 'crm@example.com', To: to, Subject: 's', TextBody: 't', MessageStream: 'outbound' });
const refusedWith = (code: number) => (err: InstanceType<typeof postmark.PostmarkError>) => err instanceof postmark.PostmarkError && err.errorCode === code;

test('sandbox email: a signed-in person can email only the address they signed in with', async () => {
  globalThis.fetch = fakePostmark as typeof fetch;
  delivered.length = 0;
  try {
    const own = await call('POST', '/test/send', { to: 'Vee Sitor <Visitor@Example.com>' });
    assert.deepEqual(own.json(), { sent: true });
    const other = await call('POST', '/test/send', { to: 'other@example.com' });
    assert.equal(other.json().sent, false);
    assert.match(other.json().why, /only sends email to the address you signed in with/);
    const stranger = await call('POST', '/test/send', { to: 'someone@gmail.com' });
    assert.equal(stranger.json().sent, false);
    assert.deepEqual(delivered, ['Vee Sitor <Visitor@Example.com>']);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('sandbox email: background work only reaches addresses people signed in with', async () => {
  globalThis.fetch = fakePostmark as typeof fetch;
  delivered.length = 0;
  try {
    await assert.rejects(() => postmark.sendOne('token', msg('typed-in@example.org')), refusedWith(300));
    await assert.rejects(() => postmark.sendOne('token', msg('other@example.com, typed-in@example.org')), refusedWith(300));
    await postmark.sendOne('token', msg('other@example.com'));
    // a campaign batch: the refused ones answered in place, never sent
    const res = await postmark.sendBatch('token', [msg('a@example.org'), msg('visitor@example.com'), msg('b@example.org')]);
    assert.deepEqual(res.map((r) => r.ErrorCode), [300, 0, 300]);
    assert.equal(res[1].To, 'visitor@example.com');
    assert.deepEqual(delivered, ['other@example.com', 'visitor@example.com']);
    // inside a request for u1 the stricter rule holds
    await assert.rejects(() => sandbox.asSandboxSender('u1', () => postmark.sendOne('token', msg('other@example.com'))), refusedWith(300));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('sandbox email: at most 25 a day to one address', async () => {
  globalThis.fetch = fakePostmark as typeof fetch;
  identities.set('busy@example.com', 'u3');
  try {
    for (let i = 0; i < 25; i++) await postmark.sendOne('token', msg('busy@example.com'));
    await assert.rejects(() => postmark.sendOne('token', msg('busy@example.com')), refusedWith(300));
  } finally {
    globalThis.fetch = realFetch;
  }
});

const limited = (err: InstanceType<typeof ApiError>) => err.status === 429 && err.code === 'sandbox_limit';

test('sandbox limits: each person gets a daily allowance of Claude card scans, and everyone together too', () => {
  process.env.PCRM_SANDBOX_CLAUDE_PER_USER_DAY = '2';
  process.env.PCRM_SANDBOX_CLAUDE_PER_DAY = '3';
  try {
    const scan = (who: string) => { sandbox.sandboxUse('claude', who); sandbox.sandboxUse('claude'); };
    scan('u1');
    scan('u1');
    assert.throws(() => scan('u1'), limited);
    scan('u2');
    assert.throws(() => scan('u3'), limited, 'the total for the day is used up');
  } finally {
    delete process.env.PCRM_SANDBOX_CLAUDE_PER_USER_DAY;
    delete process.env.PCRM_SANDBOX_CLAUDE_PER_DAY;
  }
});

test('sandbox limits: address suggestions stop with a 429 once a person used theirs', async () => {
  process.env.PCRM_SANDBOX_MAPS_PER_USER_DAY = '2';
  try {
    for (let i = 0; i < 2; i++) {
      const r = await call('POST', '/v1/address/autocomplete', { query: '123 Main Street' });
      assert.notEqual(r.json().error, 'sandbox_limit', r.body);
    }
    const r = await call('POST', '/v1/address/autocomplete', { query: '123 Main Street' });
    assert.equal(r.statusCode, 429, r.body);
    assert.equal(r.json().error, 'sandbox_limit');
  } finally {
    delete process.env.PCRM_SANDBOX_MAPS_PER_USER_DAY;
  }
});

test.after(async () => { await app?.close(); });
