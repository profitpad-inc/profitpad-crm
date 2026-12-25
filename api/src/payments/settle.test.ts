import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import Fastify from 'fastify';
import type { Principal } from '../auth.js';

// Payments through the real routes, down to the database. Needs PCRM_TEST_DB=1
// and a throwaway migrated database (db/test-local.sh): it leaves rows behind.
// Stripe is never called: events are signed here, with a made up secret.
const skip = process.env.PCRM_TEST_DB !== '1';
process.env.STRIPE_SECRET_KEY = 'sk_test_none';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';

const { pool } = await import('../db.js');
const { ApiError } = await import('../errors.js');
const { paymentRoutes } = await import('../routes/payments.js');
const { stripe } = await import('./stripe.js');
const { paymentsForPayable } = await import('./fulfil.js');

const admin: Principal = { keyId: null, name: 'Admin', scopes: new Set(['admin']), userId: '0000000001', actor: 'user:0000000001', permissions: null };
const account = `acct_${randomUUID()}`;
const app = Fastify();
app.addHook('onRequest', async (req) => { req.principal = admin; });
app.setErrorHandler((err, _req, reply) => {
  if (err instanceof ApiError) return reply.code(err.status).send({ error: err.code, message: err.message });
  return reply.code(500).send({ message: (err as Error).message });
});

before(async () => {
  if (skip) return;
  await app.register(paymentRoutes);
  await pool.query("update auth.payment_connections set status = 'removed'");
  await pool.query("insert into auth.payment_connections (provider, account_id, link_method, livemode, country, status) values ('stripe', $1, 'accounts_v2', false, 'CA', 'active')", [account]);
});
after(async () => {
  await app.close();
  await pool.end();
});

async function as<T>(actor: string, fn: (q: (sql: string, args?: unknown[]) => Promise<any[]>) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query("select set_config('crm.actor', $1, true), set_config('crm.source', $2, true)", [actor, actor === 'public' ? 'public_page' : 'api']);
    const out = await fn(async (sql, args) => (await c.query(sql, args)).rows);
    await c.query('commit');
    return out;
  } catch (err) {
    await c.query('rollback');
    throw err;
  } finally {
    c.release();
  }
}
const one = async (sql: string, args: unknown[]) => (await pool.query(sql, args)).rows[0];
const invoice = (amount: number | null, currency = 'USD') =>
  as('user:0000000001', async (q) => (await q("insert into crm.pc_0023 (name, status, amount, currency) values ('Invoice', '{open}', $1, array[$2]) returning pc_0023_id as id", [amount, currency]))[0].id as string);
const quote = () =>
  as('user:0000000001', async (q) => (await q("insert into crm.pc_0022 (name, status, amount, currency, online_payment) values ('Quote', '{accepted}', 500, '{USD}', '{after_signing}') returning pc_0022_id as id"))[0].id as string);
const associate = (id: string, object: string, other: string) =>
  as('user:0000000001', (q) => q("select meta.associate('payments', $1, $2, $3)", [id, object, other]));
// as an older version made it: no row in auth.payment_targets
const oldPayment = (object: string, record: string, amount: number, purpose: string, actor = 'public', status = 'pending') =>
  as(actor, async (q) => {
    const id = (await q("insert into crm.pc_0024 (name, amount, currency, status, method, purpose) values ('e-Transfer', $1, '{USD}', array[$2], '{etransfer}', array[$3]) returning pc_0024_id as id", [amount, status, purpose]))[0].id as string;
    await q("select meta.associate('payments', $1, $2, $3)", [id, object, record]);
    return id;
  });
const confirm = async (id: string) => {
  const r = await app.inject({ method: 'POST', url: `/v1/objects/payments/${id}/confirm` });
  assert.equal(r.statusCode, 200, r.body);
  return r.json() as { settled: boolean; message: string | null };
};
const statusOf = async (invoiceId: string) => (await one('select status[1] as s from crm.pc_0023 where pc_0023_id = $1', [invoiceId])).s;
const paymentStatus = async (id: string) => (await one('select status[1] as s from crm.pc_0024 where pc_0024_id = $1', [id])).s;

async function checkout(object: string, record: string, amountMinor: number, purpose: string, payment: string | null = null) {
  const id = `cs_${randomUUID()}`;
  await pool.query(
    `insert into auth.stripe_checkout_sessions (session_id, account_id, object, record_id, purpose, amount_minor, currency, url, expires_at, payment_record_id, status)
     values ($1, $2, $3, $4, $5, $6, 'usd', 'https://example.test', now() + interval '1 hour', $7, $8)`,
    [id, account, object, record, purpose, amountMinor, payment, payment ? 'complete' : 'open']);
  return id;
}
async function event(type: string, session: string, payment_status: string, id = `evt_${randomUUID()}`) {
  const payload = JSON.stringify({ id, object: 'event', type, account, livemode: false, data: { object: { id: session, object: 'checkout.session', status: 'complete', payment_status, payment_intent: null, customer_details: null, amount_total: 1, currency: 'eur' } } });
  const r = await app.inject({ method: 'POST', url: '/v1/stripe/webhook', payload, headers: { 'content-type': 'application/json', 'stripe-signature': stripe().webhooks.generateTestHeaderString({ payload, secret: 'whsec_test' }) } });
  assert.equal(r.statusCode, 200, r.body);
  return (await one('select payment_record_id as id from auth.stripe_checkout_sessions where session_id = $1', [session])).id as string;
}

