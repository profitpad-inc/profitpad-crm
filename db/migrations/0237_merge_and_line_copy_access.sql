-- Two functions that run with the owner's rights and so passed what the caller
-- may do.

-- As in 0227, except that a completed signing request, or a signer who signed,
-- is merged away only by a Super Admin, like archiving one (0192).
CREATE OR REPLACE FUNCTION meta.merge_records(p_object text, p_winner text, p_loser text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
declare
  v_obj meta.pc_0001 := meta._resolve_record_object(p_object);
  v_code text := v_obj.object_type_id;
  v_idcol text := v_obj.object_type_id || '_id';
  v_winner_status text;
  v_loser_status text;
  v_sets text;
  v_name_calc boolean;
  v_assoc record;
  v_signing text;
  v_prev_source text := current_setting('crm.source', true);
begin
  if p_winner = p_loser then
    perform meta._fail('cannot merge a record into itself');
  end if;
  execute format('select record_status from crm.%I where %I = $1 for update', v_code, v_idcol) into v_winner_status using p_winner;
  execute format('select record_status from crm.%I where %I = $1 for update', v_code, v_idcol) into v_loser_status using p_loser;
  if v_winner_status is distinct from 'active' then
    perform meta._fail(format('winner %s must be an active record', p_winner), 'P0002');
  end if;
  if v_loser_status is null or v_loser_status not in ('active', 'archived') then
    perform meta._fail(format('loser %s must be an active or archived record', p_loser), 'P0002');
  end if;
  -- a completed request, or a signer who signed, is withdrawn only the way it
  -- can be archived: by a Super Admin
  if v_code in ('pc_0067', 'pc_0068') and current_setting('crm.super_admin', true) is distinct from 'on' then
    execute format('select status[1] from crm.%I where %I = $1', v_code, v_idcol) into v_signing using p_loser;
    if v_signing in ('completed', 'signed') then
      perform meta._fail(format('%s %s is %s: only a Super Admin can merge it into another',
        case when v_code = 'pc_0067' then 'signing request' else 'signer' end, p_loser, v_signing), '42501');
    end if;
  end if;
  perform set_config('crm.source', 'merge', true);

  execute format('update crm.%I set record_status = ''merged'', merged_into_id = $1 where %I = $2', v_code, v_idcol) using p_winner, p_loser;
  execute format('update crm.%I set merged_into_id = $1 where merged_into_id = $2', v_code) using p_winner, p_loser;

  select string_agg(case when type in ('email', 'phone') then format('%1$I = meta.merge_multi(w.%1$I, l.%1$I)', api_name)
    else format('%1$I = coalesce(w.%1$I, l.%1$I)', api_name) end, ', ') into v_sets
  from meta.pc_0002
  where object_type_id = v_code and not is_base and type <> 'calculation';
  select type = 'calculation' into v_name_calc from meta.pc_0002 where object_type_id = v_code and api_name = 'name';
  execute format('update crm.%1$I w set %4$smerged_ids = w.merged_ids || l.%2$I || l.merged_ids%3$s from crm.%1$I l where w.%2$I = $1 and l.%2$I = $2',
    v_code, v_idcol, coalesce(', ' || v_sets, ''), case when v_name_calc then '' else 'name = coalesce(w.name, l.name), ' end)
    using p_winner, p_loser;
  if v_name_calc then
    insert into meta.calc_queue (object_type_id, record_id) values (v_code, p_winner) on conflict do nothing;
  end if;

  for v_assoc in select * from crm.associations_both where object_type_id = v_code and record_id = p_loser loop
    begin
      if v_assoc.side = 'from' then
        perform meta.associate(v_code, p_winner, v_assoc.other_object_type_id, v_assoc.other_record_id, v_assoc.label_id);
      else
        perform meta.associate(v_assoc.other_object_type_id, v_assoc.other_record_id, v_code, p_winner, v_assoc.label_id);
      end if;
    exception
    when insufficient_privilege or sqlstate 'PRA01' then
      raise; -- a denied membership grant must abort the merge
    when others then
      null; -- duplicate, self-association, or a cardinality limit the winner already fills
    end;
  end loop;
  delete from crm.pc_0005 where (from_object_type = v_code and from_id = p_loser) or (to_object_type = v_code and to_id = p_loser);

  perform set_config('crm.source', coalesce(v_prev_source, ''), true);
end $function$;

-- As before, plus p_line_ids: the lines the caller may read. Null copies all of
-- them (a paid quote's lines onto its invoice). The old one is dropped, as two
-- with the same first four arguments could not be told apart.
drop function meta.copy_lines(text, text, text, text);
CREATE FUNCTION meta.copy_lines(p_from_object text, p_from_id text, p_to_object text, p_to_id text, p_line_ids text[] default null) RETURNS text[]
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $_$
declare
  v_from meta.pc_0001 := meta._resolve_record_object(p_from_object);
  v_to meta.pc_0001 := meta._resolve_record_object(p_to_object);
  v_cols text;
  v_line text;
  v_new text;
  v_out text[] := '{}';
  v_status text;
begin
  if not meta.is_line_parent(v_from.object_type_id) or not meta.is_line_parent(v_to.object_type_id) then
    perform meta._fail(format('%s and %s do not both have line items', v_from.api_name, v_to.api_name));
  end if;
  if v_from.object_type_id = v_to.object_type_id and p_from_id = p_to_id then
    perform meta._fail('cannot copy lines onto the same record');
  end if;
  execute format('select record_status from crm.%I where %I = $1', v_to.object_type_id, v_to.object_type_id || '_id') into v_status using p_to_id;
  if v_status is distinct from 'active' then
    perform meta._fail(format('record %s/%s is not active', v_to.api_name, p_to_id), 'P0002');
  end if;
  select string_agg(quote_ident(api_name), ', ' order by pc_0002_id) into v_cols
  from meta.pc_0002
  where object_type_id = 'pc_0020' and record_status = 'active' and not is_base and not read_only
    and type <> 'calculation' and coalesce((options ->> 'unique')::boolean, false) = false;
  v_cols := 'name' || coalesce(', ' || v_cols, '');

  for v_line in
    select l.pc_0020_id from crm.associations_both a join crm.pc_0020 l on l.pc_0020_id = a.other_record_id
    where a.object_type_id = v_from.object_type_id and a.record_id = p_from_id
      and a.other_object_type_id = 'pc_0020' and l.record_status = 'active'
      and (p_line_ids is null or l.pc_0020_id = any (p_line_ids))
    order by l.created_at, l.pc_0020_id
  loop
    execute format('insert into crm.pc_0020 (%1$s) select %1$s from crm.pc_0020 where pc_0020_id = $1 returning pc_0020_id', v_cols)
      into v_new using v_line;
    perform meta.associate('pc_0020', v_new, 'pc_0021', a.other_record_id, a.label_id)
    from crm.associations_both a
    where a.object_type_id = 'pc_0020' and a.record_id = v_line and a.other_object_type_id = 'pc_0021';
    perform meta.associate('pc_0020', v_new, v_to.object_type_id, p_to_id);
    v_out := v_out || v_new;
  end loop;
  return v_out;
end $_$;
revoke all on function meta.copy_lines(text, text, text, text, text[]) from public;
grant execute on function meta.copy_lines(text, text, text, text, text[]) to pc_api;
