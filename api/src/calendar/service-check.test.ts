import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { ProviderRow } from '../mailbox/providers.js';

// A stand-in for Google's token endpoint and Calendar API. The addresses are
// read when providers.ts loads, so it is imported after they are set.
const answers = { token: { status: 200, json: { access_token: 't', expires_in: 3600 } as unknown }, list: { status: 200, json: { items: [] } as unknown } };
const paths: string[] = [];
const server = createServer((req, res) => {
  req.resume();
  paths.push(req.url!);
  const out = req.url === '/token' ? answers.token : answers.list;
  res.writeHead(out.status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(out.json));
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
server.unref();
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
process.env.GOOGLE_TOKEN_URL = `${url}/token`;
process.env.GOOGLE_CALENDAR_API_URL = url;
process.env.MASTER_ENCRYPTION_KEY ??= randomBytes(32).toString('base64');
const { seal } = await import('../secret-box.js');
const { forgetProvider } = await import('../mailbox/providers.js');
const { CalendarPermissionError, testServiceCalendar } = await import('./providers.js');

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const cfg = {
  provider: 'google', enabled: true, domains: ['example.com'], calendar_enabled: false,
  google_key: seal(JSON.stringify({
    type: 'service_account', client_email: 'crm@proj.iam.gserviceaccount.com', client_id: '1234567890',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  }))
} as unknown as ProviderRow;

test('calendars for everyone: allowed when the calendar list can be read', async () => {
  forgetProvider();
  await testServiceCalendar(cfg, 'sam@example.com');
  assert.deepEqual(paths, ['/token', '/users/me/calendarList?maxResults=1']);
});

test('calendars for everyone: scopes missing in Google Admin are named', async () => {
  forgetProvider();
  answers.token = { status: 401, json: { error: 'unauthorized_client' } };
  await assert.rejects(testServiceCalendar(cfg, 'sam@example.com'), (err: Error) => {
    assert.ok(err instanceof CalendarPermissionError);
    assert.match(err.message, /calendar\.events/);
    assert.match(err.message, /Domain-wide delegation/);
    return true;
  });
});

test('calendars for everyone: a Calendar API that is off is reported in Google\'s words', async () => {
  forgetProvider();
  answers.token = { status: 200, json: { access_token: 't', expires_in: 3600 } };
  answers.list = { status: 403, json: { error: { message: 'Google Calendar API has not been used in project 1 before or it is disabled.' } } };
  await assert.rejects(testServiceCalendar(cfg, 'sam@example.com'), /has not been used in project/);
});
