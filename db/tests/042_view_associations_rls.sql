-- view_data.associations (0175): a custom view sees an association only when
-- its viewer may read the records on both ends. Rolled back.
\set ON_ERROR_STOP 1
begin;

do $t$
declare
  v_u1 text;
  v_u2 text;
  v_mine text;
  v_theirs text;
  v_co text;
  v_n integer;
begin
  perform set_config('crm.actor', 'test', true);
  insert into crm.pc_0000 (name) values ('Assoc One') returning pc_0000_id into v_u1;
  insert into crm.pc_0000 (name) values ('Assoc Two') returning pc_0000_id into v_u2;
  insert into crm.pc_0010 (name, owner) values ('Assoc mine', array[v_u1]) returning pc_0010_id into v_mine;
  insert into crm.pc_0010 (name, owner) values ('Assoc theirs', array[v_u2]) returning pc_0010_id into v_theirs;
  insert into crm.pc_0011 (name, owner) values ('Assoc Co', array[v_u1]) returning pc_0011_id into v_co;
  perform meta.associate('contacts', v_mine, 'companies', v_co);
  perform meta.associate('contacts', v_theirs, 'companies', v_co);

  -- restricted to own records: only the company's association with their own contact
  set local role pc_view_reader;
  perform set_config('pcrm.access', 'restricted', true), set_config('pcrm.owner_ids', format('{%s}', v_u1), true),
          set_config('pcrm.rule_ids', '{}', true), set_config('pcrm.all_objects', '', true);
  select count(*) into v_n from view_data.associations where object_type_id = 'pc_0011' and record_id = v_co;
  reset role;
  if v_n <> 1 then raise exception 'restricted viewer should see 1 association of the company, saw %', v_n; end if;

  -- reading every contact: both
  set local role pc_view_reader;
  perform set_config('pcrm.all_objects', '{pc_0010}', true);
  select count(*) into v_n from view_data.associations where object_type_id = 'pc_0011' and record_id = v_co;
  reset role;
  if v_n <> 2 then raise exception 'viewer reading every contact should see 2, saw %', v_n; end if;

  -- no access settings: nothing
  set local role pc_view_reader;
  perform set_config('pcrm.access', '', true);
  select count(*) into v_n from view_data.associations where object_type_id = 'pc_0011' and record_id = v_co;
  reset role;
  if v_n <> 0 then raise exception 'viewer without access settings should see none, saw %', v_n; end if;

  -- other roles (the API, reporting) see them all, as before
  select count(*) into v_n from view_data.associations where object_type_id = 'pc_0011' and record_id = v_co;
  if v_n <> 2 then raise exception 'owner role should see 2, saw %', v_n; end if;
  raise notice 'ok view associations follow row-level security';
end $t$;

rollback;
