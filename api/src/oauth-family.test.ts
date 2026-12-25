import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import Fastify from 'fastify';
import { authenticateOAuthToken, hashKey } from './auth.js';
import { pool } from './db.js';
import { oauthRoutes } from './oauth.js';

// Needs PCRM_TEST_OAUTH=1 and a throwaway migrated database (db/test-local.sh): it leaves rows behind.
test('OAuth replay and revocation invalidate the winning tokens but leave other families live', {
  skip: process.env.PCRM_TEST_OAUTH !== '1'
}, async (t) => {
  const app = Fastify();
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  await oauthRoutes(app);
  const client_id = randomUUID();
  const resource = 'https://example.test/mcp';
  const code_verifier = 'v'.repeat(43);
  const challenge = createHash('sha256').update(code_verifier).digest('base64url');
  const { rows: [grant] } = await pool.query(
    `with u as (insert into crm.pc_0000 (name) values ('OAuth test') returning pc_0000_id),
          c as (insert into auth.oauth_clients (client_id, kind, name, redirect_uris)
                values ($1, 'registered', 'OAuth test', '{https://example.test}') returning id)
     insert into auth.oauth_grants (user_id, client_id, scopes)
     select u.pc_0000_id, c.id, '{read}' from u, c returning id`, [client_id]);
  const post = (payload: Record<string, string>, url = '/oauth/token') =>
    app.inject({ method: 'POST', url, payload: { client_id, ...payload } });
  async function newCode() {
    const code = randomUUID();
    await pool.query(
      `insert into auth.oauth_codes (code_hash, grant_id, redirect_uri, code_challenge, scopes, resource, expires_at)
       values ($1, $2, 'https://example.test', $3, '{read}', $4, now() + interval '10 minutes')`,
      [hashKey(code), grant.id, challenge, resource]);
    return { grant_type: 'authorization_code', code, code_verifier };
  }
  const refresh = (refresh_token: string) => ({ grant_type: 'refresh_token', refresh_token });
  const authenticate = (token: string) => authenticateOAuthToken(token, resource, undefined);
  async function race(payload: Record<string, string>) {
    const results = await Promise.all([post(payload), post(payload)]);
    assert.deepEqual(results.map(r => r.statusCode).sort(), [200, 400]);
    assert.equal(results.find(r => r.statusCode === 400)!.json().error, 'invalid_grant');
    const winner = results.find(r => r.statusCode === 200)!.json();
    assert.equal(await authenticate(winner.access_token), null);
    assert.equal((await post(refresh(winner.refresh_token))).json().error, 'invalid_grant');
  }

  const independent = (await post(await newCode())).json();
  assert.ok(await authenticate(independent.access_token));
  await race(await newCode());
  const original = (await post(await newCode())).json();
  // the app refreshed twice at once: one wins and stays signed in
  const twice = await Promise.all([post(refresh(original.refresh_token)), post(refresh(original.refresh_token))]);
  assert.deepEqual(twice.map(r => r.statusCode).sort(), [200, 400]);
  const kept = twice.find(r => r.statusCode === 200)!.json();
  assert.ok(await authenticate(kept.access_token));
  // the same token once more, later: copied, so the whole chain ends
  assert.equal((await post(refresh(original.refresh_token))).json().error, 'invalid_grant');
  assert.equal(await authenticate(kept.access_token), null);
  assert.equal(await authenticate(original.access_token), null);
  assert.ok(await authenticate(independent.access_token));

  const rotated = (await post(refresh(independent.refresh_token))).json();
  assert.ok(await authenticate(rotated.access_token));
  const [next, revoked] = await Promise.all([
    post(refresh(rotated.refresh_token)), post({ token: independent.refresh_token }, '/oauth/revoke')
  ]);
  assert.equal(revoked.statusCode, 200);
  if (next.statusCode === 200) assert.equal(await authenticate(next.json().access_token), null);
  else assert.equal(next.json().error, 'invalid_grant');
  assert.equal((await pool.query(
    'select id from auth.oauth_tokens where grant_id = $1 and revoked_at is null', [grant.id])).rowCount, 0);
});
