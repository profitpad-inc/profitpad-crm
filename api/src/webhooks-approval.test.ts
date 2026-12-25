import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, test } from 'node:test';
import type { Principal } from './auth.js';

// Needs PCRM_TEST_DB=1 and a throwaway migrated database (db/test-local.sh):
// it leaves rows behind.
const skip = process.env.PCRM_TEST_DB !== '1';
process.env.MASTER_ENCRYPTION_KEY ||= randomBytes(32).toString('base64');
const { pool } = await import('./db.js');
const { createEndpoint, createSubscription, getEndpoint, updateEndpoint, updateSubscription } = await import('./webhooks.js');
after(() => pool.end());

const browser: Principal = {
  keyId: null, name: 'Admin', scopes: new Set(['admin']), userId: '0000000001', actor: 'user:0000000001', permissions: null,
  session: { id: '1', signedInAt: new Date() } as Principal['session']
};
const key: Principal = { ...browser, keyId: 1, session: undefined, actor: 'api:test' };
const stale = { code: 'approval_review_required', status: 409 };

test('turning a webhook on needs the settings that were reviewed', { skip }, async () => {
  const made = await createEndpoint(key, { name: 'Hook', url: 'https://example.com/a' });
  const sub = await createSubscription(key, { endpoint_id: made.id, object: 'contacts', event: 'created' });
  const seen = await getEndpoint(browser, made.id);
  await assert.rejects(updateEndpoint(browser, made.id, { enabled: true }), stale);
  await updateEndpoint(key, made.id, { url: 'https://example.com/b' });
  await assert.rejects(updateEndpoint(browser, made.id, { enabled: true, approval_revision: seen.approval_revision }), stale);
  await assert.rejects(updateSubscription(browser, sub.id, { enabled: true, approval_revision: seen.subscriptions[0].approval_revision }), stale);
  const now = await getEndpoint(browser, made.id);
  assert.equal(now.enabled, false);
  assert.equal((await updateEndpoint(browser, made.id, { enabled: true, approval_revision: now.approval_revision })).enabled, true);
  assert.equal((await updateSubscription(browser, sub.id, { enabled: true, approval_revision: now.subscriptions[0].approval_revision })).enabled, true);
});

test('renaming a running webhook needs no new review, whatever its subscriptions did meanwhile', { skip }, async () => {
  const made = await createEndpoint(browser, { name: 'Hook', url: 'https://example.com/a' });
  const sub = await createSubscription(browser, { endpoint_id: made.id, object: 'contacts', event: 'created' });
  await updateSubscription(browser, sub.id, { enabled: false });
  const out = await updateEndpoint(browser, made.id, { name: 'Renamed', enabled: true, approval_revision: made.approval_revision });
  assert.equal(out.name, 'Renamed');
  assert.equal(out.enabled, true);
});
