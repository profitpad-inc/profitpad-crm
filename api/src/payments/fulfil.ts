import type pg from 'pg';
import type { Principal } from '../auth.js';
import { getObject } from '../registry.js';
import { createRecord, updateRecord } from '../records.js';
import { coversInvoice, invoiceTotal, toMinor, type PaymentTerms } from './amounts.js';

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

// Payments made through these features for this quote or invoice, newest first:
// started for it, or associated with it and with a purpose (also ones added by
// hand). Only for showing and for not asking twice; what a payment settles is
// markPaymentSucceeded's business.
export async function paymentsForPayable(db: pg.PoolClient | pg.Pool, object: Payable, recordId: string): Promise<AssociatedPayment[]> {
  const { table, id } = TABLE[object];
  const { rows } = await db.query(
    `select p.pc_0024_id as id, p.status[1] as status, p.method[1] as method, coalesce(t.purpose, p.purpose[1]) as purpose, p.amount, p.paid_at
     from crm.pc_0024 p left join auth.payment_targets t on t.payment_id = p.pc_0024_id
     where p.record_status = 'active' and p.pc_0024_id in (
       select b.payment_id from auth.payment_targets b
       where b.object = $1 and (b.record_id = $2 or b.record_id in (select m.${id} from crm.${table} m where m.merged_into_id = $2))
       union
       select a.other_record_id from crm.associations_both a join crm.pc_0024 x on x.pc_0024_id = a.other_record_id
       where a.object_type_id = $3 and a.record_id = $2 and a.other_object_type_id = 'pc_0024' and x.purpose is not null)
     order by p.created_at desc`,
    [object, recordId, table]
  );
  return rows.map((r) => ({ ...r, amount: r.amount === null ? null : Number(r.amount), paid_at: r.paid_at ? new Date(r.paid_at).toISOString() : null }));
}

