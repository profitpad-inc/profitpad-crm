-- Migration 0256: a new choice or user swaps only the list of accepted values.
-- Indexes, triggers and the other checks stay, the check always holds every
-- choice, and values outside it are refused. Rolled back.
\set ON_ERROR_STOP on
begin;
set local crm.actor = 'test';

create or replace function meta._t_refused(p_sql text) returns boolean language plpgsql as $$
begin
  execute p_sql;
  return false;
exception when check_violation then
  return true;
end $$;

-- everything the rules made for one property, except the list of values
create or replace function meta._t_rest(p_id text) returns text language sql as $$
  select string_agg(x, e'\n' order by x) from (
    select 'c ' || oid || conname || pg_get_constraintdef(oid) as x from pg_constraint where conname like 'pcc_' || p_id || '%' and conname not like '%_values'
    union all select 'i ' || oid || relfilenode from pg_class where relname like 'pci_' || p_id || '%'
    union all select 't ' || oid from pg_trigger where tgname = 'pcu_' || p_id
    union all select 'd ' || pg_get_expr(d.adbin, d.adrelid) from pg_attrdef d join meta.pc_0002 p on p.pc_0002_id = p_id
      join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum and a.attname = p.api_name
      where d.adrelid = format('crm.%I', p.object_type_id)::regclass
  ) y
$$;

create or replace function meta._t_pid(p_object text, p_name text) returns text language sql as $$
  select p.pc_0002_id from meta.pc_0002 p join meta.pc_0001 o using (object_type_id) where o.api_name = p_object and p.api_name = p_name
$$;

-- the check, compared with the choices the property has
create or replace function meta._t_check_is_right(p_id text) returns void language plpgsql as $$
declare
  v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint where conname = 'pcc_' || p_id || '_values';
  if v_def is null or (select bool_or(position(o.api_value in v_def) = 0) from meta.pc_0003 o where o.property_id = p_id) then
    raise exception 'the check of % misses a choice: %', p_id, v_def;
  end if;
end $$;

do $t$
declare
  v_obj text;
  v_tbl text;
  a text; b text; c text; own text;
  v_before text; v_before_own text; v_before_b text;
  v_oid oid;
  v_list text;
  v_user text;
  v_user2 text;
