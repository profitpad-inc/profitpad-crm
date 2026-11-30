-- Associations are called associations everywhere, never links: the
-- functions and triggers that kept "link" in their names are renamed, the
-- mailbox sync log's count of emails that gained associations is renamed,
-- and two error messages say "associations". Behaviour is unchanged.
--   meta._line_other_link          -> meta._line_other_association
--   meta.tg_association_line_links -> meta.tg_line_associations (trigger line_links -> line_associations)
--   meta.tg_comment_linked         -> meta.tg_comment_associated (trigger comment_linked -> comment_associated)
--   meta.tg_comment_one_link       -> meta.tg_comment_one_association (trigger comment_one_link -> comment_one_association)
--   auth.mailbox_sync_log.linked   -> auth.mailbox_sync_log.associated
-- Trigger order is kept: before-insert triggers on crm.pc_0005 still fire
-- accepted_lock, before_insert, check_allowed, then line_associations.

-- a line item's other parent (or product), if it has one
create function meta._line_other_association(p_line text, p_products boolean, p_other text)
 returns text
 language plpgsql
 stable security definer
 set search_path to 'pg_catalog', 'public', 'pg_temp'
as $function$
declare
  v_association record;
  v_status text;
begin
  for v_association in
    select other_object_type_id as t, other_record_id as id from crm.associations_both
    where object_type_id = 'pc_0020' and record_id = p_line and other_record_id <> p_other
      and (other_object_type_id = 'pc_0021') = p_products
  loop
    execute format('select record_status from crm.%I where %I = $1', v_association.t, v_association.t || '_id') into v_status using v_association.id;
    if v_status is distinct from 'merged' then
      return (select api_name from meta.pc_0001 where object_type_id = v_association.t) || ' ' || v_association.id;
    end if;
  end loop;
  return null;
end $function$;
revoke all on function meta._line_other_association(text, boolean, text) from public;

-- a line item has one product and one parent record
create function meta.tg_line_associations()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'pg_catalog', 'public', 'pg_temp'
as $function$
declare
  v_line text;
  v_other_type text;
  v_other text;
  v_existing text;
begin
  if new.from_object_type = 'pc_0020' then
    v_line := new.from_id; v_other_type := new.to_object_type; v_other := new.to_id;
  elsif new.to_object_type = 'pc_0020' then
    v_line := new.to_id; v_other_type := new.from_object_type; v_other := new.from_id;
  else
    return new;
  end if;
  -- one association at a time per line
  perform 1 from crm.pc_0020 where pc_0020_id = v_line for update;
  v_existing := meta._line_other_association(v_line, v_other_type = 'pc_0021', v_other);
  if v_existing is not null then
    perform meta._fail(format('line item %s already has %s %s; a line item has one %s',
      v_line, case when v_other_type = 'pc_0021' then 'product' else 'parent' end, v_existing,
      case when v_other_type = 'pc_0021' then 'product' else 'parent record' end));
  end if;
  return new;
end $function$;
revoke all on function meta.tg_line_associations() from public;

drop trigger line_links on crm.pc_0005;
create trigger line_associations before insert on crm.pc_0005 for each row execute function meta.tg_line_associations();
drop function meta.tg_association_line_links();
drop function meta._line_other_link(text, boolean, text);

-- comments: on exactly one activity, and only one
alter function meta.tg_comment_linked() rename to tg_comment_associated;
alter function meta.tg_comment_one_link() rename to tg_comment_one_association;
drop trigger comment_linked on crm.pc_0034;
create constraint trigger comment_associated after insert on crm.pc_0034 deferrable initially deferred
  for each row execute function meta.tg_comment_associated();
drop trigger comment_one_link on crm.pc_0005;
create constraint trigger comment_one_association after insert on crm.pc_0005 deferrable initially deferred
  for each row execute function meta.tg_comment_one_association();

-- the mailbox sync log: emails already in the CRM that gained associations
alter table auth.mailbox_sync_log rename column linked to associated;
alter table auth.mailbox_sync_log rename constraint mailbox_sync_log_linked_check to mailbox_sync_log_associated_check;

