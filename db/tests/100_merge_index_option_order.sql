-- Migrations 0257 and 0258: every object finds its merged records by an
-- index, new objects too, and a dropdown's order is saved in one call. Rolled back.
\set ON_ERROR_STOP on
begin;
set local crm.actor = 'test';

do $t$
declare
  v_obj text;
  v_missing text;
  a text; b text; c text;
  v_plan text;
  v_order text;
  v_member text;
begin
  v_obj := meta.create_object('merge_index_test', 'Merge index test', 'Merge index tests', null);
  select string_agg(o.api_name, ', ') into v_missing from meta.pc_0001 o
  join pg_attribute t on t.attrelid = to_regclass(format('crm.%I', o.object_type_id)) and t.attname = 'merged_into_id' and not t.attisdropped
  where to_regclass(format('crm.%I', o.object_type_id || '_merged_into_idx')) is null;
  if v_missing is not null then raise exception 'no merge index on %', v_missing; end if;

  -- a chain: b into a, then a into c; b must end at c
  execute format('insert into crm.%I (name) values (''a'') returning %I', v_obj, v_obj || '_id') into a;
  execute format('insert into crm.%I (name) values (''b'') returning %I', v_obj, v_obj || '_id') into b;
  execute format('insert into crm.%I (name) values (''c'') returning %I', v_obj, v_obj || '_id') into c;
  perform meta.merge_records('merge_index_test', a, b);
  perform meta.merge_records('merge_index_test', c, a);
  execute format('select string_agg(merged_into_id, '','') from crm.%I where record_status = ''merged''', v_obj) into v_order;
  if v_order is distinct from c || ',' || c then raise exception 'the merge chain is wrong: %', v_order; end if;
  perform set_config('enable_seqscan', 'off', true);
  execute format('explain (format json) update crm.%I set merged_into_id = %L where merged_into_id = %L', v_obj, a, c) into v_plan;
  if v_plan !~ '_merged_into_idx' then raise exception 'the merge index is not used: %', v_plan; end if;
  perform set_config('enable_seqscan', 'on', true);

  -- order
  perform meta.create_property('merge_index_test', 'stage', 'Stage', 'dropdown', '{}', null,
    '[{"api_value": "a", "label": "A"}, {"api_value": "b", "label": "B"}, {"api_value": "c", "label": "C"}, {"api_value": "d", "label": "D"}]');
  perform meta.create_property('merge_index_test', 'other', 'Other', 'dropdown', '{}', null, '[{"api_value": "d", "label": "D"}]');
  perform meta.create_option_list('order_list', 'Order list');
  perform meta.link_option_list('order_list', 'merge_index_test', 'stage');
  perform meta.link_option_list('order_list', 'merge_index_test', 'other');
  perform meta.update_option('merge_index_test', 'stage', 'b', p_record_status => 'archived');
  perform meta.set_option_order('merge_index_test', 'stage', array['d', 'b']);
  foreach v_member in array array['stage', 'other'] loop
    select string_agg(o.api_value || o.display_order || left(o.record_status, 2), ' ' order by o.display_order) into v_order
    from meta.pc_0003 o join meta.pc_0002 p on p.pc_0002_id = o.property_id where p.object_type_id = v_obj and p.api_name = v_member;
    if v_order is distinct from 'd0ac b1ar a2ac c3ac' then raise exception 'the order of % is wrong: %', v_member, v_order; end if;
  end loop;
  begin
    perform meta.set_option_order('merge_index_test', 'stage', array['a', 'nope']);
    raise exception 'an unknown choice was accepted';
  exception when no_data_found then null;
  end;
  begin
    perform meta.set_option_order('merge_index_test', 'stage', array['a', 'a']);
    raise exception 'a choice named twice was accepted';
  exception when others then if sqlerrm !~ 'twice' then raise; end if;
  end;
  if has_function_privilege('pc_reader', 'meta.set_option_order(text,text,text[])', 'execute')
     or not has_function_privilege('pc_api', 'meta.set_option_order(text,text,text[])', 'execute')
     or has_function_privilege('pc_api', 'meta._apply_option_values(text)', 'execute') then
    raise exception 'the rights are wrong';
  end if;
end $t$;

rollback;
\echo merge index and option order tests passed
