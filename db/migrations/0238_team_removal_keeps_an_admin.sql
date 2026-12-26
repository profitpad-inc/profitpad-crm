-- A role can come from a team, so taking someone out of a team can take away
-- the last active Super Admin, just as deactivating them would (migration 0011)
-- or removing the role itself (keepingAnAdmin in api/src/routes/admin.ts).
-- All three take the same lock before counting, so two changes at the same time
-- cannot each count on the admin the other one removes.
create function auth.tg_team_membership_keep_an_admin() returns trigger
  language plpgsql security definer
  set search_path to pg_catalog, pg_temp
as $$
declare
  v_user text := case when old.from_object_type = 'pc_0000' then old.from_id else old.to_id end;
  v_team text := case when old.from_object_type = 'pc_0006' then old.from_id else old.to_id end;
begin
  -- only a place that made an active user an admin can have been the last one
  if exists (
    select 1 from auth.role_assignments a join auth.roles r on r.id = a.role_id
    where a.team_id = v_team and r.is_admin
  ) and exists (
    select 1 from crm.pc_0000 u
    where u.pc_0000_id = v_user and u.record_status = 'active' and not coalesce(u.status, '{}') @> '{deactivated}'
  ) then
    perform pg_advisory_xact_lock(hashtext('pcrm.keep_an_admin'));
    if not meta.has_active_admin() then
      raise exception 'cannot remove the last active user with an admin role from the team that gives it; give someone else an admin role first'
        using errcode = 'check_violation';
    end if;
  end if;
  return null;
end $$;

revoke all on function auth.tg_team_membership_keep_an_admin() from public;

create trigger team_membership_keep_an_admin after delete on crm.pc_0005
  for each row when (
    (old.from_object_type = 'pc_0000' and old.to_object_type = 'pc_0006') or
    (old.from_object_type = 'pc_0006' and old.to_object_type = 'pc_0000')
  ) execute function auth.tg_team_membership_keep_an_admin();

-- As before, plus the lock.
create or replace function meta.tg_users_keep_an_admin() returns trigger
  language plpgsql security definer
  set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
begin
  if old.record_status = 'active' and not coalesce(old.status, '{}') @> '{deactivated}'
     and (tg_op = 'DELETE' or new.record_status <> 'active' or coalesce(new.status, '{}') @> '{deactivated}')
     and meta._user_has_admin_role(old.pc_0000_id) then
    perform pg_advisory_xact_lock(hashtext('pcrm.keep_an_admin'));
    if not meta.has_active_admin() then
      raise exception 'cannot deactivate, archive, merge or delete the last active user with an admin role; give someone else an admin role first'
        using errcode = 'check_violation';
    end if;
  end if;
  return null;
end $$;
