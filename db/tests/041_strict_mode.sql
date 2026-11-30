-- Strict mode (0172), the record access log (0173) and emergency sign-in
-- links (0174): the API role can add and read access log rows but never change
-- or delete them, the purge keeps at least a year, deleting a record keeps its
-- edit history only in Strict mode, and the settings tables take only sane
-- values. Rolled back.
\set ON_ERROR_STOP 1
begin;

do $t$
declare
  v_ct text;
  v_failed boolean;
  v_n integer;
begin
  perform set_config('crm.actor', 'test', true);

  -- one settings row, defaults as the API expects
  if (select count(*) from auth.security_settings) <> 1 then raise exception 'security_settings should have one row'; end if;
  if (select strict_mode or not mcp_enabled or not campaign_tracking or idle_minutes is not null or access_log_days <> 2190 from auth.security_settings) then
    raise exception 'security_settings defaults';
  end if;
  v_failed := false;
  begin
    update auth.security_settings set idle_minutes = 2;
  exception when check_violation then v_failed := true;
  end;
  if not v_failed then raise exception 'idle_minutes below 5 accepted'; end if;
  -- how often people sign in (0178): idle up to 30 days, sign in again within 1 hour to 30 days
  update auth.security_settings set idle_minutes = 43200, max_session_hours = 720;
  update auth.security_settings set idle_minutes = null, max_session_hours = null;
  v_failed := false;
  begin
    update auth.security_settings set max_session_hours = 721;
  exception when check_violation then v_failed := true;
  end;
  if not v_failed then raise exception 'max_session_hours over 30 days accepted'; end if;
  v_failed := false;
  begin
    update auth.security_settings set access_log_days = 30;
  exception when check_violation then v_failed := true;
  end;
  if not v_failed then raise exception 'access log kept less than a year accepted'; end if;

  -- agreements only for known services, domains only lowercase host names
  v_failed := false;
  begin
    insert into auth.vendor_agreements (vendor, confirmed_by) values ('acme', 'test');
  exception when check_violation then v_failed := true;
  end;
  if not v_failed then raise exception 'unknown vendor accepted'; end if;
  insert into auth.outbound_domains (domain, added_by) values ('hooks.example.com', 'test');
  v_failed := false;
  begin
    insert into auth.outbound_domains (domain, added_by) values ('https://Evil.example', 'test');
  exception when check_violation then v_failed := true;
  end;
  if not v_failed then raise exception 'a URL accepted as a domain'; end if;

  -- delete outside Strict mode: the history goes, as before
  insert into crm.pc_0010 (first_name) values ('Hist') returning pc_0010_id into v_ct;
  update crm.pc_0010 set first_name = 'Hist2' where pc_0010_id = v_ct;
  perform meta.delete_record('contacts', v_ct);
  select count(*) into v_n from meta.record_history where object_type_id = 'pc_0010' and record_id = v_ct;
  if v_n <> 1 then raise exception 'without Strict mode a deleted record keeps only its delete entry, found %', v_n; end if;

  -- delete in Strict mode: the history stays
  update auth.security_settings set strict_mode = true;
  insert into crm.pc_0010 (first_name) values ('Kept') returning pc_0010_id into v_ct;
  update crm.pc_0010 set first_name = 'Kept2' where pc_0010_id = v_ct;
  perform meta.delete_record('contacts', v_ct);
  if not exists (select 1 from meta.record_history where object_type_id = 'pc_0010' and record_id = v_ct and property = 'first_name') then
    raise exception 'Strict mode should keep the edit history of a deleted record';
  end if;
  if (select first_name from crm.pc_0010 where pc_0010_id = v_ct) is not null then raise exception 'values still cleared on delete'; end if;
  update auth.security_settings set strict_mode = false;

  -- old access log rows are purged, recent ones stay
  insert into auth.record_access_log (occurred_at, hour, actor, channel, object_type_id, record_id)
  values (now() - interval '7 years', date_trunc('hour', now() - interval '7 years'), 'user:0000000001', 'crm_ui', 'pc_0010', v_ct),
         (now() - interval '200 days', date_trunc('hour', now() - interval '200 days'), 'user:0000000001', 'crm_ui', 'pc_0010', v_ct);
  update auth.security_settings set access_log_days = 365;
  if meta.purge_record_access_log() <> 1 then raise exception 'purge should remove only the 7-year-old row'; end if;
  update auth.security_settings set access_log_days = 2190;
  raise notice 'ok strict mode settings, history on delete, purge';
end $t$;

-- the API role: adds and reads access log rows, never changes or deletes them
set local role pc_api;
do $t$
declare
  v_failed boolean;
begin
  insert into auth.record_access_log (hour, actor, channel, object_type_id, record_id)
  values (date_trunc('hour', now()), 'user:0000000002', 'api', 'pc_0010', '0000000abc');
  insert into auth.record_access_log (hour, actor, channel, object_type_id, record_id)
  values (date_trunc('hour', now()), 'user:0000000002', 'api', 'pc_0010', '0000000abc')
  on conflict (object_type_id, record_id, actor, hour) do nothing;
  if (select count(*) from auth.record_access_log where actor = 'user:0000000002') <> 1 then raise exception 'one row per person, record and hour'; end if;
  v_failed := false;
  begin
    update auth.record_access_log set actor = 'someone else';
  exception when insufficient_privilege then v_failed := true;
  end;
  if not v_failed then raise exception 'pc_api could change the access log'; end if;
  v_failed := false;
  begin
    delete from auth.record_access_log;
  exception when insufficient_privilege then v_failed := true;
  end;
  if not v_failed then raise exception 'pc_api could delete from the access log'; end if;
  -- emergency links: made and used by the API, never deleted
  insert into auth.break_glass_links (user_id, token_hash, reason, issued_by, expires_at)
  values ('0000000003', '\x01'::bytea, 'test outage', 'test', now() + interval '15 minutes');
  v_failed := false;
  begin
    delete from auth.break_glass_links;
  exception when insufficient_privilege then v_failed := true;
  end;
  if not v_failed then raise exception 'pc_api could delete emergency links'; end if;
  raise notice 'ok access log and emergency links are append-only for the API';
end $t$;
reset role;

rollback;
