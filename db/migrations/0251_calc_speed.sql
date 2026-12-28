-- Calculations: quicker saves and a quick catch-up after a bulk load. Values
-- end up exactly as before; checked by db/tests/094_calc_speed.sql.
--
-- * meta._run_calcs keeps each calculation's query plan per connection. The
--   survey calculations took 5 ms each to plan and 0.3 ms to run. Each
--   calculation gets a function, meta._calc_run_<property id>_<hash>, whose plan
--   Postgres keeps and renews by itself when a column, view or function it
--   reads changes. (Not prepared statements: whatever used a pooled
--   connection earlier could have left one under the same name.) The function
--   is made on first use and named after its text as well, so a calculation
--   that was changed or renamed gets another one and is never run stale. When
--   it cannot be made or run, the calculation runs through EXECUTE as before.
-- * meta.process_saved_calcs works out what a save touched, and nobody
--   else's waiting records. meta.work_calc_queue is the background worker's:
--   one batch at a time across API processes.
-- * meta._enqueue_calcs keeps the plan of its small dependency lookup. The
--   association lookup stays in EXECUTE (migration 0148).
-- * Fewer notes for far away records. meta.calc_reach says what is known of a
--   formula: that it reads only its own record, or which associations matter.
--   A formula nobody analysed counts as depending on everything, as before.
-- * After a bulk load, following each note takes hours. Above a threshold
--   every record of the objects concerned is queued instead, a part at a time
--   (meta.calc_sweeps), as the nightly run does.
-- pcrm:online

-- ---- what a formula depends on -------------------------------------------------

create table meta.calc_reach (
  property_id text primary key references meta.pc_0002 (pc_0002_id) on delete cascade,
  -- the formula this was worked out for; another one means not analysed
  calc_sql text not null,
  -- reads nothing but its own record (and exchange rates)
  own_record boolean not null default false,
  -- association types ('pc_0010:pc_0053', lower first) that matter, null: all.
  -- near: only to the two records associated; far: to records further away too
  near_pairs text[],
  far_pairs text[]
);

create function meta._calc_reach(p_object text, p_sql text)
returns table (own_record boolean, near_pairs text[], far_pairs text[])
language plpgsql stable set search_path = pg_catalog, public, pg_temp as $$
declare
  v_what text;
  v_type text;
  v_direct constant text := '(select s.%1$s from crm.associations_both a join reporting.form_submissions s on s.pc_0053_id = a.other_record_id where a.object_type_id = ''%3$s'' and a.record_id = r.%3$s_id and a.other_object_type_id = ''pc_0053'' and s.survey_type = ''%2$s'' and s.score is not null order by s.submitted_at desc nulls last, s.pc_0053_id desc limit 1)';
  v_co_score constant text := '(select x.score from (select s.score, s.submitted_at, s.pc_0053_id from crm.associations_both a join reporting.form_submissions s on s.pc_0053_id = a.other_record_id where a.object_type_id = ''pc_0011'' and a.record_id = r.pc_0011_id and a.other_object_type_id = ''pc_0053'' and s.survey_type = ''%1$s'' and s.score is not null union all select s.score, s.submitted_at, s.pc_0053_id from crm.associations_both a join crm.associations_both b on b.object_type_id = ''pc_0010'' and b.record_id = a.other_record_id and b.other_object_type_id = ''pc_0053'' join reporting.form_submissions s on s.pc_0053_id = b.other_record_id where a.object_type_id = ''pc_0011'' and a.record_id = r.pc_0011_id and a.other_object_type_id = ''pc_0010'' and s.survey_type = ''%1$s'' and s.score is not null) x order by x.submitted_at desc nulls last, x.pc_0053_id desc limit 1)';
  v_co_at constant text := '(select max(x.submitted_at) from (select s.submitted_at from crm.associations_both a join reporting.form_submissions s on s.pc_0053_id = a.other_record_id where a.object_type_id = ''pc_0011'' and a.record_id = r.pc_0011_id and a.other_object_type_id = ''pc_0053'' and s.survey_type = ''%1$s'' and s.score is not null union all select s.submitted_at from crm.associations_both a join crm.associations_both b on b.object_type_id = ''pc_0010'' and b.record_id = a.other_record_id and b.other_object_type_id = ''pc_0053'' join reporting.form_submissions s on s.pc_0053_id = b.other_record_id where a.object_type_id = ''pc_0011'' and a.record_id = r.pc_0011_id and a.other_object_type_id = ''pc_0010'' and s.survey_type = ''%1$s'' and s.score is not null) x)';
