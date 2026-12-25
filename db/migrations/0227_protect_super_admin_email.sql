-- First-time SSO matches any address in the user's email list. Protect the
-- column here as record merges can write it without going through updateRecord.
create function meta.tg_users_protect_super_admin_email() returns trigger
language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp' as $$
begin
  if current_setting('crm.super_admin', true) is distinct from 'on' and exists (
    select 1 from auth.role_assignments a join auth.roles r on r.id = a.role_id
    where r.is_admin and (a.user_id = old.pc_0000_id or a.team_id in (
      select other_record_id from crm.associations_both
      where object_type_id = 'pc_0000' and record_id = old.pc_0000_id and other_object_type_id = 'pc_0006'
    ))
  ) then
    perform meta._fail('Only Super Admins can change a Super Admin''s email addresses.', '42501');
  end if;
  return new;
end $$;

revoke all on function meta.tg_users_protect_super_admin_email() from public;

create trigger protect_super_admin_email before update on crm.pc_0000
for each row when (old.email is distinct from new.email)
execute function meta.tg_users_protect_super_admin_email();
