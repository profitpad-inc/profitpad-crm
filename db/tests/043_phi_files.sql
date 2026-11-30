-- PHI files (0176): the flag is a read-only Yes/No dropdown on files, roles
-- take "Open PHI files" only when regular and "Open any PHI file" only when
-- Super Admin, and custom view queries never see PHI files, even with access
-- to every file. The property option phi (0177) takes true or false on any
-- type. Rolled back.
\set ON_ERROR_STOP 1
begin;

do $t$
declare
  v_role bigint;
  v_admin bigint;
  v_failed boolean;
  v_plain text;
  v_phi text;
  v_n integer;
begin
  perform set_config('crm.actor', 'test', true);
  if not exists (select 1 from meta.pc_0002 where object_type_id = 'pc_0050' and api_name = 'contains_phi' and read_only) then
    raise exception 'files.contains_phi should exist and be read-only';
  end if;

  insert into auth.roles (name, is_admin) values ('PHI regular', false) returning id into v_role;
  insert into auth.roles (name, is_admin) values ('PHI admin', true) returning id into v_admin;
  update auth.roles set phi_files = 'contacts' where id = v_role;
  update auth.roles set phi_files = 'any' where id = v_admin;
  v_failed := false;
  begin
    update auth.roles set phi_files = 'any' where id = v_role;
  exception when check_violation then v_failed := true;
  end;
  if not v_failed then raise exception 'a regular role was given "any PHI file"'; end if;
  v_failed := false;
  begin
    update auth.roles set phi_files = 'contacts' where id = v_admin;
  exception when check_violation then v_failed := true;
  end;
  if not v_failed then raise exception 'a Super Admin role was given "contacts"'; end if;

  insert into crm.pc_0050 (name, contains_phi) values ('plain.pdf', '{false}') returning pc_0050_id into v_plain;
  insert into crm.pc_0050 (name, contains_phi) values ('scan.pdf', '{true}') returning pc_0050_id into v_phi;

  set local role pc_view_reader;
  perform set_config('pcrm.access', 'all', true);
  select count(*) into v_n from view_data.files where pc_0050_id in (v_plain, v_phi);
  reset role;
  if v_n <> 1 then raise exception 'custom views should see only the file without PHI, saw %', v_n; end if;
  -- the phi option (0177): any type, true or false only
  perform meta.create_property('contacts', 'test_dob', 'Test DOB', 'date', p_options => '{"phi": true}');
  if (select options->>'phi' from meta.pc_0002 where object_type_id = 'pc_0010' and api_name = 'test_dob') <> 'true' then raise exception 'phi option not kept'; end if;
  v_failed := false;
  begin
    perform meta.create_property('contacts', 'test_bad_phi', 'Test bad PHI', 'text', p_options => '{"phi": "yes"}');
  exception when others then v_failed := true;
  end;
  if not v_failed then raise exception 'phi "yes" accepted'; end if;
  raise notice 'ok PHI files: flag, role options, hidden from views, phi property option';
end $t$;

rollback;
