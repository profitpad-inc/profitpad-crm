-- "Other" is not a default lifecycle stage (migration 0211)
\set ON_ERROR_STOP on
begin;

do $t$
begin
  if (select array_agg(o.api_value order by o.display_order) from meta.pc_0003 o join meta.pc_0002 p on p.pc_0002_id = o.property_id
      where p.object_type_id = 'pc_0010' and p.api_name = 'lifecycle_stage') <> array['lead', 'mql', 'sql', 'opportunity', 'customer'] then
    raise exception 'the default lifecycle stages are wrong';
  end if;
  -- an install where a contact has it
  perform meta.add_option('contacts', 'lifecycle_stage', 'other', 'Other', 6);
  insert into crm.pc_0010 (first_name, lifecycle_stage) values ('Stage test', '{other}');
end $t$;

\ir ../migrations/0211_lifecycle_stage_without_other.sql

do $t$
begin
  if (select o.record_status from meta.pc_0003 o join meta.pc_0002 p on p.pc_0002_id = o.property_id
      where p.object_type_id = 'pc_0010' and p.api_name = 'lifecycle_stage' and o.api_value = 'other') is distinct from 'archived' then
    raise exception 'a stage in use was not archived';
  end if;
  if (select lifecycle_stage from crm.pc_0010 where first_name = 'Stage test') is distinct from '{other}' then
    raise exception 'the contact lost its stage';
  end if;
end $t$;

rollback;
\echo lifecycle stage tests passed
