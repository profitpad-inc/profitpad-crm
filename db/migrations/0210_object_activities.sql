-- Activities on custom objects are opt-in: calls, emails, text messages and
-- form submissions each have a switch (Settings > Objects), off to begin with,
-- also on the custom objects there are already. Notes and tasks are always on.
-- Off only hides them on the record pages: nothing is deleted, and turning one
-- on shows what is associated already. Built-in objects are not affected.
--
-- sms_messages shows the texts of the record's associated contacts
-- (docs/sms.md); a text itself is still associated only with contacts.

alter table meta.pc_0001 add column activity_types text[] not null default '{}';
alter table meta.pc_0001 add constraint pc_0001_activity_types_check
  check (activity_types <@ array['calls', 'emails', 'sms_messages', 'form_submissions']);

-- p_types: every optional activity that is on (notes and tasks may be in it)
create function meta.set_object_activities(p_object text, p_types text[]) returns void
  language plpgsql security definer
  set search_path to 'pg_catalog', 'public', 'pg_temp'
  as $$
declare
  v_obj meta.pc_0001 := meta._resolve_record_object(p_object);
  v_types text[];
  v_bad text;
begin
  if v_obj.kind <> 'custom' then
    perform meta._fail('activities can only be turned on or off for custom objects');
  end if;
  select x into v_bad from unnest(p_types) x
  where x is null or x not in ('calls', 'emails', 'sms_messages', 'form_submissions', 'notes', 'tasks') limit 1;
  if found then
    perform meta._fail(format('"%s" is not an activity: use calls, emails, sms_messages or form_submissions (notes and tasks are always on)', v_bad));
  end if;
  select coalesce(array_agg(distinct x order by x), '{}') into v_types from unnest(p_types) x where x not in ('notes', 'tasks');
  if v_types = v_obj.activity_types then
    return;
  end if;
  update meta.pc_0001 set activity_types = v_types where object_type_id = v_obj.object_type_id;
  perform meta._log_change('set_object_activities', v_obj.object_type_id, null,
    jsonb_build_object('activity_types', v_types, 'previous', v_obj.activity_types));
end $$;

revoke all on function meta.set_object_activities(text, text[]) from public;
grant execute on function meta.set_object_activities(text, text[]) to pc_api;

-- The defense package's objects about people keep Calls and Emails where it is
-- installed already (new installs: "activities" in its manifest.json).
select meta.set_object_activities(o.object_type_id, array['calls', 'emails'])
from meta.pc_0001 o
where o.kind = 'custom' and o.api_name in ('partnerships', 'oem_integrations', 'proposals', 'leads')
  and exists (select 1 from meta.package_items i where i.package = 'defense' and i.kind = 'object' and i.created and i.object_type_id = o.object_type_id);

-- Contacts by phone number: incoming texts look them up, and a conversation
-- says which other contacts share its number.
create index pc_0010_phone_idx on crm.pc_0010 using gin (phone jsonb_path_ops) where record_status = 'active';
