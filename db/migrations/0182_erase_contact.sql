-- Erasing a person (GDPR right to erasure) and a suppression list so they are
-- not emailed again by mistake (api/src/personal-data.ts, docs/gdpr.md).
--
-- meta.delete_record only wipes the contact row. meta.erase_contact also
-- wipes what is about the person:
--   - the contact and every contact merged into it;
--   - its calls, emails, notes, tasks, form submissions, card scans, marketing
--     event participations and object event occurrences, unless another
--     contact is on the same record (then only the association goes, so the
--     other person's history stays whole);
--   - comments on what is erased, and files associated only with what is
--     erased (or in the contact's business card);
--   - page views (the person's and their browsers' anonymous ones), campaign
--     sends, email events and soft bounces for their addresses, mailbox
--     send and open tracking, automation runs and enrollments, webhook
--     deliveries and pending outbox rows, list memberships, owner rotation
--     names;
--   - edit history values (in Strict mode the rows stay as the audit trail of
--     who changed what and when, with the values blanked).
-- Companies, deals, quotes, invoices and other records stay; only their
-- association with the person goes. The access log (ids only) stays.
--
-- auth.erased_emails keeps a SHA-256 of each erased address (lower case,
-- trimmed), never the address. When an import, the API or a person in the CRM
-- later saves a contact with one of those addresses, the contact is opted out
-- of marketing email with the reason "Erased earlier". When the person comes
-- back by themselves (a public form or booking page), their address leaves
-- the list.

create table auth.erased_emails (
  email_hash text primary key check (email_hash ~ '^[0-9a-f]{64}$'),
  erased_at timestamptz not null default now(),
  erased_by text check (char_length(erased_by) <= 100)
);
grant select on auth.erased_emails to pc_api;

select meta.add_option('contacts', 'email_opt_out_reason', 'erased', 'Erased earlier');

create function meta.email_hash(p_email text) returns text
  language sql immutable strict
  set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$ select encode(sha256(convert_to(lower(btrim(p_email)), 'UTF8')), 'hex') $$;
grant execute on function meta.email_hash(text) to pc_api;

-- What erasing a contact does, one row per record:
--   erase       wiped with meta.delete_record
--   keep_shared a personal record another contact is also on: only the
--               association goes
--   unassociate any other associated record (company, deal...): only the
--               association goes
create function meta.erase_contact_plan(p_id text)
  returns table (object_type_id text, record_id text, action text)
  language plpgsql stable security definer
  set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_status text;
  v_people text[];
  -- calls, emails, notes, tasks, form submissions, card scans, marketing
  -- event participations, object event occurrences
  v_personal text[] := array['pc_0030', 'pc_0031', 'pc_0032', 'pc_0033', 'pc_0053', 'pc_0056', 'pc_0061', 'pc_0063'];
begin
  select c.record_status into v_status from crm.pc_0010 c where c.pc_0010_id = p_id;
  if v_status is null or v_status = 'deleted' then
    perform meta._fail(format('contact %s does not exist', p_id), 'P0002');
  end if;
  if v_status = 'merged' then
    perform meta._fail(format('contact %s was merged into another contact: erase that one', p_id));
  end if;
  v_people := array[p_id] || coalesce((select array_agg(c.pc_0010_id) from crm.pc_0010 c
    where c.merged_into_id = p_id and c.record_status = 'merged'), '{}');

  return query
  with direct as (
    select distinct a.other_object_type_id as ot, a.other_record_id as rid
    from crm.associations_both a
    where a.object_type_id = 'pc_0010' and a.record_id = any (v_people)
  ),
  personal as (
    select d.ot, d.rid, exists (
      select 1 from crm.associations_both b
      join crm.pc_0010 c on c.pc_0010_id = b.other_record_id
      where b.object_type_id = d.ot and b.record_id = d.rid and b.other_object_type_id = 'pc_0010'
        and not b.other_record_id = any (v_people) and c.record_status in ('active', 'archived')
    ) as shared
    from direct d where d.ot = any (v_personal)
  ),
  -- the people and their personal records nobody else is on
  core as (
    select 'pc_0010'::text as ot, unnest(v_people) as rid
    union
    select p.ot, p.rid from personal p where not p.shared
  ),
  comments as (
    select distinct b.other_record_id as rid
    from crm.associations_both b
    where (b.object_type_id, b.record_id) in (select ot, rid from core)
      and b.other_object_type_id = 'pc_0034'
  ),
  file_candidates as (
    select b.other_record_id as rid
    from crm.associations_both b
    where (b.object_type_id, b.record_id) in (select ot, rid from core) and b.other_object_type_id = 'pc_0050'
    union
    select unnest(c.business_card) from crm.pc_0010 c where c.pc_0010_id = any (v_people) and c.business_card is not null
    union
    select unnest(s.card_image) from crm.pc_0056 s
    where s.pc_0056_id in (select rid from core where ot = 'pc_0056') and s.card_image is not null
  ),
  files as (
    select f.rid, (
      exists (
        select 1 from crm.associations_both b
        where b.object_type_id = 'pc_0050' and b.record_id = f.rid
          and (b.other_object_type_id, b.other_record_id) not in (select ot, rid from core)
          and not (b.other_object_type_id = 'pc_0034' and b.other_record_id in (select rid from comments))
      )
      or exists (
        select 1 from auth.mailbox_sends m
        where f.rid = any (m.file_ids) and not m.email_id in (select rid from core where ot = 'pc_0031')
      )
    ) as shared
    from (select distinct rid from file_candidates) f
    join crm.pc_0050 x on x.pc_0050_id = f.rid and x.record_status <> 'deleted'
  ),
  plan as (
    select ot, rid, 'erase'::text as act from core
    union all select 'pc_0034', rid, 'erase' from comments
    union all select 'pc_0050', rid, case when shared then 'keep_shared' else 'erase' end from files
    union all select p.ot, p.rid, 'keep_shared' from personal p where p.shared
    union all
    select d.ot, d.rid, 'unassociate' from direct d
    where not d.ot = any (v_personal) and d.ot <> 'pc_0034'
      and not (d.ot = 'pc_0050' and d.rid in (select rid from files))
  )
  select distinct on (plan.ot, plan.rid) plan.ot, plan.rid, plan.act
  from plan
  order by plan.ot, plan.rid, case plan.act when 'erase' then 0 when 'keep_shared' then 1 else 2 end;
end $$;
revoke all on function meta.erase_contact_plan(text) from public;
grant execute on function meta.erase_contact_plan(text) to pc_api;

-- Erases the contact as planned above. Returns what it removed, as counts
-- (no personal data), for the security log.
create function meta.erase_contact(p_id text) returns jsonb
  language plpgsql security definer
  set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_people text[];
  v_emails text[];
  v_strict boolean := coalesce((select strict_mode from auth.security_settings where id), false);
  v_counts jsonb := '{}';
  v_records jsonb := '{}';
  v_n bigint;
  v_ots text[];
  v_rids text[];
  v_kept bigint;
  v_unassociated bigint;
  r record;
begin
  perform 1 from crm.pc_0010 where pc_0010_id = p_id for update;
  select coalesce(array_agg(pl.object_type_id order by pl.object_type_id, pl.record_id) filter (where pl.action = 'erase'), '{}'),
         coalesce(array_agg(pl.record_id order by pl.object_type_id, pl.record_id) filter (where pl.action = 'erase'), '{}'),
         count(*) filter (where pl.action = 'keep_shared'),
         count(*) filter (where pl.action = 'unassociate')
    into v_ots, v_rids, v_kept, v_unassociated
  from meta.erase_contact_plan(p_id) pl;
  select array_agg(e.record_id) into v_people from unnest(v_ots, v_rids) as e(object_type_id, record_id) where e.object_type_id = 'pc_0010';

  -- every address the person had, before their values go
  select coalesce(array_agg(distinct x.addr), '{}') into v_emails from (
    select lower(btrim(j ->> 'value')) as addr
    from crm.pc_0010 c, jsonb_array_elements(coalesce(c.email, '[]'::jsonb)) j
    where c.pc_0010_id = any (v_people)
    union
    select lower(btrim(o.email)) from auth.email_outbox o where o.contact_id = any (v_people)
  ) x where coalesce(x.addr, '') <> '';
  insert into auth.erased_emails (email_hash, erased_by)
  select meta.email_hash(a), left(meta.actor(), 100) from unnest(v_emails) a
  on conflict (email_hash) do nothing;

  -- tracking and sending tables keyed by what is erased
  delete from auth.mailbox_sends where email_id in (select e.record_id from unnest(v_ots, v_rids) as e(object_type_id, record_id) where e.object_type_id = 'pc_0031');
  delete from auth.mailbox_logged where email_id in (select e.record_id from unnest(v_ots, v_rids) as e(object_type_id, record_id) where e.object_type_id = 'pc_0031');
  delete from auth.booking_emails where call_id in (select e.record_id from unnest(v_ots, v_rids) as e(object_type_id, record_id) where e.object_type_id = 'pc_0030');

  -- comments first, then files and activities, then merged contacts, the contact last
  for r in
    select e.object_type_id, e.record_id from unnest(v_ots, v_rids) as e(object_type_id, record_id)
    order by case when e.object_type_id = 'pc_0034' then 0 when e.object_type_id = 'pc_0050' then 1
                  when e.object_type_id <> 'pc_0010' then 2 when e.record_id <> p_id then 3 else 4 end,
             e.object_type_id, e.record_id
  loop
    perform meta.delete_record(r.object_type_id, r.record_id);
    v_records := jsonb_set(v_records, array[r.object_type_id], to_jsonb(coalesce((v_records ->> r.object_type_id)::int, 0) + 1));
  end loop;
  -- associations of kept records with the person went with the delete

  -- Strict mode keeps history rows (meta.delete_record): blank their values
  update meta.record_history h set old_value = null, new_value = null
  from unnest(v_ots, v_rids) as e(object_type_id, record_id)
  where h.object_type_id = e.object_type_id and h.record_id = e.record_id
    and h.property <> 'record_status' and (h.old_value is not null or h.new_value is not null);
  if not v_strict then
    delete from meta.record_history h using unnest(v_ots, v_rids) as e(object_type_id, record_id)
    where h.object_type_id = e.object_type_id and h.record_id = e.record_id and h.property <> 'record_status';
  end if;

  delete from auth.page_views where contact_id = any (v_people)
    or visitor_id in (select w.visitor_id from auth.web_visitors w where w.contact_id = any (v_people));
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('page_views', v_n);
  delete from auth.web_visitors where contact_id = any (v_people);

  delete from auth.email_outbox where contact_id = any (v_people);
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('campaign_sends', v_n);
  delete from auth.email_events where lower(btrim(recipient)) = any (v_emails);
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('email_events', v_n);
  delete from auth.email_soft_bounces where email = any (v_emails);

  delete from auth.automation_runs ar using unnest(v_ots, v_rids) as e(object_type_id, record_id)
  where ar.object_type_id = e.object_type_id and ar.record_id = e.record_id;
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('automation_runs', v_n);
  delete from auth.automation_enrollments ae using unnest(v_ots, v_rids) as e(object_type_id, record_id)
  where ae.object_type_id = e.object_type_id and ae.record_id = e.record_id;
  delete from auth.webhook_deliveries w using unnest(v_ots, v_rids) as e(object_type_id, record_id)
  where w.object_type_id = e.object_type_id and w.record_id = e.record_id;
  -- pending change rows carry values; the record_status one (deleted) still goes out
  delete from meta.webhook_outbox o using unnest(v_ots, v_rids) as e(object_type_id, record_id)
  where o.object_type_id = e.object_type_id and o.record_id = e.record_id and o.property <> 'record_status';
  delete from meta.automation_outbox o using unnest(v_ots, v_rids) as e(object_type_id, record_id)
  where o.object_type_id = e.object_type_id and o.record_id = e.record_id and o.property <> 'record_status';
  delete from meta.list_members m using crm.pc_0064 l
  where l.pc_0064_id = m.list_id and l.list_object = 'contacts' and m.record_id = any (v_people);
  delete from meta.list_member_changes m using crm.pc_0064 l
  where l.pc_0064_id = m.list_id and l.list_object = 'contacts' and m.record_id = any (v_people);
  update auth.owner_rotation_assignments a set record_name = null
  from unnest(v_ots, v_rids) as e(object_type_id, record_id) where a.object_type_id = e.object_type_id and a.record_id = e.record_id and a.record_name is not null;

  return v_counts || jsonb_build_object(
    'records', v_records,
    'addresses', cardinality(v_emails),
    'kept_shared', v_kept,
    'unassociated', v_unassociated
  );
end $$;
revoke all on function meta.erase_contact(text) from public;
grant execute on function meta.erase_contact(text) to pc_api;

-- An address on the suppression list coming back: opted out, unless the
-- person sent a public form or booked a meeting themselves (then the address
-- leaves the list). Named to run before before_write, which then sees it.
create function meta.tg_erased_email_check() returns trigger
  language plpgsql security definer
  set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_hashes text[];
begin
  if new.record_status = 'deleted' or new.email is null or jsonb_typeof(new.email) <> 'array' then return new; end if;
  if tg_op = 'UPDATE' and new.email is not distinct from old.email then return new; end if;
  if not exists (select 1 from auth.erased_emails) then return new; end if;
  select array_agg(meta.email_hash(j ->> 'value')) into v_hashes
  from jsonb_array_elements(new.email) j where coalesce(btrim(j ->> 'value'), '') <> '';
  if v_hashes is null or not exists (select 1 from auth.erased_emails where email_hash = any (v_hashes)) then return new; end if;
  if meta.source() in ('public_form', 'booking_page') then
    delete from auth.erased_emails where email_hash = any (v_hashes);
  else
    new.email_opt_out := '{true}';
    new.email_opt_out_reason := '{erased}';
    new.email_opt_out_at := coalesce(new.email_opt_out_at, now());
  end if;
  return new;
end $$;
create trigger aa_erased_email before insert or update on crm.pc_0010
  for each row execute function meta.tg_erased_email_check();