begin
  own_record := false;
  near_pairs := null;
  far_pairs := null;
  -- the survey calculations the CRM comes with, word for word
  foreach v_type in array array['nps', 'csat'] loop
    foreach v_what in array array['score', 'submitted_at'] loop
      if p_object in ('pc_0010', 'pc_0011', 'pc_0013') and p_sql = format(v_direct, v_what, v_type, p_object) then
        near_pairs := array[p_object || ':pc_0053'];
        far_pairs := '{}';
      end if;
    end loop;
    if p_object = 'pc_0011' and p_sql in (format(v_co_score, v_type), format(v_co_at, v_type)) then
      near_pairs := array['pc_0010:pc_0011', 'pc_0011:pc_0053'];
      far_pairs := array['pc_0010:pc_0053'];
    end if;
  end loop;
  -- without a query of its own a formula only has its own record (r) to read.
  -- Functions are Postgres's own or public ones (meta._analyze_calc); a public
  -- one other than currency_to_base might read anything
  -- (letters outside ASCII and U&"..." names are not looked into)
  own_record := p_sql !~* '\m(select|table|values|with)\M' and p_sql !~* 'u&' and octet_length(p_sql) = char_length(p_sql) and not exists (
    select 1 from regexp_matches(lower(p_sql), '[a-z_][a-z0-9_]*', 'g') m
    join pg_proc p on lower(p.proname) = m[1] and p.pronamespace = 'public'::regnamespace
    join pg_language l on l.oid = p.prolang and l.lanname not in ('c', 'internal')
    where p.proname <> 'currency_to_base');
  return next;
end $$;

create function meta.tg_calc_reach() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if new.type = 'calculation' and new.calc_sql is not null then
    insert into meta.calc_reach (property_id, calc_sql, own_record, near_pairs, far_pairs)
    select new.pc_0002_id, new.calc_sql, c.own_record, c.near_pairs, c.far_pairs from meta._calc_reach(new.object_type_id, new.calc_sql) c
    on conflict (property_id) do update set calc_sql = excluded.calc_sql, own_record = excluded.own_record,
      near_pairs = excluded.near_pairs, far_pairs = excluded.far_pairs;
  end if;
  return null;
end $$;
create trigger calc_reach after insert or update of type, calc_sql on meta.pc_0002
  for each row execute function meta.tg_calc_reach();

insert into meta.calc_reach (property_id, calc_sql, own_record, near_pairs, far_pairs)
select p.pc_0002_id, p.calc_sql, c.own_record, c.near_pairs, c.far_pairs
from meta.pc_0002 p cross join lateral meta._calc_reach(p.object_type_id, p.calc_sql) c
where p.type = 'calculation' and p.calc_sql is not null;

-- ---- running calculations --------------------------------------------------------

-- Makes the function a calculation runs through. False when another
-- connection is making it now, or when it cannot be made.
create function meta._make_calc_run(p_property text, p_name text, p_type text, p_body text) returns boolean
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_old text;
begin
  if not pg_try_advisory_xact_lock(hashtext('meta._make_calc_run'), 0) then
    return false;
  end if;
  execute format('create or replace function meta.%I(text[]) returns table (id text, val %s) language plpgsql stable rows 100 set plan_cache_mode = force_generic_plan as %L',
    p_name, p_type, p_body);
  execute format('revoke all on function meta.%I(text[]) from public', p_name);
  -- earlier ones of this calculation, and those of calculations removed since
  for v_old in
    select p.proname from pg_proc p
    where p.pronamespace = 'meta'::regnamespace and p.proname like '\_calc\_run\_%' and p.proname <> p_name
      and (p.proname like replace('_calc_run_' || p_property || '_', '_', '\_') || '%' or not exists (
        select 1 from meta.pc_0002 c where c.type = 'calculation' and c.record_status = 'active'
          and p.proname like replace('_calc_run_' || c.pc_0002_id || '_', '_', '\_') || '%'))
  loop
    execute format('drop function if exists meta.%I(text[])', v_old);
  end loop;
  return true;
exception when others then
  return false; -- runs through EXECUTE, which gives the calculation's own error if there is one
end $$;
revoke all on function meta._make_calc_run(text, text, text, text) from public;

