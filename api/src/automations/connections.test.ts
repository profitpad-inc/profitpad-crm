import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONNECTION_TYPES, scrubWebhookUrl, webhookHosts, webhookTarget, withCredentials } from './connections.js';
import { compileAutomation, refuseSecrets } from './compile.js';
import { automationGuide } from './guide.js';

// Made-up addresses in the shape the real services use.
const SLACK = 'https://hooks.slack.com/services/T00000000/B00000000/abcdefghijklmnopqrstuvwx';
const message = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  return '';
};

test('webhook_url is a connection type', () => {
  assert.ok('webhook_url' in CONNECTION_TYPES);
});

test('a pasted webhook URL must be https on a public host name, with a path', () => {
  assert.deepEqual(webhookHosts(SLACK, []), ['hooks.slack.com']);
  for (const bad of [
    'http://hooks.slack.com/services/T0/B0/x', 'hooks.slack.com/services/T0/B0/x', 'https://10.0.0.5/hook', 'https://localhost/hook',
    'https://user:pass@hooks.slack.com/services/x', 'https://intranet/hook', 'https://hooks.slack.com', 'https://hooks.slack.com/', 'not a url', ''
  ]) {
    assert.throws(() => webhookHosts(bad, []), /webhook URL/, bad);
  }
  // a secret in the query alone is a whole URL too
  assert.deepEqual(webhookHosts('https://prod-01.westus.logic.azure.com/?sig=abcdefgh12345678', []), ['prod-01.westus.logic.azure.com']);
});

test('the host of a pasted webhook URL is checked against the allowed hosts, or becomes them', () => {
  assert.deepEqual(webhookHosts(SLACK, ['hooks.slack.com']), ['hooks.slack.com']);
  assert.deepEqual(webhookHosts('https://Hooks.Slack.com/services/T0/B0/xyz12345', ['*.slack.com', 'example.org']), ['*.slack.com', 'example.org']);
  const msg = message(() => webhookHosts(SLACK, ['discord.com']));
  assert.match(msg, /may only post to discord\.com/);
  assert.match(msg, /hooks\.slack\.com/);
});

test('messages about a webhook URL never repeat it', () => {
  for (const [url, allowed] of [[SLACK, ['discord.com']], ['http://hooks.slack.com/services/T0/B0/secretsecret', []], ['https://hooks.slack.com/', []]] as const) {
    const msg = message(() => webhookHosts(url, [...allowed]));
    assert.ok(msg, 'refused');
    assert.ok(!msg.includes('/services/'), msg);
    assert.ok(!msg.includes('abcdefghijklmnopqrstuvwx') && !msg.includes('secretsecret'), msg);
  }
  const used = message(() => webhookTarget({ name: 'slack', allowed_hosts: ['discord.com'], secret: SLACK }));
  assert.match(used, /may only be sent to discord\.com, not hooks\.slack\.com/);
  assert.ok(!used.includes('/services/'));
  const broken = message(() => webhookTarget({ name: 'slack', allowed_hosts: [], secret: 'xoxb-not-a-url' }));
  assert.match(broken, /does not hold a public https webhook URL/);
  assert.ok(!broken.includes('xoxb'));
});

test('a stored webhook URL is checked again when used', () => {
  assert.equal(webhookTarget({ name: 'slack', allowed_hosts: ['hooks.slack.com'], secret: SLACK }).href, SLACK);
  // allowed hosts emptied or narrowed after the URL was pasted
  assert.throws(() => webhookTarget({ name: 'slack', allowed_hosts: [], secret: SLACK }), /may only be sent to no host/);
  assert.throws(() => webhookTarget({ name: 'slack', allowed_hosts: ['example.org'], secret: SLACK }), /not hooks\.slack\.com/);
});

test('a webhook URL adds no credentials to the request: the address is the secret', () => {
  const url = new URL(SLACK);
  const headers: Record<string, string> = {};
  withCredentials({ type: 'webhook_url', settings: {}, secret: SLACK }, url, headers);
  assert.deepEqual(headers, {});
  assert.equal(url.href, SLACK);
});

