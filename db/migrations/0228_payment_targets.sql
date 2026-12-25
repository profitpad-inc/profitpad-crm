-- What each payment was started for, written by the payment flow and kept apart
-- from the payment's associations, which people can change: a payment settles
-- this quote or invoice and no other (api/src/payments/fulfil.ts).
create table auth.payment_targets (
  payment_id text primary key references crm.pc_0024 (pc_0024_id) on delete cascade,
  -- all null: a payment older than this table whose original quote or invoice is
  -- not certain; the API then uses the single one it is associated with
  object text,
  record_id text,
  purpose text,
  -- the quote or invoice has had its payment: never done twice
  fulfilled boolean not null default false,
  check (coalesce(
    (object is null and record_id is null and purpose is null)
    or (record_id is not null
      and ((object = 'invoices' and purpose = 'invoice') or (object = 'quotes' and purpose in ('quote_deposit', 'quote_full')))), false))
);
create index payment_targets_payable_idx on auth.payment_targets (object, record_id);
grant select, insert, update (fulfilled) on auth.payment_targets to pc_api;

-- The quote or invoice a payment reported on a public page was made for: the
-- association made with it, in the same transaction and by the public page.
-- Associations cannot be edited, only removed and made again, by someone else
-- and later. No row when that is not certain. The API uses this too, for a
-- payment the version before made while the update ran.
create function auth.original_payment_target(p_payment text)
returns table (object text, record_id text, purpose text)
language sql stable
set search_path to 'pg_catalog', 'pg_temp'
as $$
  with made as (
    select case when a.from_object_type = 'pc_0024' then a.to_object_type else a.from_object_type end as type,
           case when a.from_object_type = 'pc_0024' then a.to_id else a.from_id end as id
    from crm.pc_0024 p
    join crm.pc_0005 a on (a.from_object_type = 'pc_0024' and a.from_id = p.pc_0024_id)
      or (a.to_object_type = 'pc_0024' and a.to_id = p.pc_0024_id)
    where p.pc_0024_id = p_payment and p.created_by = 'public'
      and a.created_by = 'public' and a.row_created_at = p.row_created_at
  ), payable as (
    select distinct type, id from made where type in ('pc_0022', 'pc_0023')
  ), first_purpose as (
    select h.new_value ->> 0 as purpose from meta.record_history h
    where h.object_type_id = 'pc_0024' and h.record_id = p_payment and h.property = 'purpose' and h.old_value is null
    order by h.id limit 1
  ), known as (
    select coalesce((select purpose from first_purpose),
                    (select p.purpose[1] from crm.pc_0024 p where p.pc_0024_id = p_payment)) as purpose
  )
  select case y.type when 'pc_0023' then 'invoices' else 'quotes' end, y.id,
         case y.type when 'pc_0023' then 'invoice' else k.purpose end
  from payable y cross join known k
  where (select count(*) from payable) = 1
    and (y.type = 'pc_0023' or k.purpose in ('quote_deposit', 'quote_full'))
$$;
revoke all on function auth.original_payment_target(text) from public;
grant execute on function auth.original_payment_target(text) to pc_api;

-- Stripe payments: the checkout says what was paid.
insert into auth.payment_targets (payment_id, object, record_id, purpose, fulfilled)
select p.pc_0024_id, s.object, s.record_id, s.purpose,
       coalesce(p.status[1] in ('succeeded', 'refunded', 'disputed'), false)
from crm.pc_0024 p
join (
  select payment_record_id, min(object) as object, min(record_id) as record_id, min(purpose) as purpose
  from auth.stripe_checkout_sessions
  where payment_record_id is not null
  group by payment_record_id
  having count(distinct (object, record_id, purpose)) = 1
) s on s.payment_record_id = p.pc_0024_id
where (s.object = 'invoices' and s.purpose = 'invoice') or (s.object = 'quotes' and s.purpose <> 'invoice');

-- e-Transfers: the association made with them.
insert into auth.payment_targets (payment_id, object, record_id, purpose, fulfilled)
select p.pc_0024_id, t.object, t.record_id, t.purpose,
       coalesce(p.status[1] in ('succeeded', 'refunded', 'disputed'), false)
from crm.pc_0024 p cross join lateral auth.original_payment_target(p.pc_0024_id) t
on conflict do nothing;

-- The rest (payments added by hand, or associated anew since).
insert into auth.payment_targets (payment_id, fulfilled)
select p.pc_0024_id, coalesce(p.status[1] in ('succeeded', 'refunded', 'disputed'), false)
from crm.pc_0024 p
on conflict do nothing;
