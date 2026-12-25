-- Approval cannot follow edits, key rotation, or reuse of a connection name.
\set ON_ERROR_STOP 1
begin;
set local role pc_api;
do $test$
declare
  approved uuid;
  revised uuid;
begin
  insert into auth.automation_connections (name, type, settings, secret)
    values ('test-export', 's3', '{"bucket":"archive"}', decode('01', 'hex'))
    returning destination_revision into approved;

  update auth.automation_settings set export_enabled = true, export_connection = 'test-export';
  if (select export_destination_revision from auth.automation_settings) is not null then
    raise exception 'export was approved without an explicit revision';
  end if;
  update auth.automation_settings set export_destination_revision = approved;

  update auth.automation_connections set description = 'Archive', last_used_at = now()
    where name = 'test-export' returning destination_revision into revised;
  if revised is distinct from approved then raise exception 'metadata invalidated export approval'; end if;

  update auth.automation_connections set settings = '{"bucket":"revised-archive"}'
    where name = 'test-export' returning destination_revision into revised;
  if revised = approved then raise exception 'bucket change kept its approval'; end if;
  approved := revised;

  update auth.automation_connections set secret = decode('02', 'hex')
    where name = 'test-export' returning destination_revision into revised;
  if revised = approved then raise exception 'key rotation kept its approval'; end if;
  approved := revised;

  delete from auth.automation_connections where name = 'test-export';
  insert into auth.automation_connections (name, type) values ('test-export', 's3')
    returning destination_revision into revised;
  if revised = approved or revised = (select export_destination_revision from auth.automation_settings) then
    raise exception 'replacement inherited export approval';
  end if;
end $test$;
reset role;
rollback;