-- error wording: "associations with this label"
CREATE OR REPLACE FUNCTION meta.update_association_label(p_id text, p_changes jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
declare
  v meta.pc_0004;
  v_label text;
  v_inverse text;
  v_max_to integer;
  v_max_from integer;
  v_status text;
  v_used integer;
begin
  select * into v from meta.pc_0004 where pc_0004_id = p_id for update;
  if not found then
    perform meta._fail(format('unknown association label %s', p_id), 'P0002');
  end if;
  if v.is_default or v.category = 'native' then
    perform meta._fail('built-in association labels cannot be changed');
  end if;
  if p_changes is null or jsonb_typeof(p_changes) <> 'object' then
    perform meta._fail('changes must be an object');
  end if;
  if exists (select 1 from jsonb_object_keys(p_changes) k
             where k not in ('label', 'inverse_label', 'max_to_per_from', 'max_from_per_to', 'record_status')) then
    perform meta._fail('only label, inverse_label, max_to_per_from, max_from_per_to and record_status can be changed');
  end if;

  v_label := case when p_changes ? 'label' then btrim(p_changes ->> 'label') else v.label end;
  if v_label is null or char_length(v_label) not between 1 and 63 then
    perform meta._fail('label must be 1 to 63 characters');
  end if;
  if exists (select 1 from meta.pc_0004 where pc_0004_id <> v.pc_0004_id and from_object_type = v.from_object_type
             and to_object_type = v.to_object_type and lower(label) = lower(v_label)) then
    perform meta._fail(format('label "%s" already exists for these objects', v_label), '23505');
  end if;

  v_inverse := case when p_changes ? 'inverse_label' then nullif(btrim(p_changes ->> 'inverse_label'), '') else v.inverse_label end;
  if v_inverse is not null and v.is_symmetric then
    perform meta._fail('a label that reads the same both ways has no inverse label');
  end if;
  if v_inverse is not null and char_length(v_inverse) > 63 then
    perform meta._fail('inverse label must be at most 63 characters');
  end if;

  v_max_to := case when p_changes ? 'max_to_per_from' then (p_changes ->> 'max_to_per_from')::integer else v.max_to_per_from end;
  v_max_from := case when p_changes ? 'max_from_per_to' then (p_changes ->> 'max_from_per_to')::integer else v.max_from_per_to end;
  if v_max_to is not null and v_max_to < 1 or v_max_from is not null and v_max_from < 1 then
    perform meta._fail('a limit must be 1 or more');
  end if;
  -- a lower limit than records already have would leave them over it
  if v_max_to is not null and v_max_to is distinct from v.max_to_per_from then
    select coalesce(max(n), 0) into v_used from (select count(*) n from crm.pc_0005 where label_id = v.pc_0004_id group by from_id) x;
    if v_used > v_max_to then
      perform meta._fail(format('a record already has %s associations with this label; remove some before lowering the limit to %s', v_used, v_max_to));
    end if;
  end if;
  if v_max_from is not null and v_max_from is distinct from v.max_from_per_to then
    select coalesce(max(n), 0) into v_used from (select count(*) n from crm.pc_0005 where label_id = v.pc_0004_id group by to_id) x;
    if v_used > v_max_from then
      perform meta._fail(format('a record already has %s associations with this label; remove some before lowering the limit to %s', v_used, v_max_from));
    end if;
  end if;

  v_status := coalesce(p_changes ->> 'record_status', v.record_status);
  if v_status not in ('active', 'archived') then
    perform meta._fail('record_status must be active or archived');
  end if;

  update meta.pc_0004 set label = v_label, inverse_label = v_inverse, max_to_per_from = v_max_to,
    max_from_per_to = v_max_from, record_status = v_status
  where pc_0004_id = v.pc_0004_id;
  perform meta._log_change('update_association_label', v.from_object_type, null,
    jsonb_build_object('label_id', v.pc_0004_id, 'from', v.from_object_type, 'to', v.to_object_type, 'changes', p_changes));
end $function$

;

-- comment wording only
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
    exception when others then
      null; -- duplicate, self-association, or a cardinality limit the winner already fills
    end;
  end loop;
  delete from crm.pc_0005 where (from_object_type = v_code and from_id = p_loser) or (to_object_type = v_code and to_id = p_loser);

  perform set_config('crm.source', coalesce(v_prev_source, ''), true);
end $function$

;
