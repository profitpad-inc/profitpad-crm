import type pg from 'pg';
import type { Principal } from '../auth.js';
import { ApiError } from '../errors.js';
import { getObject } from '../registry.js';
import { createRecord, updateRecord } from '../records.js';

// Payment records made by the system: Stripe webhooks and e-Transfers a
// customer reports from a public page. Payments are associated with the quote or
// invoice they pay (and its contacts and companies); markPaymentSucceeded is
// the one place that marks an invoice paid or accepts a quote because of a
// payment.

export const PAYMENT_PRINCIPAL: Principal = {
  keyId: null,
  name: 'Payments',
  scopes: new Set(['write']),
  userId: null,
  actor: 'payments',
  permissions: {
    objects: new Map([
      ['pc_0022', { read: true, create: false, edit: true, delete: false, readAll: true, editAll: true, deleteAll: false }],
      ['pc_0023', { read: true, create: true, edit: true, delete: false, readAll: true, editAll: true, deleteAll: false }],
      ['pc_0024', { read: true, create: true, edit: true, delete: false, readAll: true, editAll: true, deleteAll: false }],
      ['pc_0010', { read: true, create: false, edit: false, delete: false, readAll: true, editAll: false, deleteAll: false }],
      ['pc_0011', { read: true, create: false, edit: false, delete: false, readAll: true, editAll: false, deleteAll: false }]
    ]),
    propertyAccess: new Map(),
    ownScope: 'own',
    granted: new Set(),
    teamUserIds: [],
    sharingRules: [],
    knowledgeAccess: 'none'
  }
};

export type Payable = 'quotes' | 'invoices';
export type Purpose = 'invoice' | 'quote_deposit' | 'quote_full';

export const TABLE: Record<Payable, { table: string; id: string }> = {
  quotes: { table: 'pc_0022', id: 'pc_0022_id' },
  invoices: { table: 'pc_0023', id: 'pc_0023_id' }
};

export interface AssociatedPayment {
  id: string;
  status: string | null;
  method: string | null;
  purpose: string | null;
  amount: number | null;
  paid_at: string | null;
}

// Payments bound to this payable by the payment flow, newest first.
export async function paymentsForPayable(db: pg.PoolClient | pg.Pool, object: Payable, recordId: string): Promise<AssociatedPayment[]> {
  const { rows } = await db.query(
    `select p.pc_0024_id as id, p.status[1] as status, p.method[1] as method, t.purpose, p.amount, p.paid_at
     from auth.payment_targets t
     join crm.pc_0024 p on p.pc_0024_id = t.payment_id and p.record_status = 'active'
     where t.object = $1 and t.record_id = $2
     order by p.created_at desc`,
    [object, recordId]
  );
  return rows.map((r) => ({ ...r, amount: r.amount === null ? null : Number(r.amount), paid_at: r.paid_at ? new Date(r.paid_at).toISOString() : null }));
}

export interface NewPayment {
  object: Payable;
  recordId: string;
  name: string;
  amount: number;
  currency: string;
  status: 'pending' | 'succeeded' | 'failed';
  method: string;
  purpose: Purpose;
  payerName?: string | null;
  payerEmail?: string | null;
  reference?: string | null;
  checkoutSessionId?: string | null;
  paymentIntentId?: string | null;
}

// Creates the payment associated with the quote or invoice and the contacts and
// companies on it.
export async function createPayment(client: pg.PoolClient, p: NewPayment): Promise<string> {
  const { table } = TABLE[p.object];
  const { rows: people } = await client.query(
    `select other_object_type_id, other_record_id from crm.associations_both
     where object_type_id = $1 and record_id = $2 and other_object_type_id in ('pc_0010', 'pc_0011')`,
    [table, p.recordId]
  );
  const associations = [
    { object: p.object, id: p.recordId },
    ...people.map((r) => ({ object: r.other_object_type_id === 'pc_0010' ? 'contacts' : 'companies', id: r.other_record_id as string }))
  ];
  const paymentId = await createRecord(
    client,
    await getObject('payments'),
    PAYMENT_PRINCIPAL,
    {
      name: p.name,
      amount: p.amount,
      currency: p.currency,
      status: p.status,
      method: p.method,
      purpose: p.purpose,
      payer_name: p.payerName ?? null,
      payer_email: p.payerEmail ?? null,
      reference: p.reference ?? null,
      stripe_checkout_session_id: p.checkoutSessionId ?? null,
      stripe_payment_intent_id: p.paymentIntentId ?? null,
      ...(p.status === 'succeeded' ? { paid_at: new Date().toISOString() } : {})
    },
    associations
  );
  await client.query(
    'insert into auth.payment_targets (payment_id, object, record_id, purpose) values ($1, $2, $3, $4)',
    [paymentId, p.object, p.recordId, p.purpose]
  );
  return paymentId;
}

