-- A place in a team gives its roles, so adding someone (directly, on a new
-- record or through a merge) needs the authority to give out roles. The API says
-- so in crm.team_membership_grant (withTx in api/src/db.ts): 'on', 'reauth'
-- (sign in again first) or empty.
create function auth.tg_authorize_team_membership() returns trigger
  language plpgsql security definer
  set search_path to pg_catalog, pg_temp
as $$
declare
  v_team text := case when new.from_object_type = 'pc_0006' then new.from_id else new.to_id end;
  v_grant text := current_setting('crm.team_membership_grant', true);
begin
  -- Direct maintenance by the migration role remains possible. The API
  -- always runs as pc_api, including when a dev uses a migrator login.
  if current_setting('role') is distinct from 'pc_api'
     and pg_has_role(session_user, 'pc_migrator', 'MEMBER') then
    return new;
  end if;
  if v_grant = 'reauth' then
    raise exception using errcode = 'PRA01', message = 'sign in again to change team membership';
  end if;
  if v_grant is distinct from 'on' then
    raise insufficient_privilege using message = 'changing team membership needs the Roles or Users permission';
  end if;
  if current_setting('crm.super_admin', true) is distinct from 'on' and exists (
    select 1 from auth.role_assignments a join auth.roles r on r.id = a.role_id
    where a.team_id = v_team and r.is_admin
  ) then
    raise insufficient_privilege using message = 'only Super Admins can add members to a Super Admin team';
  end if;
  return new;
end $$;

revoke all on function auth.tg_authorize_team_membership() from public;

create trigger authorize_team_membership before insert on crm.pc_0005
  for each row when (
    (new.from_object_type = 'pc_0000' and new.to_object_type = 'pc_0006') or
    (new.from_object_type = 'pc_0006' and new.to_object_type = 'pc_0000')
  ) execute function auth.tg_authorize_team_membership();

-- As in 0170, except that a refused place in a team stops the merge (the other
-- conflicts are still skipped), so the loser keeps its memberships.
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
end $function$

;