-- Works out every calculation of these records.
create function meta._run_calcs(p_code text, p_ids text[]) returns void
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_obj meta.pc_0001;
  v_prop meta.pc_0002;
  v_type text;
  v_values text;
  v_body text;
  v_name text;
  v_update text;
  v_done boolean;
begin
  select * into v_obj from meta.pc_0001 where object_type_id = p_code;
  for v_prop in
    select * from meta.pc_0002
    where object_type_id = p_code and type = 'calculation' and record_status = 'active'
    order by pc_0002_id
  loop
    begin
      v_type := meta._column_type('calculation', v_prop.calc_output_type);
      v_values := format('select r.%1$I as id, (%2$s)::%3$s as val from crm.%4$I r where r.%1$I = any ($1)',
        p_code || '_id', v_prop.calc_sql, v_type, v_obj.api_name);
      v_update := format(
        'update crm.%1$I t set %2$I = v.val from (%%s) v '
        'where t.%3$I = v.id and t.record_status in (''active'', ''archived'') and t.%2$I is distinct from v.val',
        p_code, replace(v_prop.api_name, '%', '%%'), p_code || '_id');
      v_body := format(E'#variable_conflict use_column\nbegin\n  return query %s;\nend', v_values);
      -- the name says what it runs, so one text never replaces another
      -- under a connection that is about to run it
      v_name := '_calc_run_' || v_prop.pc_0002_id || '_' || left(md5(v_type || v_body), 12);
      v_done := false;
      if exists (select 1 from pg_proc where proname = v_name and pronamespace = 'meta'::regnamespace and prosrc = v_body)
        or meta._make_calc_run(v_prop.pc_0002_id, v_name, v_type, v_body) then
        begin
          execute format(v_update, format('select f.id, f.val from meta.%I($1) f', v_name)) using p_ids;
          v_done := true;
        exception
        when deadlock_detected or lock_not_available or serialization_failure then
          raise;
        when others then
          null; -- removed by another connection just now, or the calculation's own error: seen below
        end;
      end if;
      if not v_done then
        execute format(v_update, v_values) using p_ids;
      end if;
      if v_prop.calc_last_error is not null then
        update meta.pc_0002 set calc_last_error = null, calc_last_error_at = null where pc_0002_id = v_prop.pc_0002_id;
      end if;
    exception
    when deadlock_detected or lock_not_available or serialization_failure then
      raise; -- not the calculation's fault: the records stay queued, for another try
    when others then
      update meta.pc_0002 set calc_last_error = left(sqlerrm, 1000), calc_last_error_at = now()
      where pc_0002_id = v_prop.pc_0002_id;
    end;
  end loop;
end $$;
revoke all on function meta._run_calcs(text, text[]) from public;

-- As in 0168. The objects waiting are found one by one in the index: reading
-- a queue of a million rows for them took 0.2 s for every batch.
create or replace function meta.process_calc_queue(p_limit integer default 500, p_max_priority integer default 2) returns integer
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_priority smallint;
  v_code text := '';
  v_ids text[];
  v_total integer := 0;
  v_prev_actor text := current_setting('crm.actor', true);
  v_prev_source text := current_setting('crm.source', true);
begin
  select min(priority) into v_priority from meta.calc_queue where priority <= p_max_priority;
  if v_priority is null then
    return 0;
  end if;
  perform set_config('crm.actor', 'system:calculation', true);
  perform set_config('crm.source', 'calculation', true);
  loop
    select q.object_type_id into v_code from meta.calc_queue q
    where q.priority = v_priority and q.object_type_id > v_code
    order by q.object_type_id limit 1;
    exit when not found;
    with picked as (
      select object_type_id, record_id from meta.calc_queue
      where object_type_id = v_code and priority = v_priority order by enqueued_at limit p_limit
      for update skip locked
    ), removed as (
      delete from meta.calc_queue q using picked
      where q.object_type_id = picked.object_type_id and q.record_id = picked.record_id
      returning q.record_id
    )
    select array_agg(record_id) into v_ids from removed;
    continue when v_ids is null;
    v_total := v_total + cardinality(v_ids);
    perform meta._run_calcs(v_code, v_ids);
  end loop;
  perform set_config('crm.actor', coalesce(v_prev_actor, ''), true);
  perform set_config('crm.source', coalesce(v_prev_source, ''), true);
  return v_total;
end $$;