// The record itself, or the one it was merged into. Null when it is deleted.
export async function currentRecordId(db: pg.PoolClient | pg.Pool, object: Payable, recordId: string): Promise<string | null> {
  const { table, id } = TABLE[object];
  const { rows } = await db.query(`select coalesce(merged_into_id, ${id}) as id from crm.${table} where ${id} = $1`, [recordId]);
  return rows[0]?.id ?? null;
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
  // merged since the checkout started: the other record. Deleted: the payment is
  // recorded all the same.
  const recordId = await currentRecordId(client, p.object, p.recordId);
  const { rows: people } = await client.query(
    `select other_object_type_id, other_record_id from crm.associations_both
     where object_type_id = $1 and record_id = $2 and other_object_type_id in ('pc_0010', 'pc_0011')`,
    [table, recordId]
  );
  const associations = [
    ...(recordId ? [{ object: p.object, id: recordId }] : []),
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
  await bindPayment(client, paymentId, p.object, recordId ?? p.recordId, p.purpose);
  return paymentId;
}

// Keeps what the payment is for, once.
export async function bindPayment(client: pg.PoolClient, paymentId: string, object: Payable, recordId: string, purpose: Purpose): Promise<void> {
  await client.query(
    'insert into auth.payment_targets (payment_id, object, record_id, purpose) values ($1, $2, $3, $4) on conflict do nothing',
    [paymentId, object, recordId, purpose]
  );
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

type Found = { object: Payable; recordId: string; purpose: Purpose };

// What the payment was started for. A payment made before targets were kept
// (migration 0228) whose original is not certain has a row without one: it
// counts for the single quote or invoice it is associated with. A payment with
// no row at all was made by the version before while the update ran, or by hand.
async function targetOf(client: pg.PoolClient, paymentId: string, pay: { target_id: string | null; object: Payable | null; record_id: string; target_purpose: Purpose; purpose: string | null }): Promise<Found | null> {
  if (pay.object) return { object: pay.object, recordId: pay.record_id, purpose: pay.target_purpose };
  if (!pay.target_id) {
    const { rows } = await client.query('select object, record_id, purpose from auth.original_payment_target($1)', [paymentId]);
    return rows[0] ? { object: rows[0].object, recordId: rows[0].record_id, purpose: rows[0].purpose } : null;
  }
  const { rows } = await client.query(
    `select distinct other_object_type_id as type, other_record_id as id from crm.associations_both
     where object_type_id = 'pc_0024' and record_id = $1 and other_object_type_id in ('pc_0022', 'pc_0023')`,
    [paymentId]
  );
  // its purpose, when it has one, says which of the two it pays
  const wanted = pay.purpose === 'invoice' ? ['pc_0023'] : pay.purpose?.startsWith('quote_') ? ['pc_0022'] : ['pc_0022', 'pc_0023'];
  const found = rows.filter((r) => wanted.includes(r.type));
  if (found.length !== 1) return null;
  return found[0].type === 'pc_0023'
    ? { object: 'invoices', recordId: found[0].id, purpose: 'invoice' }
    : { object: 'quotes', recordId: found[0].id, purpose: pay.purpose === 'quote_deposit' ? 'quote_deposit' : 'quote_full' };
}

// settled: the invoice is paid, or the quote has its paid invoice. If not,
// message tells staff why.
export interface Settlement {
  settled: boolean;
  message: string | null;
}

const SETTLED: Settlement = { settled: true, message: null };

// The money has arrived: the payment is succeeded, whatever happens to what it
// paid. Its invoice is paid if this covers what is due now; a quote that is
// paid instead of signed is accepted (the payer is the responder) and gets a
// paid invoice. Safe to call twice. asked: what the Stripe checkout charged,
// else the amount on the payment counts.
export async function markPaymentSucceeded(client: pg.PoolClient, paymentId: string, asked?: PaymentTerms): Promise<Settlement> {
  const { rows } = await client.query(
    `select p.status[1] as status, p.payer_name, p.payer_email, p.paid_at, p.amount, p.currency[1] as currency, p.purpose[1] as purpose,
            t.payment_id as target_id, t.object, t.record_id, t.purpose as target_purpose, t.fulfilled
     from crm.pc_0024 p left join auth.payment_targets t on t.payment_id = p.pc_0024_id
     where p.pc_0024_id = $1 for update of p`,
    [paymentId]
  );
  const pay = rows[0];
  if (!pay || pay.status === 'succeeded' || pay.status === 'refunded') return SETTLED;
  const paidAt = pay.paid_at ? new Date(pay.paid_at).toISOString() : new Date().toISOString();
  await setPaymentStatus(client, paymentId, 'succeeded', pay.paid_at ? {} : { paid_at: paidAt });
  if (pay.fulfilled) return SETTLED;

  const target = await targetOf(client, paymentId, pay);
  const id = target && (await currentRecordId(client, target.object, target.recordId));
  const out = !target || !id
    ? { settled: false, message: 'The payment is recorded, but it is not certain which quote or invoice it pays. If it pays an invoice, mark that invoice as paid.' }
    : target.object === 'invoices'
      ? await settleInvoice(client, id, asked ?? { amountMinor: pay.amount === null ? null : toMinor(Number(pay.amount)), currency: pay.currency })
      : await settleQuote(client, id, paymentId, { ...pay, purpose: target.purpose, paid_at: paidAt });
  if (out.settled) await client.query('update auth.payment_targets set fulfilled = true where payment_id = $1', [paymentId]);
  return out;
}

async function settleInvoice(client: pg.PoolClient, id: string, received: PaymentTerms): Promise<Settlement> {
  const { rows: [inv] } = await client.query(
    `select status[1] as status, amount, currency[1] as currency from crm.pc_0023
     where pc_0023_id = $1 and record_status = 'active' for update`,
    [id]
  );
  if (!inv) return { settled: false, message: 'The payment is recorded, but its invoice is archived and was not marked as paid.' };
  if (inv.status === 'paid') return SETTLED;
  if (inv.status === 'void') return { settled: false, message: 'The payment is recorded, but its invoice is void and stays void.' };
  // the same lines as the public invoice, read under the invoice's lock
  const lines = inv.amount === null ? (await client.query<{ amount: string | null }>(
    `select l.amount from crm.associations_both a
     join crm.pc_0020 l on l.pc_0020_id = a.other_record_id and l.record_status = 'active'
     where a.object_type_id = 'pc_0023' and a.record_id = $1 and a.other_object_type_id = 'pc_0020'
     order by l.pc_0020_id`,
    [id]
  )).rows : [];
  if (!coversInvoice(invoiceTotal(inv.amount, lines.map((l) => l.amount)), inv.currency, received)) {
    return { settled: false, message: 'The payment is recorded, but the invoice is still open: the payment is less than the invoice asks for now, or in another currency. Mark the invoice as paid yourself if that is right.' };
  }
  await updateRecord(client, await getObject('invoices'), PAYMENT_PRINCIPAL, id, { status: 'paid' });
  return SETTLED;
}

async function settleQuote(
  client: pg.PoolClient,
  id: string,
  paymentId: string,
  pay: { amount: string | number; currency: string | null; purpose: string; paid_at: string; payer_name: string | null; payer_email: string | null }
): Promise<Settlement> {
  const { rows: [q] } = await client.query(
    `select status[1] as status, online_payment[1] as online_payment from crm.pc_0022
     where pc_0022_id = $1 and record_status = 'active' for update`,
    [id]
  );
  if (!q) return { settled: false, message: 'The payment is recorded, but its quote is archived, so no invoice was made for it.' };
  if (q.online_payment === 'without_signing' && q.status === 'sent') {
    await updateRecord(client, await getObject('quotes'), PAYMENT_PRINCIPAL, id, {
      status: 'accepted',
      responded_at: new Date().toISOString(),
      responder_name: pay.payer_name,
      responder_email: pay.payer_email
    });
  }
  await invoiceForQuotePayment(client, id, paymentId, pay);
  return SETTLED;
}
