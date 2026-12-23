-- Activities on custom objects (0210): opt-in, checked, logged, and only for
-- custom objects. Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';

do $t$
declare
  v_code text;
  v_ok boolean;
  v_bad text[];
begin
  v_code := meta.create_object('activity_things', 'Thing', 'Things', null);
  if (select activity_types from meta.pc_0001 where object_type_id = v_code) <> '{}' then raise exception 'a new custom object starts with activities on'; end if;
  if not (meta.association_allowed(v_code, 'pc_0010') and meta.association_allowed(v_code, 'pc_0030') and meta.association_allowed(v_code, 'pc_0031') and meta.association_allowed(v_code, 'pc_0053')) then
    raise exception 'a custom object cannot have an activity it offers';
  end if;
  perform meta.set_object_activities('activity_things', array['sms_messages', 'calls', 'calls', 'notes']);
  if (select activity_types from meta.pc_0001 where object_type_id = v_code) <> array['calls', 'sms_messages'] then raise exception 'the activities were not turned on'; end if;
  if (select count(*) from meta.schema_changes where action = 'set_object_activities' and object_type_id = v_code) <> 1 then raise exception 'the change was not logged once'; end if;
  perform meta.set_object_activities(v_code, '{}');
  if (select activity_types from meta.pc_0001 where object_type_id = v_code) <> '{}' then raise exception 'the activities were not turned off'; end if;
  foreach v_bad slice 1 in array array[['activity_things', 'signing_requests'], ['deals', 'calls']] loop
    v_ok := false;
    begin
      perform meta.set_object_activities(v_bad[1], array[v_bad[2]]);
    exception when others then v_ok := true;
    end;
    if not v_ok then raise exception '% was allowed on %', v_bad[2], v_bad[1]; end if;
  end loop;
  if not has_function_privilege('pc_api', 'meta.set_object_activities(text, text[])', 'execute') then raise exception 'the API cannot set the activities'; end if;
end $t$;

rollback;
\echo object activities tests passed
