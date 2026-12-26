-- Erasing a contact keeps a file that a record which stays still holds in a
-- file property (another contact's business card, a custom file property).
-- Before, only associations and sent emails counted, so such a file was deleted
-- under the record that uses it.

select set_config('crm.actor', 'system:migration', true);

-- Which of these files are in a file property of a record that is not deleted
-- and not in p_skip ('<object code>:<record id>', the records being erased).
-- Archived properties count too: their values are kept.
create function meta._files_held_elsewhere(p_files text[], p_skip text[]) returns setof text
  language plpgsql stable security definer
  set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  r record;
begin
  if coalesce(cardinality(p_files), 0) = 0 then return; end if;
  for r in
    select p.object_type_id as ot, p.api_name as col from meta.pc_0002 p
    join pg_attribute a on a.attrelid = to_regclass(format('crm.%I', p.object_type_id)) and a.attname = p.api_name and not a.attisdropped
    where p.type = 'file'
  loop
    return query execute format(
      'select distinct f from crm.%1$I t, unnest(t.%2$I) f
       where t.%2$I && $1 and f = any ($1) and t.record_status <> ''deleted'' and not (%3$L || t.%4$I) = any ($2)',
      r.ot, r.col, r.ot || ':', r.ot || '_id') using p_files, coalesce(p_skip, '{}');
  end loop;
end $$;
revoke all on function meta._files_held_elsewhere(text[], text[]) from public;

-- Same as 0207, plus: files held in a file property of a record that stays are kept.
create or replace function meta.erase_contact_plan(p_id text)
  returns table (object_type_id text, record_id text, action text)
  language plpgsql stable security definer
  set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_status text;
  v_people text[];
  -- calls, emails, notes, tasks, form submissions, card scans, marketing
  -- event participations, object event occurrences, text messages
  v_personal text[] := array['pc_0030', 'pc_0031', 'pc_0032', 'pc_0033', 'pc_0053', 'pc_0056', 'pc_0061', 'pc_0063', 'pc_0069'];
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
  candidates as (
    select distinct c.rid from file_candidates c
    join crm.pc_0050 x on x.pc_0050_id = c.rid and x.record_status <> 'deleted'
  ),
  -- files a record that stays holds in a file property
  held as (
    select h.rid from meta._files_held_elsewhere(
      (select array_agg(c.rid) from candidates c),
      (select array_agg(e.ot || ':' || e.rid) from (select ot, rid from core union select 'pc_0034', rid from comments) e)
    ) h(rid)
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
      or f.rid in (select h.rid from held h)
    ) as shared
    from candidates f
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