-- The background worker's batch; null while another API process does one. It
-- gives up when it waits 0.1 s for somebody's save and is tried again: a save
-- and a batch that wait for each other end in an error for one of them, and
-- that must not be the save (Postgres looks for that after 1 s).
create function meta.work_calc_queue(p_limit integer) returns integer
language plpgsql security definer set search_path = pg_catalog, public, pg_temp set lock_timeout = '100ms' as $$
begin
  if not pg_try_advisory_xact_lock(hashtext('meta.work_calc_queue')) then
    return null;
  end if;
  return meta.process_calc_queue(p_limit, 2);
end $$;
revoke all on function meta.work_calc_queue(integer) from public;
grant execute on function meta.work_calc_queue(integer) to pc_api;

-- Right after a save: the calculations of the records it touched (p_objects[i]
-- and p_ids[i]), then of the records one association away that wait because of
-- a change (priority 1), at most p_limit of each. Other waiting records are
-- the background worker's. waiting: touched records somebody else is working
-- on at this moment.
create function meta.process_saved_calcs(p_objects text[], p_ids text[], p_limit integer default 500,
  out done integer, out waiting integer)
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_prev_actor text := current_setting('crm.actor', true);
  v_prev_source text := current_setting('crm.source', true);
  v_types text[];
  v_part record;
begin
  done := 0;
  waiting := 0;
  -- most saves change nothing a calculation reads
  if not exists (select 1 from meta.calc_queue) then
    return;
  end if;
  perform set_config('crm.actor', 'system:calculation', true);
  perform set_config('crm.source', 'calculation', true);
  for v_part in
    with picked as (
      select q.object_type_id, q.record_id from meta.calc_queue q
      where (q.object_type_id, q.record_id) in (select o, i from unnest(p_objects, p_ids) s (o, i))
      order by q.object_type_id, q.record_id limit p_limit
      for update skip locked
    ), removed as (
      delete from meta.calc_queue q using picked
      where q.object_type_id = picked.object_type_id and q.record_id = picked.record_id
      returning q.object_type_id, q.record_id
    )
    select object_type_id, array_agg(record_id) as ids from removed group by object_type_id order by object_type_id
  loop
    done := done + cardinality(v_part.ids);
    perform meta._run_calcs(v_part.object_type_id, v_part.ids);
  end loop;

  if exists (select 1 from meta.calc_queue where priority = 1) then
    select array_agg(distinct object_type_id) into v_types from meta.pc_0002 where type = 'calculation' and record_status = 'active';
    -- through EXECUTE, planned for the actual values (migration 0148); of a
    -- record with thousands of associations the first 2,000 are looked at
    for v_part in execute $q$
      with near as (
        select distinct n.o, n.i from unnest($1::text[], $2::text[]) s (o, i) cross join lateral (
          (select a.to_object_type, a.to_id from crm.pc_0005 a
           where a.from_object_type = s.o and a.from_id = s.i and a.to_object_type = any ($3) limit 2000)
          union all
          (select a.from_object_type, a.from_id from crm.pc_0005 a
           where a.to_object_type = s.o and a.to_id = s.i and a.from_object_type = any ($3) limit 2000)
        ) n (o, i)
      ), picked as (
        select q.object_type_id, q.record_id from meta.calc_queue q join near on near.o = q.object_type_id and near.i = q.record_id
        where q.priority = 1 order by q.object_type_id, q.record_id limit $4
        for update of q skip locked
      ), removed as (
        delete from meta.calc_queue q using picked
        where q.object_type_id = picked.object_type_id and q.record_id = picked.record_id
        returning q.object_type_id, q.record_id
      )
      select object_type_id, array_agg(record_id) as ids from removed group by object_type_id order by object_type_id
    $q$ using p_objects, p_ids, v_types, p_limit
    loop
      done := done + cardinality(v_part.ids);
      perform meta._run_calcs(v_part.object_type_id, v_part.ids);
    end loop;
  end if;
  select count(*) into waiting from meta.calc_queue q
  where (q.object_type_id, q.record_id) in (select o, i from unnest(p_objects, p_ids) s (o, i));
  perform set_config('crm.actor', coalesce(v_prev_actor, ''), true);
  perform set_config('crm.source', coalesce(v_prev_source, ''), true);
end $$;
revoke all on function meta.process_saved_calcs(text[], text[], integer) from public;
grant execute on function meta.process_saved_calcs(text[], text[], integer) to pc_api;

