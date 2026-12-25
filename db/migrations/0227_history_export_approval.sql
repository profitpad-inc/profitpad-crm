-- A name can be reused. Approval identifies one version of the S3 target,
-- including its credentials, and starts unset for every existing export.
alter table auth.automation_connections add column destination_revision uuid not null default gen_random_uuid();
alter table auth.automation_settings add column export_destination_revision uuid;

create function auth.bump_export_destination_revision() returns trigger
language plpgsql as $$
begin
  if row(old.name, old.type, old.settings, old.allowed_hosts, old.secret)
      is distinct from row(new.name, new.type, new.settings, new.allowed_hosts, new.secret) then
    new.destination_revision := gen_random_uuid();
  end if;
  return new;
end;
$$;

create trigger bump_export_destination_revision
before update of name, type, settings, allowed_hosts, secret on auth.automation_connections
for each row execute function auth.bump_export_destination_revision();
