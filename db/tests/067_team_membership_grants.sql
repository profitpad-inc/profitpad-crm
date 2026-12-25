\set ON_ERROR_STOP on
begin;

insert into crm.pc_0000 (name) values ('Membership source') returning pc_0000_id as source \gset
insert into crm.pc_0000 (name) values ('Membership recipient') returning pc_0000_id as recipient \gset
insert into crm.pc_0000 (name) values ('Separate administrator') returning pc_0000_id as administrator \gset
insert into auth.role_assignments (role_id, user_id)
  select id, :'administrator' from auth.roles where is_admin limit 1;
insert into crm.pc_0006 (name) values ('Privileged membership team') returning pc_0006_id as privileged \gset
insert into crm.pc_0006 (name) values ('Ordinary membership team') returning pc_0006_id as ordinary \gset
insert into auth.role_assignments (role_id, team_id)
  select id, :'privileged' from auth.roles where is_admin limit 1;
select meta.associate('users', :'source', 'teams', :'privileged');
select meta.associate('teams', :'ordinary', 'users', :'recipient');

select set_config('test.source', :'source', true), set_config('test.recipient', :'recipient', true),
       set_config('test.privileged', :'privileged', true), set_config('test.ordinary', :'ordinary', true);

set local role pc_api;
do $$
declare
  v_source text := current_setting('test.source');
  v_recipient text := current_setting('test.recipient');
  v_privileged text := current_setting('test.privileged');
  v_ordinary text := current_setting('test.ordinary');
begin
  begin
    perform meta.associate('users', v_source, 'teams', v_ordinary);
    raise exception 'membership without access-management permission was accepted';
  exception when insufficient_privilege then null;
  end;

  perform set_config('crm.team_membership_grant', 'reauth', true);
  begin
    perform meta.associate('teams', v_ordinary, 'users', v_source);
    raise exception 'membership with a stale sign-in was accepted';
  exception when sqlstate 'PRA01' then null;
  end;

  perform set_config('crm.team_membership_grant', 'on', true);
  perform meta.associate('teams', v_ordinary, 'users', v_source);
  begin
    perform meta.associate('teams', v_privileged, 'users', v_recipient);
    raise exception 'privileged membership without Super Admin authority was accepted';
  exception when insufficient_privilege then null;
  end;
  begin
    perform meta.merge_records('users', v_recipient, v_source);
    raise exception 'user merge with a denied membership transfer was accepted';
  exception when insufficient_privilege then null;
  end;
  begin
    perform meta.merge_records('teams', v_privileged, v_ordinary);
    raise exception 'team merge with a denied membership transfer was accepted';
  exception when insufficient_privilege then null;
  end;
  if not exists (
    select 1 from crm.associations_both where object_type_id = 'pc_0000'
      and record_id = v_source and other_object_type_id = 'pc_0006' and other_record_id = v_privileged
  ) then
    raise exception 'rejected merge removed the original membership';
  end if;
  if exists (
    select 1 from crm.associations_both where object_type_id = 'pc_0000'
      and record_id = v_recipient and other_object_type_id = 'pc_0006' and other_record_id = v_privileged
  ) then
    raise exception 'a denied write persisted a privileged membership';
  end if;

  perform set_config('crm.super_admin', 'on', true);
  perform meta.associate('users', v_recipient, 'teams', v_privileged);
  if not exists (
    select 1 from crm.associations_both where object_type_id = 'pc_0000'
      and record_id = v_recipient and other_object_type_id = 'pc_0006' and other_record_id = v_privileged
  ) then
    raise exception 'authorized privileged membership was not written';
  end if;
end $$;
rollback;
\echo team membership grant tests passed
