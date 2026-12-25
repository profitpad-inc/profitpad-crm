-- Read only. Run on a CRM still at migration 0226.
-- 1. Payments whose original quote or invoice is not certain. n_associated 1 is
-- fine (staff can confirm them); pending with 0 or 2+ is recorded when
-- confirmed, but settles nothing and staff are told.
with p as (
  select p.pc_0024_id id, p.created_by, p.row_created_at at, p.status[1] status, p.method[1] method,
    (select count(distinct (s.object, s.record_id, s.purpose)) from auth.stripe_checkout_sessions s where s.payment_record_id = p.pc_0024_id) checkouts
  from crm.pc_0024 p where p.record_status = 'active'),
a as (
  select x.pay, x.type, x.id, x.created_by, x.row_created_at from (
    select from_id pay, to_object_type type, to_id id, created_by, row_created_at from crm.pc_0005 where from_object_type = 'pc_0024'
    union all select to_id, from_object_type, from_id, created_by, row_created_at from crm.pc_0005 where to_object_type = 'pc_0024') x
  where x.type in ('pc_0022', 'pc_0023'))
select status, method, n_associated, count(*) from (
  select p.*, (select count(distinct (type, id)) from a where a.pay = p.id) n_associated from p
  where checkouts <> 1 and not (p.created_by = 'public'
    and (select count(distinct (type, id)) from a where a.pay = p.id and a.created_by = 'public' and a.row_created_at = p.at) = 1)) u
group by 1, 2, 3 order by 1, 2, 3;
-- 2. Upcoming bookings whose link would stop working: should be 0.
select count(*) from crm.pc_0030 c
where c.manage_key is not null and c.record_status = 'active' and c.status @> '{scheduled}' and c.started_at > now()
  and not exists (select 1 from meta.record_history h where h.object_type_id = 'pc_0030' and h.record_id = c.pc_0030_id
    and h.property = 'manage_key' and h.source = 'booking_page' and h.changed_by = 'public' and h.old_value is null
    and h.new_value #>> '{}' = c.manage_key);