test('Stripe: what the checkout charged settles the invoice, once', { skip }, async () => {
  const inv = await invoice(100);
  const session = await checkout('invoices', inv, 10000, 'invoice');
  const id = `evt_${randomUUID()}`;
  const pay = await event('checkout.session.completed', session, 'paid', id);
  assert.equal(await event('checkout.session.completed', session, 'paid', id), pay);
  assert.equal(await event('checkout.session.completed', session, 'paid'), pay);
  assert.equal(await statusOf(inv), 'paid');
  assert.equal(await paymentStatus(pay), 'succeeded');
  assert.equal((await paymentsForPayable(pool, 'invoices', inv)).length, 1);
});

test('Stripe: an overpaid invoice is paid, an underpaid one stays open, both payments are recorded', { skip }, async () => {
  for (const [now, status] of [[80, 'paid'], [120, 'open']] as const) {
    const inv = await invoice(100);
    const session = await checkout('invoices', inv, 10000, 'invoice');
    await as('user:0000000001', (q) => q('update crm.pc_0023 set amount = $2 where pc_0023_id = $1', [inv, now]));
    const pay = await event('checkout.session.completed', session, 'paid');
    assert.equal(await statusOf(inv), status);
    assert.equal(await paymentStatus(pay), 'succeeded');
  }
});

test('Stripe: a debit that was pending without a target still settles', { skip }, async () => {
  const inv = await invoice(100);
  const pay = await oldPayment('invoices', inv, 100, 'invoice', 'payments');
  const session = await checkout('invoices', inv, 10000, 'invoice', pay);
  await event('checkout.session.async_payment_succeeded', session, 'paid');
  assert.equal(await paymentStatus(pay), 'succeeded');
  assert.equal(await statusOf(inv), 'paid');
});

test('Stripe: a merged invoice settles the one it was merged into; a deleted one still records the payment', { skip }, async () => {
  const [old, kept] = [await invoice(100), await invoice(100)];
  const started = await checkout('invoices', old, 10000, 'invoice');
  const pending = await checkout('invoices', old, 10000, 'invoice');
  const waiting = await event('checkout.session.completed', pending, 'unpaid');
  await as('user:0000000001', (q) => q("select meta.merge_records('invoices', $1, $2)", [kept, old]));
  assert.deepEqual((await paymentsForPayable(pool, 'invoices', kept)).map((p) => p.status), ['pending']);
  await event('checkout.session.async_payment_succeeded', pending, 'paid');
  assert.equal(await paymentStatus(waiting), 'succeeded');
  assert.equal(await statusOf(kept), 'paid');
  assert.equal(await paymentStatus(await event('checkout.session.completed', started, 'paid')), 'succeeded');

  const gone = await checkout('invoices', '00000000ff', 10000, 'invoice');
  assert.equal(await paymentStatus(await event('checkout.session.completed', gone, 'paid')), 'succeeded');
});

test('e-Transfer from before: confirmed for the invoice it was reported for, not one associated since', { skip }, async () => {
  const [inv, other] = [await invoice(100), await invoice(100)];
  const pay = await oldPayment('invoices', inv, 100, 'invoice');
  await associate(pay, 'invoices', other);
  assert.equal((await confirm(pay)).settled, true);
  assert.equal(await statusOf(inv), 'paid');
  assert.equal(await statusOf(other), 'open');
});

test('e-Transfer from before with no certain original: the single one it is associated with', { skip }, async () => {
  const inv = await invoice(100);
  const pay = await oldPayment('invoices', inv, 120, 'invoice', 'user:0000000001');
  await pool.query('insert into auth.payment_targets (payment_id) values ($1)', [pay]);
  assert.equal((await confirm(pay)).settled, true);
  assert.equal(await statusOf(inv), 'paid');

  const [a, b] = [await invoice(100), await invoice(100)];
  const unsure = await oldPayment('invoices', a, 100, 'invoice', 'user:0000000001');
  await associate(unsure, 'invoices', b);
  await pool.query('insert into auth.payment_targets (payment_id) values ($1)', [unsure]);
  const out = await confirm(unsure);
  assert.equal(out.settled, false);
  assert.match(out.message!, /not certain/);
  assert.equal(await paymentStatus(unsure), 'succeeded');
  assert.equal(await statusOf(a), 'open');
});

test('e-Transfer for less than the invoice: recorded, still open, and staff are told', { skip }, async () => {
  const inv = await invoice(100);
  const out = await confirm(await oldPayment('invoices', inv, 60, 'invoice'));
  assert.equal(out.settled, false);
  assert.match(out.message!, /still open/);
  assert.equal(await statusOf(inv), 'open');
});

test('a quote paid by e-Transfer before targets were kept still counts as paid', { skip }, async () => {
  const q = await quote();
  const pay = await oldPayment('quotes', q, 500, 'quote_full', 'user:0000000001', 'succeeded');
  assert.deepEqual((await paymentsForPayable(pool, 'quotes', q)).map((p) => [p.id, p.status]), [[pay, 'succeeded']]);
});

test('a quote payment makes one paid invoice', { skip }, async () => {
  const q = await quote();
  const pay = await oldPayment('quotes', q, 50, 'quote_deposit');
  assert.equal((await confirm(pay)).settled, true);
  const { rows } = await pool.query(
    `select i.status[1] as status, i.amount from crm.associations_both a join crm.pc_0023 i on i.pc_0023_id = a.other_record_id
     where a.object_type_id = 'pc_0022' and a.record_id = $1 and a.other_object_type_id = 'pc_0023'`, [q]);
  assert.deepEqual(rows.map((r) => [r.status, Number(r.amount)]), [['paid', 50]]);
});