-- ---- what a change queues --------------------------------------------------------

-- As in 0168, except that a calculation which reads only its own record queues
-- that record and nothing else.
create or replace function meta._enqueue_calcs(p_object text, p_id text, p_changed text[])
returns void language plpgsql as $$
declare
  v_self boolean;
  v_far text[];
begin
  select bool_or(p.object_type_id = p_object),
    array_agg(distinct p.object_type_id) filter (where p.object_type_id <> p_object or not coalesce(c.own_record, false))
  into v_self, v_far
  from meta.calc_dependencies d
  join meta.pc_0002 p on p.pc_0002_id = d.property_id and p.record_status = 'active'
  left join meta.calc_reach c on c.property_id = p.pc_0002_id and c.calc_sql = p.calc_sql
  where d.rel_object = p_object and (d.column_name = any (p_changed) or d.column_name = '*');

  if v_self then
    insert into meta.calc_queue (object_type_id, record_id) values (p_object, p_id)
    on conflict (object_type_id, record_id) do update set priority = 1 where meta.calc_queue.priority > 1;
  end if;
  if v_far is null then
    return;
  end if;
  execute $q$
    insert into meta.calc_queue (object_type_id, record_id)
    select distinct f.o, t.record_id
    from unnest($3::text[]) f (o)
    cross join lateral (
      select a.to_id from crm.pc_0005 a
      where a.from_object_type = $1 and a.from_id = $2 and a.to_object_type = f.o
      union
      select a.from_id from crm.pc_0005 a
      where a.to_object_type = $1 and a.to_id = $2 and a.from_object_type = f.o
    ) t (record_id)
    on conflict (object_type_id, record_id) do update set priority = 1 where meta.calc_queue.priority > 1
  $q$ using p_object, p_id, v_far;
  insert into meta.calc_chain_notes (object_type_id, record_id, target_types, first_hop) values (p_object, p_id, v_far, 2);
end $$;

-- As in 0168, except that objects whose calculations are known not to read
-- this type of association are left out (meta.calc_reach).
create or replace function meta.tg_association_after_write() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_row crm.pc_0005 := case when tg_op = 'DELETE' then old else new end;
  v_pair text := least(v_row.from_object_type, v_row.to_object_type) || ':' || greatest(v_row.from_object_type, v_row.to_object_type);
  v_value jsonb;
  v_targets text[];
  v_far text[];
begin
  if coalesce(current_setting('crm.skip_history', true), '') <> 'on' then
    v_value := jsonb_build_object('association_id', v_row.pc_0005_id, 'label_id', v_row.label_id);
    insert into meta.record_history (object_type_id, record_id, property, old_value, new_value, changed_by, source)
    values
      (v_row.from_object_type, v_row.from_id, 'association',
        case when tg_op = 'DELETE' then v_value || jsonb_build_object('object_type_id', v_row.to_object_type, 'record_id', v_row.to_id) end,
        case when tg_op = 'INSERT' then v_value || jsonb_build_object('object_type_id', v_row.to_object_type, 'record_id', v_row.to_id) end,
        meta.actor(), meta.source()),
      (v_row.to_object_type, v_row.to_id, 'association',
        case when tg_op = 'DELETE' then v_value || jsonb_build_object('object_type_id', v_row.from_object_type, 'record_id', v_row.from_id) end,
        case when tg_op = 'INSERT' then v_value || jsonb_build_object('object_type_id', v_row.from_object_type, 'record_id', v_row.from_id) end,
        meta.actor(), meta.source());
  end if;

  select array_agg(distinct p.object_type_id) filter (where c.near_pairs is null or v_pair = any (c.near_pairs || c.far_pairs)),
    array_agg(distinct p.object_type_id) filter (where c.near_pairs is null or v_pair = any (c.far_pairs))
  into v_targets, v_far
  from meta.calc_dependencies d
  join meta.pc_0002 p on p.pc_0002_id = d.property_id and p.record_status = 'active'
  left join meta.calc_reach c on c.property_id = p.pc_0002_id and c.calc_sql = p.calc_sql
  where d.rel_object = 'pc_0005';
  if v_targets is null then
    return null;
  end if;

  insert into meta.calc_queue (object_type_id, record_id)
  select distinct x.o, x.i
  from (values (v_row.from_object_type, v_row.from_id), (v_row.to_object_type, v_row.to_id)) x (o, i)
  where x.o = any (v_targets)
  on conflict (object_type_id, record_id) do update set priority = 1 where meta.calc_queue.priority > 1;

  if v_far is not null then
    insert into meta.calc_chain_notes (object_type_id, record_id, target_types, first_hop)
    values (v_row.from_object_type, v_row.from_id, v_far, 1), (v_row.to_object_type, v_row.to_id, v_far, 1);
  end if;
  return null;