export async function setPaymentStatus(client: pg.PoolClient, paymentId: string, status: string, extra: Record<string, unknown> = {}): Promise<void> {
  await updateRecord(client, await getObject('payments'), PAYMENT_PRINCIPAL, paymentId, { status, ...extra });
}

// A paid quote gets a paid invoice for what was paid, with no number (staff
// fill it in): the deposit, or the full amount with the quote's lines copied.
// Associated with the quote, the payment and the quote's deals, contacts and
// companies.
async function invoiceForQuotePayment(
  client: pg.PoolClient,
  quoteId: string,
  paymentId: string,
  pay: { amount: string | number; currency: string | null; purpose: string; paid_at: string | null }
): Promise<string> {
  const { rows: q } = await client.query('select name from crm.pc_0022 where pc_0022_id = $1', [quoteId]);
  const quoteName = q[0]?.name ?? quoteId;
  const deposit = pay.purpose === 'quote_deposit';
  const { rows: others } = await client.query(
    `select other_object_type_id, other_record_id from crm.associations_both
     where object_type_id = 'pc_0022' and record_id = $1 and other_object_type_id in ('pc_0010', 'pc_0011', 'pc_0012')`,
    [quoteId]
  );
  const names: Record<string, string> = { pc_0010: 'contacts', pc_0011: 'companies', pc_0012: 'deals' };
  const invoiceId = await createRecord(
    client,
    await getObject('invoices'),
    PAYMENT_PRINCIPAL,
    {
      name: deposit ? `Deposit for ${quoteName}` : quoteName,
      status: 'paid',
      amount: Number(pay.amount),
      currency: pay.currency,
      due_date: (pay.paid_at ? new Date(pay.paid_at) : new Date()).toISOString().slice(0, 10)
    },
    [
      { object: 'quotes', id: quoteId },
      { object: 'payments', id: paymentId },
      ...others.map((r) => ({ object: names[r.other_object_type_id], id: r.other_record_id as string }))
    ]
  );
  if (!deposit) await client.query("select meta.copy_lines('pc_0022', $1, 'pc_0023', $2)", [quoteId, invoiceId]);
  return invoiceId;
}

// The money has arrived: the payment is succeeded, its invoice paid, and a
// quote that is paid instead of signed is accepted (the payer is the
// responder). A paid quote also gets a paid invoice. Safe to call twice.
export async function markPaymentSucceeded(client: pg.PoolClient, paymentId: string): Promise<void> {
  const { rows } = await client.query(
    `select p.status[1] as status, p.payer_name, p.payer_email, p.paid_at, p.amount, p.currency[1] as currency,
            t.object, t.record_id, t.purpose, t.fulfilled
     from crm.pc_0024 p left join auth.payment_targets t on t.payment_id = p.pc_0024_id
     where p.pc_0024_id = $1 for update of p`,
    [paymentId]
  );
  const pay = rows[0];
  if (!pay || pay.status === 'succeeded' || pay.status === 'refunded') return;
  if (!pay.object) throw new ApiError(409, 'This payment has no verified quote or invoice. Reconcile it manually.', 'conflict');

  const paidAt = pay.paid_at ?? new Date().toISOString();
  await setPaymentStatus(client, paymentId, 'succeeded', pay.paid_at ? {} : { paid_at: paidAt });
  if (pay.fulfilled) return;

  if (pay.object === 'invoices') {
    const { rows: [inv] } = await client.query(
      `select status[1] as status from crm.pc_0023
       where pc_0023_id = $1 and record_status = 'active' for update`,
      [pay.record_id]
    );
    if (inv && inv.status !== 'paid' && inv.status !== 'void') {
      await updateRecord(client, await getObject('invoices'), PAYMENT_PRINCIPAL, pay.record_id, { status: 'paid' });
    }
  } else {
    const { rows: [q] } = await client.query(
      `select status[1] as status, online_payment[1] as online_payment from crm.pc_0022
       where pc_0022_id = $1 and record_status = 'active' for update`,
      [pay.record_id]
    );
    if (q) {
      if (q.online_payment === 'without_signing' && q.status === 'sent') {
        await updateRecord(client, await getObject('quotes'), PAYMENT_PRINCIPAL, pay.record_id, {
          status: 'accepted',
          responded_at: new Date().toISOString(),
          responder_name: pay.payer_name,
          responder_email: pay.payer_email
        });
      }
      await invoiceForQuotePayment(client, pay.record_id, paymentId, { ...pay, paid_at: paidAt });
    }
  }
  await client.query('update auth.payment_targets set fulfilled = true where payment_id = $1', [paymentId]);
}