test('scrubWebhookUrl removes the URL, its path and its query from text', () => {
  const url = new URL(SLACK);
  assert.equal(scrubWebhookUrl(`POST ${SLACK} failed`, url), 'POST [webhook URL] failed');
  assert.equal(scrubWebhookUrl('no_service for /services/T00000000/B00000000/abcdefghijklmnopqrstuvwx', url), 'no_service for [webhook URL]');
  assert.equal(scrubWebhookUrl('{"ok":true}', url), '{"ok":true}');
  const signed = new URL('https://prod-01.westus.logic.azure.com/workflows/abc123def456/triggers/manual/paths/invoke?api-version=2016-06-01&sig=Zm9vYmFyYmF6cXV4');
  const out = scrubWebhookUrl(`bad request: ${signed.search} on ${signed.pathname}; sig=Zm9vYmFyYmF6cXV4`, signed);
  assert.ok(!out.includes('Zm9vYmFyYmF6cXV4'), out);
  // a long token from the path, echoed on its own
  assert.equal(scrubWebhookUrl('invalid token abcdefghijklmnopqrstuvwx', url), 'invalid token [webhook URL]');
  assert.ok(!out.includes('abc123def456'), out);
  // an escaped path that the service echoes decoded
  const spaced = new URL('https://hooks.example.com/hook/my%20secret%20token');
  assert.equal(scrubWebhookUrl('unknown hook /hook/my secret token', spaced), 'unknown hook [webhook URL]');
});

test('webhook URLs in code, settings or a description are refused like keys', () => {
  const refused = (text: string, what: RegExp) => assert.throws(() => refuseSecrets(text, 'the code', 'https://crm.example/settings/connections'), (e: Error & { details?: { code?: string } }) => {
    assert.match(e.message, what);
    assert.match(e.message, /webhook_url connection/);
    return true;
  }, text);
  refused(`await fetch('${SLACK}', { method: 'POST' })`, /a Slack webhook URL/);
  refused('{"note":"post to hooks.slack.com/services/T0AAAAAAA/B0BBBBBBB/cccccccc"}', /a Slack webhook URL/);
  refused('https://discord.com/api/webhooks/123456789012345678/AbCdEfGhIjKlMnOp_qrstu-v', /a Discord webhook URL/);
  refused('https://contoso.webhook.office.com/webhookb2/11111111-2222@3333/IncomingWebhook/4444/5555', /a Teams webhook URL/);
  refused('https://prod-01.westus.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke?api-version=2016-06-01&sig=Zm9vYmFyYmF6cXV4', /Power Automate webhook URL/);
  refused('https://hooks.zapier.com/hooks/catch/1234567/abcdefg/', /a Zapier webhook URL/);
  refused('https://hook.eu1.make.com/abcdefghijklmnopqrstuvwxyz123456', /a Make webhook URL/);
  // naming the service or its host is fine
  refuseSecrets("await connection('slack').post({ text: 'see https://hooks.slack.com or https://api.slack.com/messaging/webhooks' })", 'the code', 'x');
  refuseSecrets('{"scopes":["deals:read","connection:slack","fetch:hooks.zapier.com"]}', 'the settings (config)', 'x');
});

test('the guide teaches the webhook URL way for Slack, and its example compiles and holds no secret', () => {
  const overview = automationGuide('overview');
  assert.match(overview, /Incoming Webhook/);
  assert.match(overview, /archive_automation/);
  const credentials = automationGuide('credentials');
  for (const type of Object.keys(CONNECTION_TYPES)) assert.ok(credentials.includes(type), `credentials lists ${type}`);
  const examples = automationGuide('examples');
  const block = /## Post new deals to Slack[\s\S]*?```ts\n([\s\S]*?)```/.exec(examples);
  assert.ok(block, 'the Slack example is there');
  compileAutomation(block[1]);
  refuseSecrets(block[1], 'the code', 'x');
  assert.match(block[1], /connection\('slack'\)\.post\(/);
  assert.match(block[1], /Intl\.NumberFormat/);
  for (const topic of ['overview', 'code', 'credentials', 'examples'] as const) assert.ok(!automationGuide(topic).includes(String.fromCharCode(8212)), `${topic}: no em dashes`);
});
