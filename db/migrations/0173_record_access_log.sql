-- Who looked at which record (api/src/access-log.ts), and edit history that
-- survives a delete. Both are for Strict mode (migration 0172): the API logs
-- reads only while it is on.
--
-- auth.record_access_log: one row per person (or key or app), record and
-- hour, from the record page, GET /v1/objects/<object>/<id>, and the MCP
-- get_record and show_record tools. The API role can add and read rows but
-- not change or delete them; only meta.purge_record_access_log removes rows,
-- and only those older than the retention kept in auth.security_settings.

alter table auth.security_settings
  add column access_log_days integer not null default 2190 check (access_log_days between 365 and 3650);

create table auth.record_access_log (
  id bigserial primary key,
  occurred_at timestamptz not null default now(),
  -- the hour the row stands for (later reads in the same hour add nothing)
  hour timestamptz not null,
  actor text not null check (char_length(actor) <= 100),
  user_id text check (user_id ~ '^[0-9a-f]{10}$'),
  -- the Super Admin behind a "Sign in as" session
  signed_in_as_by text check (signed_in_as_by ~ '^[0-9a-f]{10}$'),
  channel text not null check (channel in ('crm_ui', 'api', 'mcp')),
  object_type_id text not null check (object_type_id ~ '^pc_[0-9]{4}$'),
  record_id text not null check (record_id ~ '^[0-9a-f]{10}$'),
  ip text check (char_length(ip) <= 64),
  unique (object_type_id, record_id, actor, hour)
);
create index record_access_log_actor on auth.record_access_log (actor, occurred_at desc);
create index record_access_log_time on auth.record_access_log (occurred_at);
grant select, insert on auth.record_access_log to pc_api;
grant usage on sequence auth.record_access_log_id_seq to pc_api;

-- Removes rows past the retention (at least a year). Returns how many.
create function meta.purge_record_access_log() returns bigint
  language plpgsql security definer
  set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_days integer := coalesce((select access_log_days from auth.security_settings where id), 2190);
  v_count bigint;
begin
  delete from auth.record_access_log where occurred_at < now() - make_interval(days => greatest(v_days, 365));
  get diagnostics v_count = row_count;
  return v_count;
end $$;
revoke all on function meta.purge_record_access_log() from public;
grant execute on function meta.purge_record_access_log() to pc_api;

-- Deleting a record clears its values and associations as before. In Strict
-- mode its edit history stays (the audit trail of who changed what); outside
-- it, the history goes too, as before, so a deleted contact leaves nothing.
create or replace function meta.delete_record(p_object text, p_id text) returns void
  language plpgsql security definer
  set search_path to 'pg_catalog', 'public', 'pg_temp'
as $_$
declare
  v_obj meta.pc_0001 := meta._resolve_record_object(p_object);
  v_code text := v_obj.object_type_id;
  v_idcol text := v_obj.object_type_id || '_id';
  v_status text;
  v_sets text;
  v_line text;
  v_prev_parent text := current_setting('crm.deleting_parent', true);
  v_keep_history boolean := coalesce((select strict_mode from auth.security_settings where id), false);
begin
  execute format('select record_status from crm.%I where %I = $1 for update', v_code, v_idcol) into v_status using p_id;
  if v_status is null or v_status = 'deleted' then
    perform meta._fail(format('record %s does not exist', p_id), 'P0002');
  end if;
  if meta.is_line_parent(v_code) then
    perform set_config('crm.deleting_parent', v_code || ':' || p_id, true);
    for v_line in
      select l.pc_0020_id from crm.associations_both a join crm.pc_0020 l on l.pc_0020_id = a.other_record_id
      where a.object_type_id = v_code and a.record_id = p_id and a.other_object_type_id = 'pc_0020'
        and l.record_status in ('active', 'archived')
    loop
      perform meta.delete_record('pc_0020', v_line);
    end loop;
    perform set_config('crm.deleting_parent', coalesce(v_prev_parent, ''), true);
  end if;
  perform set_config('crm.skip_history', 'on', true);
  select string_agg(format('%I = null', api_name), ', ') into v_sets
  from meta.pc_0002 where object_type_id = v_code and not is_base;
  execute format('update crm.%I set name = null, record_status = ''deleted''%s where %I = $1', v_code, coalesce(', ' || v_sets, ''), v_idcol)
    using p_id;
  delete from crm.pc_0005 where (from_object_type = v_code and from_id = p_id) or (to_object_type = v_code and to_id = p_id);
  if not v_keep_history then
    delete from meta.record_history where object_type_id = v_code and record_id = p_id;
  end if;
  delete from meta.calc_queue where object_type_id = v_code and record_id = p_id;
  perform set_config('crm.skip_history', '', true);
  insert into meta.record_history (object_type_id, record_id, property, old_value, new_value, changed_by, source)
  values (v_code, p_id, 'record_status', null, '"deleted"'::jsonb, meta.actor(), meta.source());
end $_$;
