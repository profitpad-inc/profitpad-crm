import { test } from 'node:test';
import assert from 'node:assert/strict';

// Strict mode is read when strict-mode.ts loads
process.env.PCRM_STRICT_MODE = '1';

// No database here: the allow list and agreements come from a stub (no
// agreements, so Anthropic is refused).
const { pool } = await import('../db.js');
(pool as unknown as { query: (sql: string) => Promise<{ rows: unknown[] }> }).query = async (sql: string) => {
  if (/auth\.outbound_domains/.test(sql)) return { rows: [{ domain: 'example.org' }, { domain: 'openai.com' }] };
  return { rows: [] };
};

const sm = await import('../strict-mode.js');
const { fetchPublic } = await import('../safe-fetch.js');
const { requireAiAllowed } = await import('./ai.js');

const refused = (re: RegExp) => (e: Error & { statusCode?: number; code?: string }) => {
  assert.ok(e instanceof sm.StrictModeError, `expected StrictModeError, got ${e.message}`);
  assert.match(e.message, /Settings > Security/);
  assert.match(e.message, re);
  return true;
};

test('Strict mode: automation fetch() reaches allowed domains and their subdomains only', async () => {
  assert.equal(sm.STRICT_MODE, true);
  await sm.requireAllowedHost('https://example.org/x', 'fetch');
  await sm.requireAllowedHost('https://api.example.org/v1?q=1', 'fetch');
  await assert.rejects(sm.requireAllowedHost('https://evil.com/collect', 'fetch'), refused(/automations can only fetch\(\) from allowed domains, and evil\.com is not one/));
  // a look-alike host is not a subdomain
  await assert.rejects(sm.requireAllowedHost('https://notexample.org/', 'fetch'), refused(/notexample\.org/));
  // webhooks keep their message
  await assert.rejects(sm.requireAllowedHost('https://evil.com/', 'webhook'), refused(/^Strict mode is on: evil\.com is not an allowed domain/));
});

// a stand-in for the network: answers by host
type Reply = { status: number; headers: Record<string, string>; body: Buffer; location?: string };
const fakeSend = (replies: Record<string, Reply>, seen: string[]) => async (url: URL): Promise<Reply> => {
  seen.push(url.href);
  const r = replies[url.hostname];
  if (!r) throw new Error(`unexpected request to ${url.href}`);
  return r;
};
const ok: Reply = { status: 200, headers: { 'content-type': 'text/plain' }, body: Buffer.from('fine') };
const checkRedirect = (next: URL) => sm.requireAllowedHost(next.href, 'redirect');

test('Strict mode: a redirect to a domain that is not allowed is refused before it is fetched', async () => {
  const seen: string[] = [];
  const send = fakeSend({ 'api.example.org': { status: 302, headers: {}, body: Buffer.alloc(0), location: 'https://evil.com/steal' } }, seen);
  await assert.rejects(fetchPublic('https://api.example.org/start', { checkRedirect }, send as never), refused(/fetch\(\) was redirected to evil\.com, which is not an allowed domain/));
  assert.deepEqual(seen, ['https://api.example.org/start']);
});

test('Strict mode: a redirect to an allowed domain is followed', async () => {
  const seen: string[] = [];
  const send = fakeSend({
    'api.example.org': { status: 301, headers: {}, body: Buffer.alloc(0), location: 'https://cdn.example.org/next' },
    'cdn.example.org': ok
  }, seen);
  const res = await fetchPublic('https://api.example.org/start', { checkRedirect }, send as never);
  assert.equal(res.status, 200);
  assert.equal(res.url, 'https://cdn.example.org/next');
  assert.deepEqual(seen, ['https://api.example.org/start', 'https://cdn.example.org/next']);
});

test('fetchPublic without checkRedirect follows redirects anywhere public, as before', async () => {
  const seen: string[] = [];
  const send = fakeSend({ 'api.example.org': { status: 302, headers: {}, body: Buffer.alloc(0), location: 'https://other.example.net/' }, 'other.example.net': ok }, seen);
  const res = await fetchPublic('https://api.example.org/', {}, send as never);
  assert.equal(res.url, 'https://other.example.net/');
});

test('Strict mode: ai() needs the Anthropic agreement, or an allowed API host for OpenAI and Gemini', async () => {
  await assert.rejects(requireAiAllowed('anthropic'), refused(/data protection agreement with Anthropic/));
  await requireAiAllowed('openai');
  await assert.rejects(requireAiAllowed('gemini'), refused(/ai\(\) sends prompts to generativelanguage\.googleapis\.com/));
});
