-- The original payable is written by the payment flow, outside the CRM
-- property registry and independent of its editable associations.
create table auth.payment_targets (
  payment_id text primary key references crm.pc_0024 (pc_0024_id) on delete cascade,
  object text not null,
  record_id text not null,
  purpose text not null,
  fulfilled boolean not null default false,
  check ((object = 'invoices' and purpose = 'invoice')
      or (object = 'quotes' and purpose in ('quote_deposit', 'quote_full')))
);

create index payment_targets_payable_idx on auth.payment_targets (object, record_id);
grant select, insert, update (fulfilled) on auth.payment_targets to pc_api;

-- Only Stripe has an independent record of the original payable for existing
-- payments. Leave unbound or ambiguous records for manual reconciliation.
insert into auth.payment_targets (payment_id, object, record_id, purpose, fulfilled)
select p.pc_0024_id, s.object, s.record_id, s.purpose,
       coalesce(p.status[1] in ('succeeded', 'refunded', 'disputed'), false)
from crm.pc_0024 p
join (
  select payment_record_id, min(object) as object, min(record_id) as record_id, min(purpose) as purpose
  from auth.stripe_checkout_sessions
  where payment_record_id is not null
  group by payment_record_id
  having count(*) = 1
) s on s.payment_record_id = p.pc_0024_id;
