-- Login email protection (0227), exercised with the API's database role.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';
do $t$
declare
  v_role bigint := (select id from auth.roles where name = 'Super Admin');
  v_direct text;
  v_inherited text;
  v_regular text;
  v_team text;
  v_target text;
  v_before jsonb;
  v_next jsonb := '[{"value":"updated@example.test"}]';
begin
  insert into crm.pc_0000 (name, email) values ('Direct Admin', '[{"value":"direct@example.test"}]') returning pc_0000_id into v_direct;
  insert into crm.pc_0000 (name, email) values ('Team Admin', '[{"value":"inherited@example.test"}]') returning pc_0000_id into v_inherited;
  insert into crm.pc_0000 (name, email) values ('Regular User', '[{"value":"regular@example.test"}]') returning pc_0000_id into v_regular;
  insert into crm.pc_0006 (name) values ('Admin Team') returning pc_0006_id into v_team;
  insert into auth.role_assignments (role_id, user_id) values (v_role, v_direct);
  insert into auth.role_assignments (role_id, team_id) values (v_role, v_team);
  perform meta.associate('users', v_inherited, 'teams', v_team);

  set local role pc_api;
  -- Like a record editor, this transaction has no Super Admin authority.
  set local crm.super_admin = '';
  foreach v_target in array array[v_direct, v_inherited] loop
    select email into v_before from crm.pc_0000 where pc_0000_id = v_target;
    begin
      update crm.pc_0000 set email = v_before || v_next where pc_0000_id = v_target;
      raise exception 'a Super Admin email change was allowed';
    exception when insufficient_privilege then
      if sqlerrm not like 'Only Super Admins can change%' then raise; end if;
    end;
    update crm.pc_0000 set first_name = 'Updated', email = v_before where pc_0000_id = v_target;
    if not exists (select 1 from crm.pc_0000 where pc_0000_id = v_target and email = v_before and first_name = 'Updated') then
      raise exception 'an ordinary profile edit did not save';
    end if;
  end loop;

  begin
    perform meta.merge_records('pc_0000', v_direct, v_regular);
    raise exception 'a merge changed a Super Admin email';
  exception when insufficient_privilege then
    if sqlerrm not like 'Only Super Admins can change%' then raise; end if;
  end;

  update crm.pc_0000 set email = v_next where pc_0000_id = v_regular;
  if not exists (select 1 from crm.pc_0000 where pc_0000_id = v_regular and email = v_next and record_status = 'active') then
    raise exception 'an ordinary user email edit did not save';
  end if;

  set local crm.super_admin = 'on';
  update crm.pc_0000 set email = '[{"value":"approved@example.test"}]' where pc_0000_id = v_direct;
  if (select email from crm.pc_0000 where pc_0000_id = v_direct) is distinct from '[{"value":"approved@example.test"}]'::jsonb then
    raise exception 'an authorized Super Admin email edit did not save';
  end if;
  reset role;
  raise notice 'ok: Super Admin email protection';
end $t$;
rollback;
