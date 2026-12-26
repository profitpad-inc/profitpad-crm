\set ON_ERROR_STOP on
begin;
-- taking the last active Super Admin out of the team that makes them one (migration 0238)
do $$
declare
  v_role text;
  v_a text;
  v_b text;
  v_off text;
  v_team text;
  v_plain text;
begin
  delete from auth.role_assignments a using auth.roles r where r.id = a.role_id and r.is_admin;
  select id::text into v_role from auth.roles where is_admin limit 1;
  insert into crm.pc_0000 (name) values ('Team Admin A') returning pc_0000_id into v_a;
  insert into crm.pc_0000 (name) values ('Team Admin B') returning pc_0000_id into v_b;
  insert into crm.pc_0000 (name, status) values ('Deactivated member', '{deactivated}') returning pc_0000_id into v_off;
  insert into crm.pc_0006 (name) values ('Admin team') returning pc_0006_id into v_team;
  insert into crm.pc_0006 (name) values ('Plain team') returning pc_0006_id into v_plain;
  insert into auth.role_assignments (role_id, team_id) values (v_role::bigint, v_team);
  perform meta.associate('users', v_a, 'teams', v_team);
  perform meta.associate('teams', v_team, 'users', v_b);
  perform meta.associate('users', v_off, 'teams', v_team);
  perform meta.associate('users', v_a, 'teams', v_plain);

  -- one of two may go; the last may not, from either side
  if meta.dissociate('users', v_a, 'teams', v_team) <> 1 then raise exception 'failed: one of two team admins can be removed'; end if;
  begin
    perform meta.dissociate('teams', v_team, 'users', v_b);
    raise exception 'the last admin was taken out of the team';
  exception when check_violation then
    if sqlerrm not like '%last active user with an admin role%' then raise; end if;
  end;
  begin
    perform meta.dissociate('users', v_b, 'teams', v_team);
    raise exception 'the last admin was taken out of the team';
  exception when check_violation then
    if sqlerrm not like '%last active user with an admin role%' then raise; end if;
  end;
  -- places that do not make an active admin are not held back
  if meta.dissociate('users', v_a, 'teams', v_plain) <> 1 then raise exception 'failed: an ordinary team place can be removed'; end if;
  if meta.dissociate('users', v_off, 'teams', v_team) <> 1 then raise exception 'failed: a deactivated member can be removed'; end if;
  -- with another admin, the last team member can go
  insert into auth.role_assignments (role_id, user_id) values (v_role::bigint, v_a);
  if meta.dissociate('users', v_b, 'teams', v_team) <> 1 then raise exception 'failed: the team can empty when someone else is an admin'; end if;
  raise notice 'ok 078 the last admin stays in the team that makes them one';
end $$;
rollback;
