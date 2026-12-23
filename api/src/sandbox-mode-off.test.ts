import { test } from 'node:test';
import assert from 'node:assert/strict';

// Every install but the sandbox: PCRM_SANDBOX_MODE is unset, and nothing in
// sandbox-mode.ts changes how the CRM works (each test file runs in its own
// process, so this one never sees sandbox-mode.test.ts's environment).
delete process.env.PCRM_SANDBOX_MODE;
process.env.PCRM_STRICT_MODE = '1';

const { pool } = await import('./db.js');
let queried = false;
(pool as unknown as { query: () => Promise<unknown>; connect: () => Promise<unknown> }).query = async () => { queried = true; return { rows: [] }; };
(pool as unknown as { connect: () => Promise<unknown> }).connect = async () => { queried = true; throw new Error('no database'); };

const sandbox = await import('./sandbox-mode.js');
const { STRICT_MODE } = await import('./strict-mode.js');

test('not a sandbox: no locks, no sign-up, no banner, Strict mode as configured', async () => {
  assert.equal(sandbox.SANDBOX_MODE, false);
  assert.equal(STRICT_MODE, true);
  for (const lock of ['strict_mode', 'google_maps_key', 'address_suggestions', 'anthropic_key', 'postmark_token', 'payments', 'mailbox', 'calendar', 'connections', 'zoom', 'sign_in_as', 'automation_texts', 'automation_emails'] as const) {
    assert.doesNotThrow(() => sandbox.requireNotSandbox(lock));
  }
  assert.deepEqual(sandbox.sandboxConfig(), {});
  assert.equal(await sandbox.signUpSandboxUser({ email: 'stranger@example.com' }), null);
  await sandbox.keepSandboxAdmin('u1');
  await sandbox.applySandboxSettings({ info: () => {}, error: () => {} } as unknown as import('fastify').FastifyBaseLogger);
  assert.doesNotThrow(() => { for (let i = 0; i < 10_000; i++) sandbox.sandboxUse('claude', 'u1'); });
  assert.equal(await sandbox.sandboxEmailRefusal('anyone@example.org'), null);
  assert.equal(sandbox.sandboxText({ userId: null, source: 'automation', to: '+16135550100', body: 'See https://example.org', files: 2 }), 'See https://example.org');
  assert.doesNotThrow(() => sandbox.requireNotSandboxAutomation({ automation: {} }, 'automation_texts'));
  const { checkSandboxAutomation } = await import('./automations/demo-rules.js');
  assert.doesNotThrow(() => checkSandboxAutomation({ byKey: new Map() } as never, 'sendText(); sendEmail()', ['mailbox:send:any_user', 'sms_messages:create']));
  const { automationGuide } = await import('./automations/guide.js');
  assert.doesNotMatch(automationGuide('overview'), /public sandbox/);
  assert.equal(queried, false, 'nothing touches the database');
});
