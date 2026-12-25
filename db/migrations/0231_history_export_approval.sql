-- The history export goes only to the bucket and key a Super Admin approved.
-- A connection's name can be reused and people with the Integrations
-- permission can change it, so what is approved is one revision of it, which
-- changes with the target or the key.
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

-- Exports that are on now go on as they are.
update auth.automation_settings s set export_destination_revision = c.destination_revision
from auth.automation_connections c
where s.export_enabled and c.name = s.export_connection and c.type = 's3';
