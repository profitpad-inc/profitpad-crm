import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pool } from '../db.js';
import { invoicePayable, publicPayment, quotePayable } from './state.js';

test('receipt leaves an unsettled invoice in review and prevents paying again', async (t) => {
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('crm.associations_both')) {
      return { rows: [{ status: 'succeeded', amount: '100', paid_at: null }] };
    }
    if (sql.includes('auth.payment_connections')) return { rows: [{ status: 'active' }] };
    if (sql.includes('ui.settings')) return { rows: [] };
    assert.fail('unexpected query');
  });

  const invoice = { id: 'invoice', invoice_number: null, status: 'open', amount: 120, currency: 'USD' };
  const review = await publicPayment(invoicePayable(invoice));
  assert.equal(review?.status, 'review');
  assert.equal(review?.can_pay, false);
  assert.equal((await publicPayment(invoicePayable({ ...invoice, status: 'paid' })))?.status, 'paid');

  const quote = quotePayable({
    id: 'quote', name: null, status: 'accepted', amount: 100, currency: 'USD',
    online_payment: 'after_signing', deposit_type: null, deposit_value: null
  });
  assert.ok(quote);
  assert.equal((await publicPayment(quote))?.status, 'paid');
});