begin
  v_obj := meta.create_object('option_lock_test', 'Option lock test', 'Option lock tests', null);
  v_tbl := v_obj;
  perform meta.create_property('option_lock_test', 'Dotted.stage', 'Stage', 'dropdown', '{"single_value": true}', null,
    '[{"api_value": "one", "label": "One"}, {"api_value": "two", "label": "Two"}]');
  perform meta.create_property('option_lock_test', 'tags', 'Tags', 'dropdown', '{}', null, '[{"api_value": "x", "label": "X"}]');
  perform meta.create_property('option_lock_test', 'empty_one', 'Empty one', 'dropdown', '{}', null, '[]');
  perform meta.create_property('option_lock_test', 'person', 'Person', 'dropdown', '{"single_value": true, "auto_append_users": true}');
  a := meta._t_pid('option_lock_test', 'Dotted.stage');
  b := meta._t_pid('option_lock_test', 'tags');
  c := meta._t_pid('option_lock_test', 'empty_one');
  own := meta._t_pid('option_lock_test', 'person');
  perform meta.update_property('option_lock_test', 'Dotted.stage', null, null, '{"single_value": true, "default_value": "one"}');
  execute format('insert into crm.%I (name, "Dotted.stage", tags) values (''r1'', ''{two}'', ''{x}'')', v_tbl);

  -- a new choice
  v_before := meta._t_rest(a);
  perform meta.add_option('option_lock_test', 'Dotted.stage', 'three.3', 'Three');
  if meta._t_rest(a) is distinct from v_before then raise exception 'adding a choice rebuilt more than the list of values'; end if;
  perform meta._t_check_is_right(a);
  execute format('update crm.%I set "Dotted.stage" = ''{three.3}''', v_tbl);
  if not meta._t_refused(format('update crm.%I set "Dotted.stage" = ''{four}''', v_tbl)) then raise exception 'a value that is no choice was accepted'; end if;
  if not meta._t_refused(format('update crm.%I set "Dotted.stage" = ''{one,two}''', v_tbl)) then raise exception 'two values were accepted in a single choice'; end if;
  if not meta._t_refused(format('update crm.%I set "Dotted.stage" = null', v_tbl)) then raise exception 'a dropdown with a default became empty'; end if;

  -- the first choice of an empty dropdown
  perform meta.add_option('option_lock_test', 'empty_one', 'first', 'First');
  execute format('update crm.%I set empty_one = ''{first}''', v_tbl);
  if not meta._t_refused(format('update crm.%I set empty_one = ''{second}''', v_tbl)) then raise exception 'empty_one took an unknown value'; end if;

  -- renaming and archiving a choice leave the check as it is, and its value stays allowed
  select oid into v_oid from pg_constraint where conname = 'pcc_' || a || '_values';
  perform meta.update_option('option_lock_test', 'Dotted.stage', 'two', 'Second');
  perform meta.update_option('option_lock_test', 'Dotted.stage', 'two', p_record_status => 'archived');
  if v_oid is distinct from (select oid from pg_constraint where conname = 'pcc_' || a || '_values') then raise exception 'renaming touched the check'; end if;
  execute format('update crm.%I set "Dotted.stage" = ''{two}''', v_tbl);

  -- removing: refused while used, then the value is not accepted any more
  begin
    perform meta.delete_option('option_lock_test', 'Dotted.stage', 'two');
    raise exception 'a used choice was removed';
  exception when object_in_use then null;
  end;
  execute format('update crm.%I set "Dotted.stage" = ''{one}''', v_tbl);
  perform meta.delete_option('option_lock_test', 'Dotted.stage', 'two');
  if not meta._t_refused(format('update crm.%I set "Dotted.stage" = ''{two}''', v_tbl)) then raise exception 'a removed choice is still accepted'; end if;
  perform meta.add_option('option_lock_test', 'Dotted.stage', 'two', 'Two again');
  execute format('update crm.%I set "Dotted.stage" = ''{two}''', v_tbl);

  -- a dropdown whose check is missing gets all its rules
  execute format('alter table crm.%I drop constraint %I, drop constraint %I', v_tbl, 'pcc_' || b || '_values', 'pcc_' || b || '_shape');
  perform meta.add_option('option_lock_test', 'tags', 'y', 'Y');
  if not meta._t_refused(format('update crm.%I set tags = ''{x,x}''', v_tbl)) then raise exception 'the missing rules were not built'; end if;
  if not meta._t_refused(format('update crm.%I set tags = ''{z}''', v_tbl)) then raise exception 'tags took an unknown value'; end if;

  -- shared lists: linking and adding reach every member, removing too
  v_list := meta.create_option_list('option_lock_list', 'Option lock list');
  v_before_b := meta._t_rest(b);
  perform meta.link_option_list('option_lock_list', 'option_lock_test', 'tags');
  perform meta.link_option_list('option_lock_list', 'option_lock_test', 'empty_one');
  if meta._t_rest(b) is distinct from v_before_b then raise exception 'linking rebuilt more than the list of values'; end if;
  execute format('update crm.%I set empty_one = ''{y}'', tags = ''{first}''', v_tbl);
  perform meta.add_option('option_lock_test', 'tags', 'shared', 'Shared');
  perform meta._t_check_is_right(b);
  perform meta._t_check_is_right(c);
  if meta._t_rest(b) is distinct from v_before_b then raise exception 'a shared choice rebuilt more than the list of values'; end if;
  execute format('update crm.%I set empty_one = ''{shared}''', v_tbl);
  execute format('update crm.%I set empty_one = null', v_tbl);
  perform meta.delete_option('option_lock_test', 'tags', 'shared');
  if not meta._t_refused(format('update crm.%I set empty_one = ''{shared}''', v_tbl)) then raise exception 'a removed shared choice is still accepted'; end if;

  -- users
  v_before_own := meta._t_rest(own);
  insert into crm.pc_0000 (first_name, last_name) values ('Option', 'Lock') returning pc_0000_id into v_user;
  if meta._t_rest(own) is distinct from v_before_own then raise exception 'adding a user rebuilt more than the list of values'; end if;
  perform meta._t_check_is_right(own);
  execute format('update crm.%I set person = array[%L]', v_tbl, v_user);
  if not meta._t_refused(format('update crm.%I set person = ''{ffffffffff}''', v_tbl)) then raise exception 'person took an unknown user'; end if;
  select oid into v_oid from pg_constraint where conname = 'pcc_' || own || '_values';
  update crm.pc_0000 set last_name = 'Renamed' where pc_0000_id = v_user;
  update crm.pc_0000 set status = '{deactivated}' where pc_0000_id = v_user;
  if v_oid is distinct from (select oid from pg_constraint where conname = 'pcc_' || own || '_values') then raise exception 'renaming or deactivating a user touched the check'; end if;
  if (select o.record_status from meta.pc_0003 o where o.property_id = own and o.api_value = v_user) is distinct from 'archived' then
    raise exception 'a deactivated user is still an active choice';
  end if;
  -- their records keep them and can still be saved
  execute format('update crm.%I set name = ''r1 again'', person = person', v_tbl);
  update crm.pc_0000 set status = '{active}' where pc_0000_id = v_user;
  if (select o.record_status from meta.pc_0003 o where o.property_id = own and o.api_value = v_user) <> 'active' then raise exception 'a user who is back is no choice'; end if;
  -- two at once
  insert into crm.pc_0000 (first_name, last_name) values ('Two', 'A'), ('Two', 'B');
  perform meta._t_check_is_right(own);
end $t$;

-- on every dropdown the short way leaves what the long way would
do $t$
declare
  v record;
  v_short text;
  v_long text;
begin
  for v in select pc_0002_id, object_type_id from meta.pc_0002 where type = 'dropdown'
    and exists (select 1 from pg_constraint where conname = 'pcc_' || pc_0002_id || '_values')
    and object_type_id in ('pc_0010', 'pc_0012') loop
    insert into meta.pc_0003 (property_id, api_value, label, display_order) values (v.pc_0002_id, 'zz_short', 'ZZ short', 999);
    perform meta._apply_option_values(v.pc_0002_id);
    select string_agg(conname || ' ' || replace(pg_get_constraintdef(oid), ' NOT VALID', ''), e'\n' order by conname) into v_short from pg_constraint where conname like 'pcc_' || v.pc_0002_id || '%';
    perform meta._apply_property_rules(v.pc_0002_id, false);
    select string_agg(conname || ' ' || replace(pg_get_constraintdef(oid), ' NOT VALID', ''), e'\n' order by conname) into v_long from pg_constraint where conname like 'pcc_' || v.pc_0002_id || '%';
    if v_short is distinct from v_long then raise exception E'% differs:\n%\n%', v.pc_0002_id, v_short, v_long; end if;
  end loop;
end $t$;

rollback;
\echo option value tests passed