end $$;

-- ---- catching up after a bulk load -------------------------------------------------

-- Objects whose every record is being queued, and how far that got.
create table meta.calc_sweeps (
  object_type_id text primary key references meta.pc_0001 (object_type_id),
  after_id text not null default '',
  started_at timestamptz not null default now()
);
grant select on meta.calc_sweeps to pc_api;

-- One step for the records far away from a change; the worker calls it until
-- it returns null (nothing left, or another process is at it). A step
--   * follows up to p_limit notes (meta.expand_calc_chains), or
--   * with p_threshold notes or more waiting, and at least one for every ten
--     records with calculations, swaps notes for a sweep of the objects they
--     name: every record of those is queued, or
--   * queues the next 20 x p_limit records of a sweep.
-- A note only goes in the transaction that starts its sweep, and new notes
-- keep a sweep from starting until they are part of it or few enough to
-- follow, so no change is missed. Like meta.work_calc_queue it gives way to saves.
create function meta.advance_calc_chains(p_limit integer default 200, p_threshold integer default 20000) returns integer
language plpgsql security definer set search_path = pg_catalog, public, pg_temp set lock_timeout = '100ms' as $$
declare
  v_first bigint;
  v_last bigint;
  v_sweep meta.calc_sweeps;
  v_records bigint;
  v_next text;
  v_count integer;
begin
  -- the lock meta.expand_calc_chains takes as well
  if not pg_try_advisory_xact_lock(hashtext('meta.expand_calc_chains')) then
    return null;
  end if;
  select min(id), max(id) into v_first, v_last from meta.calc_chain_notes;
  select * into v_sweep from meta.calc_sweeps order by after_id = '', object_type_id limit 1;
  if v_sweep.object_type_id is null and v_first is null then
    return null;
  end if;

  if coalesce(v_sweep.after_id, '') = '' and v_last - v_first + 1 >= p_threshold then
    select coalesce(sum(n), 0) into v_records from meta.record_counts
    where record_status in ('active', 'archived')
      and object_type_id in (select object_type_id from meta.pc_0002 where type = 'calculation' and record_status = 'active');
    v_records := greatest(p_threshold, v_records / 10);
    -- ids can have gaps, so the notes themselves are counted
    if v_last - v_first + 1 >= v_records
      and (select count(*) from (select 1 from meta.calc_chain_notes limit v_records) n) >= v_records then
      with gone as (
        delete from meta.calc_chain_notes where id < v_first + 1000 * p_limit::bigint returning target_types
      )
      insert into meta.calc_sweeps (object_type_id)
      select distinct t from gone cross join lateral unnest(gone.target_types) t
      on conflict do nothing;
      return 1;
    end if;
  end if;

  if v_sweep.object_type_id is null then
    perform meta.expand_calc_chains(p_limit);
    return 1;
  end if;

  -- not faster than the queue is worked off
  if (select count(*) from (select 1 from meta.calc_queue where priority = 2 limit 20001) q) > 20000 then
    return 0;
  end if;
  execute format($q$
    with part as (
      select %1$I as id from crm.%2$I where %1$I > $1 order by %1$I limit $2
    ), queued as (
      insert into meta.calc_queue (object_type_id, record_id, priority)
      select %2$L, t.%1$I, 2 from crm.%2$I t join part on part.id = t.%1$I where t.record_status in ('active', 'archived')
      on conflict do nothing
    )
    select max(id), count(*) from part $q$, v_sweep.object_type_id || '_id', v_sweep.object_type_id)
    into v_next, v_count using v_sweep.after_id, 20 * p_limit;
  if v_count < 20 * p_limit then
    delete from meta.calc_sweeps where object_type_id = v_sweep.object_type_id;
  else
    update meta.calc_sweeps set after_id = v_next where object_type_id = v_sweep.object_type_id;
  end if;
  return 1;
end $$;
revoke all on function meta.advance_calc_chains(integer, integer) from public;
grant execute on function meta.advance_calc_chains(integer, integer) to pc_api;
