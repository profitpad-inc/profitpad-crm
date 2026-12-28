-- Adding a choice to a dropdown, or adding a user (who becomes a choice in
-- every owner dropdown), built all of the property's rules again: its checks,
-- its indexes and its triggers. That took 0.1 s or more per dropdown on large
-- tables, with the table locked for everyone until the save was done.
--   * A new choice changes one thing: the list of values the database accepts.
--     meta._apply_option_values swaps only that check, in one statement, so
--     there is no moment without it. The indexes and other checks stay.
--   * Like before, the check is added without reading the records again
--     (not valid): a longer list never makes a stored value wrong, and every
--     new write is checked.
--   * The table is locked before the choices are read, so two people adding a
--     choice at the same moment both end up in the list.
--   * When the list is already right (a user is renamed or deactivated: their
--     choice stays, archived) the table is not locked at all.
-- Removing a choice, changing a property and creating one still go through
-- meta._apply_property_rules. Checked by db/tests/099_option_values_lock.sql.
-- pcrm:online

create or replace function meta._apply_option_values(p_property_id text) returns void
language plpgsql as $$
declare
  v_prop meta.pc_0002;
  v_tbl regclass;
  v_name text := 'pcc_' || p_property_id || '_values';
  v_now text;
  v_values text[];
begin
  select * into v_prop from meta.pc_0002 where pc_0002_id = p_property_id;
  v_tbl := format('crm.%I', v_prop.object_type_id)::regclass;
  select pg_get_constraintdef(oid) into v_now from pg_constraint where conrelid = v_tbl and conname = v_name;
  -- no rules yet: build them all
  if v_now is null then
    perform meta._apply_property_rules(p_property_id, false);
    return;
  end if;
  select coalesce(array_agg(api_value order by api_value), '{}') into v_values from meta.pc_0003 where property_id = p_property_id;
  if regexp_replace(v_now, ' NOT VALID$', '') = format('CHECK ((%I <@ %L::text[]))', v_prop.api_name, v_values) then
    return;
  end if;
  -- from here on nobody else changes this table; read again what they saved
  execute format('lock table %s in access exclusive mode', v_tbl);
  select coalesce(array_agg(api_value order by api_value), '{}') into v_values from meta.pc_0003 where property_id = p_property_id;
  execute format('alter table %s drop constraint if exists %I, add constraint %I check (%I <@ %L::text[]) not valid',
    v_tbl, v_name, v_name, v_prop.api_name, v_values);
end $$;
alter function meta._apply_option_values(text) owner to pc_migrator;
revoke all on function meta._apply_option_values(text) from public;

-- the functions that only ever add choices
do $do$
declare
  v record;
  v_def text;
  v_new text;
begin
  for v in
    select * from (values
      ('meta.add_option(text,text,text,text,integer,text)', 'meta._apply_property_rules(v_prop.pc_0002_id, false)', 'meta._apply_option_values(v_prop.pc_0002_id)'),
      ('meta.link_option_list(text,text,text)', 'meta._apply_property_rules(v_prop.pc_0002_id, false)', 'meta._apply_option_values(v_prop.pc_0002_id)'),
      ('meta.link_option_list(text,text,text)', 'meta._apply_property_rules(v_member, false)', 'meta._apply_option_values(v_member)'),
      ('meta.tg_shared_options()', 'meta._apply_property_rules(v_member.property_id, false)', 'meta._apply_option_values(v_member.property_id)'),
      ('meta._sync_user_options_for_property(text)', 'meta._apply_property_rules(p_property_id, false)', 'meta._apply_option_values(p_property_id)')
    ) x (fn, old, new)
  loop
    v_def := pg_get_functiondef(v.fn::regprocedure);
    v_new := replace(v_def, v.old, v.new);
    if v_new = v_def then raise exception '% patch did not apply', v.fn; end if;
    execute v_new;
  end loop;
end $do$;
