-- Migration 0242: view_data.associations shows the same rows as before, and a
-- lookup by object name reaches the indexes on crm.pc_0005. Rolled back.
\set ON_ERROR_STOP 1
begin;

do $t$
declare
  v_ct text;
  v_co text;
  v_label text;
  v_n integer;
  v_line text;
  v_plan text := '';
begin
  perform set_config('crm.actor', 'test', true);
  insert into crm.pc_0010 (name) values ('Speed contact') returning pc_0010_id into v_ct;
  insert into crm.pc_0011 (name) values ('Speed Co') returning pc_0011_id into v_co;
  perform meta.associate('contacts', v_ct, 'companies', v_co);
  insert into meta.pc_0004 (from_object_type, to_object_type, label, inverse_label)
    values ('pc_0010', 'pc_0011', 'Speed label', 'Speed inverse') returning pc_0004_id into v_label;
  insert into crm.pc_0005 (label_id, from_object_type, from_id, to_object_type, to_id)
    values (v_label, 'pc_0010', v_ct, 'pc_0011', v_co);

  -- the same rows as crm.associations_both plus the object names
  with before as (
    select a.*, o.api_name as object, oo.api_name as other_object
    from crm.associations_both a
    join meta.pc_0001 o on o.object_type_id = a.object_type_id
    join meta.pc_0001 oo on oo.object_type_id = a.other_object_type_id
  )
  select count(*) into v_n from (
    (select * from before except all select * from view_data.associations)
    union all
    (select * from view_data.associations except all select * from before)) d;
  if v_n <> 0 then raise exception '% associations differ from before', v_n; end if;

  -- each side of a labelled association reads its own label
  if (select string_agg(object || ':' || label, ',' order by object) from view_data.associations where label_id = v_label)
     is distinct from 'companies:Speed inverse,contacts:Speed label' then
    raise exception 'wrong labels: %', (select string_agg(object || ':' || label, ',' order by object) from view_data.associations where label_id = v_label);
  end if;

  -- by object name and record: both halves search an index by object and record
  -- (on a nearly empty table reading a whole index costs the same, and which one
  -- is picked then depends on when autovacuum last looked: so rows and statistics)
  set constraints all immediate;
  alter table crm.pc_0005 disable trigger user;
  insert into crm.pc_0005 (label_id, from_object_type, from_id, to_object_type, to_id)
    select v_label, 'pc_0010', 'eeeee' || lpad(i::text, 5, '0'), 'pc_0011', 'eeeee' || lpad((i % 700)::text, 5, '0')
    from generate_series(1, 3000) i;
  analyze crm.pc_0005;
  perform set_config('enable_seqscan', 'off', true), set_config('enable_bitmapscan', 'off', true);
  for v_line in execute format(
    'explain (costs off) select other_record_id from view_data.associations where object = %L and other_object = %L and record_id = %L',
    'contacts', 'companies', v_ct)
  loop
    v_plan := v_plan || v_line || E'\n';
  end loop;
  if v_plan !~ 'Index Cond: \(\(from_object_type = o\.object_type_id\) AND \(from_id = '
     or v_plan !~ 'Index Cond: \(\(to_object_type = o\.object_type_id\) AND \(to_id = ' then
    raise exception E'the lookup by object name does not use the association indexes:\n%', v_plan;
  end if;
  raise notice 'ok view associations: same rows, indexed by object name';
end $t$;

rollback;
