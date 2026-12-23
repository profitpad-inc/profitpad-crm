-- Read emails (0208): one row per user and email, gone with the user, and the
-- one row that says since when. Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';

do $t$
declare
  v_user text;
  v_email text;
  v_ok boolean;
begin
  if (select count(*) from auth.email_reads_start where since <= now()) <> 1 then raise exception 'the start row is missing'; end if;
  insert into crm.pc_0000 (name, email) values ('Reader', '[{"value": "reader@example.test"}]') returning pc_0000_id into v_user;
  insert into crm.pc_0031 (subject) values ('Hello') returning pc_0031_id into v_email;
  insert into auth.email_reads (user_id, email_id) values (v_user, v_email);
  insert into auth.email_reads (user_id, email_id) values (v_user, v_email) on conflict do nothing;
  if (select count(*) from auth.email_reads where user_id = v_user) <> 1 then raise exception 'an email was read twice'; end if;
  v_ok := false;
  begin
    insert into auth.email_reads (user_id, email_id) values (v_user, 'nope');
  exception when check_violation then v_ok := true;
  end;
  if not v_ok then raise exception 'a bad email id was accepted'; end if;
  if not has_table_privilege('pc_api', 'auth.email_reads', 'insert') or not has_table_privilege('pc_api', 'auth.email_reads_start', 'select') then
    raise exception 'the API cannot use the read emails';
  end if;
end $t$;

rollback;
\echo read emails tests passed
