-- Migration 0243: a role's create and edit on an object are always the same.
-- Rolled back.
\set ON_ERROR_STOP 1
begin;

do $t$
declare
  v_role bigint;
begin
  if exists (select 1 from auth.role_object_permissions where can_create <> can_edit) then
    raise exception 'a role still has only one of create and edit';
  end if;
  insert into auth.roles (name, created_by) values ('Create and edit test', 'test') returning id into v_role;
  begin
    insert into auth.role_object_permissions (role_id, object_type_id, can_read, can_create, can_edit) values (v_role, 'pc_0010', true, true, false);
    raise exception 'create without edit was accepted';
  exception when check_violation then null;
  end;
  begin
    insert into auth.role_object_permissions (role_id, object_type_id, can_read, can_create, can_edit) values (v_role, 'pc_0010', true, false, true);
    raise exception 'edit without create was accepted';
  exception when check_violation then null;
  end;
  insert into auth.role_object_permissions (role_id, object_type_id, can_read, can_create, can_edit) values (v_role, 'pc_0010', true, true, true);
  raise notice 'ok 084 create and edit together';
end $t$;

rollback;
