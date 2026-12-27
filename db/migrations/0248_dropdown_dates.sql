-- Every dropdown keeps the dates its values were set, on the record itself
-- (the user's idea: "all dropdown properties had like embedded in them a list
-- of when their dates changed"), so views, formulas and Claude can ask when a
-- record became a customer without reading the whole history.
--
--   crm.<object>.row_dropdown_dates  {property id: {value: [[from, to], ...]}}
--     Times are UTC text to the second. A period without a second item is the
--     value the record has now. from null: set at a time nobody recorded.
--     Periods of a value are oldest first. Works the same for dropdowns that
--     allow several values: each has its own periods.
--   <object>.<dropdown>__dates       that dropdown's part, in the crm,
--     reporting and view_data views: contacts.lifecycle_stage__dates
--   view_data.dropdown_dates         one row per period, for time in stage
--   meta.set_dropdown_dates          corrects the dates of one record; the
--     change history (meta.record_history) keeps what really happened, and
--     gets a row "<dropdown>__dates" for the correction. That row starts no
--     automation and no webhook.
--
-- Keyed by property id, so renaming a property keeps its dates and a new
-- property with an old name starts empty. Existing records are filled from
-- their history once, below. Checked by db/tests/091_dropdown_dates.sql.
-- Runs again once the column is dropped (the test does that).

select set_config('crm.actor', 'system:migration', true);

-- ---- keeping the dates -------------------------------------------------------

create or replace function meta.tg_dropdown_dates() returns trigger
language plpgsql security definer
set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_new jsonb;
  v_old jsonb := '{}';
  v_now jsonb;
  v_from jsonb;
  v_was jsonb;
  v_is jsonb;
  v_dates jsonb;
  v_list jsonb;
  v_prop record;
  v_value text;
begin
  -- meta.set_dropdown_dates and meta.merge_records write the dates themselves
  if current_setting('crm.set_dropdown_dates', true) = 'on' then
    return new;
  end if;
  if new.record_status = 'deleted' then
    new.row_dropdown_dates := null;
    return new;
  end if;
  v_new := to_jsonb(new);
  if tg_op = 'UPDATE' then
    new.row_dropdown_dates := old.row_dropdown_dates;
    v_old := to_jsonb(old);
  else
    new.row_dropdown_dates := null;
  end if;
  for v_prop in
    select p.pc_0002_id as id, p.api_name from meta.pc_0002 p
    where p.object_type_id = tg_table_name and p.type = 'dropdown'
      and coalesce(v_new -> p.api_name, 'null') <> coalesce(v_old -> p.api_name, 'null')
  loop
    if v_now is null then
      v_now := to_jsonb(to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
      -- a write kept out of the history has no date anyone can check
      v_from := case when current_setting('crm.skip_history', true) = 'on' then 'null'::jsonb else v_now end;
    end if;
    v_was := case when jsonb_typeof(v_old -> v_prop.api_name) = 'array' then v_old -> v_prop.api_name else '[]' end;
    v_is := case when jsonb_typeof(v_new -> v_prop.api_name) = 'array' then v_new -> v_prop.api_name else '[]' end;
    v_dates := coalesce(new.row_dropdown_dates -> v_prop.id, '{}');
    for v_value in select distinct x from jsonb_array_elements_text(v_was) x where not v_is ? x loop
      v_list := coalesce(v_dates -> v_value, '[]');
      if jsonb_array_length(v_list) = 0 or jsonb_array_length(v_list -> -1) > 1 then
        v_list := v_list || jsonb_build_array(jsonb_build_array(null, v_now));
      else
        v_list := jsonb_set(v_list, '{-1}', (v_list -> -1) || jsonb_build_array(v_now));
      end if;
      v_dates := v_dates || jsonb_build_object(v_value, v_list);
    end loop;
    for v_value in select distinct x from jsonb_array_elements_text(v_is) x where not v_was ? x loop
      v_dates := v_dates || jsonb_build_object(v_value, coalesce(v_dates -> v_value, '[]') || jsonb_build_array(jsonb_build_array(v_from)));
    end loop;
    if v_dates <> '{}' then
      new.row_dropdown_dates := coalesce(new.row_dropdown_dates, '{}') || jsonb_build_object(v_prop.id, v_dates);
    end if;
  end loop;
  return new;
end $$;

-- ---- correcting them ---------------------------------------------------------

-- p_periods: every period of the dropdown on this record, as
-- [{"value": "sql", "from": "2026-12-01T09:00:00Z", "to": null}, ...]. A period
-- without "to" ends when the next one starts; the values the record has now
-- are the ones left open. from null: not known.
create or replace function meta.set_dropdown_dates(p_object text, p_id text, p_property text, p_periods jsonb) returns jsonb
language plpgsql security definer
set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_obj meta.pc_0001 := meta._resolve_record_object(p_object);
  v_prop meta.pc_0002 := meta._resolve_property(v_obj.object_type_id, p_property);
  v_code text := v_obj.object_type_id;
  v_single boolean;
  v_current text[];
  v_all jsonb;
  v_was jsonb;
  v_new jsonb;
  v_status text;
  v_bad text;
  v_problem text;
  v_list jsonb;
  v_labels jsonb;
  c_max constant integer := 500;
begin
  if v_prop.type <> 'dropdown' then
    perform meta._fail(format('"%s" is not a dropdown: only dropdowns keep dates', v_prop.api_name));
  end if;
  v_single := coalesce((v_prop.options ->> 'single_value')::boolean, false);
  if p_periods is null or jsonb_typeof(p_periods) <> 'array' then
    perform meta._fail('periods must be a list');
  end if;
  if jsonb_array_length(p_periods) > c_max then
    perform meta._fail(format('at most %s periods', c_max));
  end if;
  execute format('select t.record_status, coalesce(t.%I, ''{}''), t.row_dropdown_dates from crm.%I t where t.%I = $1 for update', v_prop.api_name, v_code, v_code || '_id')
    into v_status, v_current, v_all using p_id;
  if v_status is null or v_status not in ('active', 'archived') then
    perform meta._fail(format('record %s does not exist', p_id), 'P0002');
  end if;
  v_was := coalesce(v_all -> v_prop.pc_0002_id, '{}');
  select coalesce(jsonb_object_agg(api_value, label), '{}') into v_labels from meta.pc_0003 where property_id = v_prop.pc_0002_id;

  select x ->> 'value' into v_bad from jsonb_array_elements(p_periods) x
  where jsonb_typeof(x) <> 'object' or coalesce(x ->> 'value', '') = '' or not (v_labels ? (x ->> 'value') or v_was ? (x ->> 'value')) limit 1;
  if found then
    perform meta._fail(format('"%s" is not a choice of %s', coalesce(v_bad, ''), v_prop.label));
  end if;

  -- in the order they happened; one without a start sorts by its end, and
  -- without either it is the newest. A period ends when the next one starts.
  begin
    select coalesce(jsonb_agg(to_jsonb(s) order by s.n), '[]') into v_list from (
      select row_number() over (order by coalesce(f, t) nulls last, t nulls last, o) as n, value, f, coalesce(t, next_f) as t, next_f
      from (
        select *, lead(coalesce(f, t)) over (partition by case when v_single then '' else value end order by coalesce(f, t) nulls last, t nulls last, o) as next_f
        from (
          select o, x ->> 'value' as value, date_trunc('second', (x ->> 'from')::timestamptz) as f, date_trunc('second', (x ->> 'to')::timestamptz) as t
          from jsonb_array_elements(p_periods) with ordinality e (x, o)
        ) given
      ) placed
    ) s;
  exception when invalid_datetime_format or datetime_field_overflow or invalid_text_representation then
    perform meta._fail(format('a date is not valid: %s', sqlerrm));
  end;

  with p as (select * from jsonb_to_recordset(v_list) as p (n bigint, value text, f timestamptz, t timestamptz, next_f timestamptz))
  select x.value, x.problem into v_bad, v_problem from (
    select 1 as r, p.value, 'has a date in the future' as problem from p where greatest(p.f, p.t) > now() + interval '1 minute'
    union all select 2, p.value, 'ends before it starts' from p where p.t < p.f
    union all select 3, p.value, 'overlaps the period after it' from p where p.t > p.next_f
    -- what is open is what the record has now
    union all select 4, p.value, 'is not what the record has now, so it needs an end date' from p where p.t is null and not p.value = any (v_current)
    union all select 5, c, 'is what the record has now, so it must be there once without an end date, as the newest' from unnest(v_current) c
      where (select count(*) from p where p.t is null and p.value = c) <> 1
  ) x order by x.r limit 1;
  if found then
    perform meta._fail(format('"%s" %s', coalesce(v_labels ->> v_bad, v_bad), v_problem));
  end if;

  select coalesce(jsonb_object_agg(value, l), '{}') into v_new from (
    select p.value, jsonb_agg(case when p.t is null then jsonb_build_array(meta.utc_text(p.f)) else jsonb_build_array(meta.utc_text(p.f), meta.utc_text(p.t)) end order by p.n) as l
    from jsonb_to_recordset(v_list) as p (n bigint, value text, f timestamptz, t timestamptz) group by p.value
  ) v;
  if v_new = v_was then
    return v_new;
  end if;

  perform set_config('crm.set_dropdown_dates', 'on', true);
  execute format('update crm.%I set row_dropdown_dates = nullif(coalesce(row_dropdown_dates, ''{}'') - $2 || case when $3 = ''{}'' then ''{}'' else jsonb_build_object($2, $3) end, ''{}'') where %I = $1',
    v_code, v_code || '_id') using p_id, v_prop.pc_0002_id, v_new;
  perform set_config('crm.set_dropdown_dates', '', true);
  insert into meta.record_history (object_type_id, record_id, property, old_value, new_value, changed_by, source)
  values (v_code, p_id, v_prop.api_name || '__dates', nullif(v_was, '{}'), nullif(v_new, '{}'), meta.actor(), meta.source());
  -- formulas that read the dates depend on the dropdown
  perform meta._enqueue_calcs(v_code, p_id, array[v_prop.api_name]);
  return v_new;
end $$;

create or replace function meta.utc_text(p_at timestamptz) returns text
language sql stable as $$ select to_char(p_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') $$;

revoke all on function meta.set_dropdown_dates(text, text, text, jsonb) from public;
grant execute on function meta.set_dropdown_dates(text, text, text, jsonb) to pc_api;

-- After a merge: a dropdown the kept record had empty took the other one's
-- value, so it takes its dates too.
create or replace function meta._merge_dropdown_dates(p_code text, p_winner text, p_loser text, p_ids text[]) returns void
language plpgsql as $$
begin
  if coalesce(cardinality(p_ids), 0) = 0 then
    return;
  end if;
  perform set_config('crm.set_dropdown_dates', 'on', true);
  execute format('update crm.%1$I w set row_dropdown_dates = coalesce(w.row_dropdown_dates, ''{}'') || d.dates
    from (select jsonb_object_agg(e.key, e.value) as dates from crm.%1$I l, jsonb_each(l.row_dropdown_dates) e where l.%2$I = $2 and e.key = any ($3)) d
    where w.%2$I = $1 and d.dates is not null', p_code, p_code || '_id') using p_winner, p_loser, p_ids;
  perform set_config('crm.set_dropdown_dates', '', true);
end $$;

-- ---- functions that now know about the dates ---------------------------------

do $do$
declare
  v_patch text[];
  v_def text;
  c_patches constant text[][] := array[
    -- a change of the dates alone is not a change of the record's values
    array['meta.tg_object_after_write()', $x$'row_search_text', v_idcol]$x$, $x$'row_search_text', 'row_dropdown_dates', v_idcol]$x$],
    array['meta.tg_line_accepted_lock()', $x$n.key not in ('updated_at', 'updated_by', 'row_search_text')$x$, $x$n.key not in ('updated_at', 'updated_by', 'row_search_text', 'row_dropdown_dates')$x$],
    -- corrections start nothing
    array['meta.tg_automation_capture()', $x$  where n.object_type_id in ($x$, $x$  where n.property !~ '__dates$' and n.object_type_id in ($x$],
    array['meta.tg_webhook_capture()', $x$  where n.object_type_id in ($x$, $x$  where n.property !~ '__dates$' and n.object_type_id in ($x$],
    -- reading <dropdown>__dates is reading the dropdown
    array['meta.analyze_view_query(text)', $x$'__label$'$x$, $x$'__(label|dates)$'$x$],
    array['meta._analyze_calc(text,text,text)', $x$'__label$'$x$, $x$'__(label|dates)$'$x$],
    array['meta._reporting_select(text)', $x$'__(label|all)$'$x$, $x$'__(label|all|dates)$'$x$],
    -- new objects
    array['meta._create_object_table(text,text,text,text,text,text)', $x$      row_updated_at timestamptz not null default now(),
$x$, $x$      row_updated_at timestamptz not null default now(),
      row_dropdown_dates jsonb,
$x$],
    array['meta._create_object_table(text,text,text,text,text,text)', $x$    format('create trigger after_write after insert$x$, $x$    format('create trigger zz_dropdown_dates before insert or update on crm.%I for each row execute function meta.tg_dropdown_dates()', p_code),
    format('create trigger after_write after insert$x$],
    -- the views
    array['meta._refresh_views(text)', $x$        || format('o%s.label as %I', v_n, v_prop.api_name || '__label');
$x$, $x$        || format('o%s.label as %I', v_n, v_prop.api_name || '__label')
        || meta._dates_column(v_prop.pc_0002_id, v_prop.api_name);
$x$],
    array['meta._refresh_views(text)', $x$          v_prop.api_name, v_prop.pc_0002_id, v_prop.api_name || '__label');
$x$, $x$          v_prop.api_name, v_prop.pc_0002_id, v_prop.api_name || '__label')
        || meta._dates_column(v_prop.pc_0002_id, v_prop.api_name);
$x$],
    -- merges
    array['meta.merge_records(text,text,text)', $x$  v_prev_source text := current_setting('crm.source', true);
$x$, $x$  v_prev_source text := current_setting('crm.source', true);
  v_dates text[];
$x$],
    array['meta.merge_records(text,text,text)', $x$  perform set_config('crm.source', 'merge', true);
$x$, $x$  perform set_config('crm.source', 'merge', true);
  execute format('select array(select p.pc_0002_id from crm.%1$I w, crm.%1$I l, meta.pc_0002 p where w.%2$I = $1 and l.%2$I = $2 and p.object_type_id = %1$L and p.type = ''dropdown''
    and coalesce(to_jsonb(w) -> p.api_name, ''null'') = ''null'' and coalesce(to_jsonb(l) -> p.api_name, ''null'') <> ''null'')', v_code, v_idcol)
    into v_dates using p_winner, p_loser;
$x$],
    array['meta.merge_records(text,text,text)', $x$  if v_name_calc then
    insert into$x$, $x$  perform meta._merge_dropdown_dates(v_code, p_winner, p_loser, v_dates);
  if v_name_calc then
    insert into$x$]
  ];
begin
  foreach v_patch slice 1 in array c_patches loop
    v_def := pg_get_functiondef(v_patch[1]::regprocedure);
    continue when position(v_patch[3] in v_def) > 0;
    if position(v_patch[2] in v_def) = 0 then
      raise exception '0248: % is not as expected', v_patch[1];
    end if;
    execute replace(v_def, v_patch[2], v_patch[3]);
  end loop;
end $do$;

-- The dates column of one dropdown for meta._refresh_views. None for names so
-- long that Postgres would cut it down to the same name as __label.
create or replace function meta._dates_column(p_property_id text, p_api_name text) returns text[]
language sql immutable as $$
  select case when octet_length(p_api_name) <= 56
    then array[format('t.row_dropdown_dates -> %L as %I', p_property_id, p_api_name || '__dates')] else '{}'::text[] end
$$;

-- ---- one row per period, for views -------------------------------------------

create or replace view rls.active_properties as
  select object_type_id, api_name, pc_0002_id from meta.pc_0002 where record_status = 'active';

create or replace function meta._refresh_dropdown_dates_view() returns void
language plpgsql as $$
declare
  v_obj record;
  v_parts text[] := '{}';
begin
  for v_obj in
    select o.object_type_id, o.api_name
    from meta.pc_0001 o
    where o.record_status = 'active' and o.schema_name = 'crm' and o.object_type_id <> 'pc_0005'
      and to_regclass(format('crm.%I', o.object_type_id)) is not null
      and to_regclass(format('view_data.%I', o.api_name)) is not null
    order by o.object_type_id
  loop
    v_parts := v_parts || format(
      'select %1$L::text as object, %2$L::text as object_type_id, t.%3$I as record_id, p.api_name as property, v.key as value,'
      ' (d.period ->> 0)::timestamptz as started_at, (d.period ->> 1)::timestamptz as ended_at, jsonb_array_length(d.period) = 1 as is_current'
      ' from crm.%2$I t join rls.active_properties p on p.object_type_id = %2$L'
      ' cross join lateral jsonb_each(t.row_dropdown_dates -> p.pc_0002_id) v'
      ' cross join lateral jsonb_array_elements(v.value) d (period)'
      ' where t.record_status = ''active'''
      ' and (%2$L || '':'' || p.api_name) <> all (rls.hidden_properties())'
      ' and (%2$L || '':*'') <> all (rls.hidden_properties())',
      v_obj.api_name, v_obj.object_type_id, v_obj.object_type_id || '_id');
  end loop;
  if cardinality(v_parts) = 0 then
    return;
  end if;
  execute 'drop view if exists view_data.dropdown_dates';
  execute 'create view view_data.dropdown_dates as ' || array_to_string(v_parts, ' union all ');
  execute 'alter view view_data.dropdown_dates owner to pc_view_reader';
end $$;

create or replace function meta._tg_property_history_on_object() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  perform meta._refresh_property_history_view();
  perform meta._refresh_dropdown_dates_view();
  return null;
end $$;

-- ---- the records there are ---------------------------------------------------

-- Each value's periods from the history, in one pass over it. meta._first_dates
-- (gone at the end) hands them to the table rewrite below: rewriting each
-- table once is quicker than updating every row, and leaves no dead rows.
--
-- The old version of the CRM may still be running: nothing may change a record
-- between reading the history and the triggers that keep the dates from here on.
do $do$
begin
  execute (select 'lock table ' || string_agg(format('crm.%I', o.object_type_id), ', ' order by o.object_type_id) || ' in access exclusive mode'
    from meta.pc_0001 o where o.schema_name = 'crm' and o.object_type_id <> 'pc_0005' and to_regclass(format('crm.%I', o.object_type_id)) is not null);
end $do$;

set local work_mem = '64MB';

create unlogged table meta._dd_periods as
with changes as (
  select h.object_type_id, h.record_id, p.pc_0002_id as property_id, c.value, c.added, h.changed_at, h.id
  from meta.record_history h
  join meta.pc_0002 p on p.object_type_id = h.object_type_id and p.api_name = h.property and p.type = 'dropdown'
  cross join lateral (
    select case when jsonb_typeof(h.old_value) = 'array' then h.old_value else '[]' end as was,
           case when jsonb_typeof(h.new_value) = 'array' then h.new_value else '[]' end as now_is
  ) a
  cross join lateral (
    select distinct x as value, true as added from jsonb_array_elements_text(a.now_is) x where not a.was ? x
    union all
    select distinct x, false from jsonb_array_elements_text(a.was) x where not a.now_is ? x
  ) c
), near as (
  select *, lead(changed_at) over w as next_at, lag(added) over w as after_add
  from changes window w as (partition by object_type_id, record_id, property_id, value order by changed_at, id)
)
select object_type_id, record_id, property_id, value,
  case when added then changed_at end as f, case when added then next_at else changed_at end as t,
  added and next_at is null as open
from near where added or after_add is not true;
create index on meta._dd_periods (object_type_id, property_id, record_id) where open;
analyze meta._dd_periods;

-- Where the history and the record differ, the record is right: a value it has
-- that no history started (from null), and one it no longer has that no
-- history ended (it ended by the record's last change).
do $do$
declare
  v record;
begin
  for v in
    select p.object_type_id, p.api_name, p.pc_0002_id from meta.pc_0002 p join meta.pc_0001 o using (object_type_id)
    where p.type = 'dropdown' and o.schema_name = 'crm' and o.object_type_id <> 'pc_0005'
      and to_regclass(format('crm.%I', p.object_type_id)) is not null
  loop
    execute format($q$
      with now_is as (select t.%2$I as id, x as value from crm.%1$I t cross join lateral unnest(t.%3$I) x where t.record_status <> 'deleted'),
      kept as (
        update meta._dd_periods d set t = r.row_updated_at, open = false
        from crm.%1$I r
        where d.object_type_id = %1$L and d.property_id = %4$L and d.open and r.%2$I = d.record_id
          and not coalesce(d.value = any (r.%3$I), false)
      )
      insert into meta._dd_periods (object_type_id, record_id, property_id, value, f, t, open)
      select distinct %1$L, n.id, %4$L, n.value, null::timestamptz, null::timestamptz, true from now_is n
      where not exists (select 1 from meta._dd_periods d where d.object_type_id = %1$L and d.property_id = %4$L and d.open and d.record_id = n.id and d.value = n.value)
    $q$, v.object_type_id, v.object_type_id || '_id', v.api_name, v.pc_0002_id);
  end loop;
end $do$;

create unlogged table meta._dd_dates as
select object_type_id, record_id, jsonb_object_agg(property_id, dates) as dates from (
  select object_type_id, record_id, property_id, jsonb_object_agg(value, periods) as dates from (
    select object_type_id, record_id, property_id, value,
      jsonb_agg(case when open then jsonb_build_array(meta.utc_text(f)) else jsonb_build_array(meta.utc_text(f), meta.utc_text(t)) end order by coalesce(f, t) nulls last) as periods
    from meta._dd_periods group by 1, 2, 3, 4
  ) v group by 1, 2, 3
) p group by 1, 2;
create unique index on meta._dd_dates (object_type_id, record_id);
analyze meta._dd_dates;

create or replace function meta._first_dates(p_code text, p_id text, p_status text) returns jsonb
language plpgsql stable as $$
begin
  if p_status = 'deleted' then return null; end if;
  return (select d.dates from meta._dd_dates d where d.object_type_id = p_code and d.record_id = p_id);
end $$;

do $do$
declare
  v_code text;
begin
  for v_code in
    select o.object_type_id from meta.pc_0001 o
    where o.schema_name = 'crm' and o.object_type_id <> 'pc_0005' and to_regclass(format('crm.%I', o.object_type_id)) is not null
    order by 1
  loop
    execute format('alter table crm.%I add column if not exists row_dropdown_dates jsonb', v_code);
    if exists (select 1 from meta._dd_dates where object_type_id = v_code) then
      execute format('alter table crm.%1$I alter column row_dropdown_dates type jsonb using meta._first_dates(%1$L, %2$I, record_status)', v_code, v_code || '_id');
      execute format('analyze crm.%I', v_code);
    end if;
    execute format('drop trigger if exists zz_dropdown_dates on crm.%I', v_code);
    execute format('create trigger zz_dropdown_dates before insert or update on crm.%I for each row execute function meta.tg_dropdown_dates()', v_code);
  end loop;
  -- only the views meta._refresh_views makes (not associations), as in 0241
  for v_code in
    select o.object_type_id from meta.pc_0001 o
    where o.record_status = 'active' and o.schema_name = 'crm' and o.object_type_id <> 'pc_0005'
      and to_regclass(format('crm.%I', o.object_type_id)) is not null
    order by 1
  loop
    perform meta._refresh_views(v_code);
  end loop;
  perform meta._refresh_dropdown_dates_view();
end $do$;

drop function meta._first_dates(text, text, text);
drop table meta._dd_periods, meta._dd_dates;
reset work_mem;

-- ---- who may correct them ----------------------------------------------------

alter table auth.roles drop constraint roles_permissions_check;
alter table auth.roles add constraint roles_permissions_check check (
  permissions <@ array['api_keys', 'integrations', 'users', 'roles', 'import', 'export', 'properties', 'security_log', 'owner_rotations', 'views', 'dropdown_dates']
);

-- ---- Prospecting -------------------------------------------------------------

-- Its boxes (leads qualified, new customers) read each contact's own dates
-- instead of all stage history: the same numbers from one pass over contacts.
-- Only where the query is the one the CRM came with.
do $do$
declare
  c_old constant text := $x$with e as (select h.record_id, h.new_text as stage, min(timezone(:tz, h.changed_at))::date as d from property_history h where h.object = 'contacts' and h.property = 'lifecycle_stage' and h.new_text in (:qual, :won) and (:mode = 'all' or (:mode = 'auto' and not exists (select 1 from contacts m where m.owner = :me and m.lifecycle_stage is not null)) or h.record_id in (select ct.pc_0010_id from contacts ct where (:mode in ('mine', 'auto') and ct.owner = :me) or (:mode = 'id' and ct.owner = :oid) or (:mode = 'none' and ct.owner is null))) group by 1, 2) select count(*) filter (where stage = :qual and d >= :y0::date and d < :mnext::date) as qual_year, count(*) filter (where stage = :qual and d >= :mlast::date and d < :mthis::date) as qual_last, count(*) filter (where stage = :qual and d >= :mthis::date and d < :mnext::date) as qual_this, count(*) filter (where stage = :won and d >= :y0::date and d < :mnext::date) as won_year, count(*) filter (where stage = :won and d >= :mlast::date and d < :mthis::date) as won_last, count(*) filter (where stage = :won and d >= :mthis::date and d < :mnext::date) as won_this from e$x$;
  c_new constant text := $x$with e as (select timezone(:tz, (ct.lifecycle_stage__dates -> :qual -> 0 ->> 0)::timestamptz)::date as q, timezone(:tz, (ct.lifecycle_stage__dates -> :won -> 0 ->> 0)::timestamptz)::date as w from contacts ct where :mode = 'all' or (:mode in ('mine', 'auto') and ct.owner = :me) or (:mode = 'id' and ct.owner = :oid) or (:mode = 'none' and ct.owner is null) or (:mode = 'auto' and not exists (select 1 from contacts m where m.owner = :me and m.lifecycle_stage is not null))) select count(*) filter (where q >= :y0::date and q < :mnext::date) as qual_year, count(*) filter (where q >= :mlast::date and q < :mthis::date) as qual_last, count(*) filter (where q >= :mthis::date and q < :mnext::date) as qual_this, count(*) filter (where w >= :y0::date and w < :mnext::date) as won_year, count(*) filter (where w >= :mlast::date and w < :mthis::date) as won_last, count(*) filter (where w >= :mthis::date and w < :mnext::date) as won_this from e$x$;
begin
  update crm.pc_0055 set
    queries = case when queries::jsonb -> 'metrics' ->> 'sql' = c_old
      then jsonb_pretty(jsonb_set(queries::jsonb, '{metrics,sql}', to_jsonb(c_new))) else queries end,
    draft_queries = case when draft_queries::jsonb -> 'metrics' ->> 'sql' = c_old
      then jsonb_pretty(jsonb_set(draft_queries::jsonb, '{metrics,sql}', to_jsonb(c_new))) else draft_queries end
  where slug = 'prospecting-lead-stages' and created_by = 'system:migration'
    and c_old in (queries::jsonb -> 'metrics' ->> 'sql', draft_queries::jsonb -> 'metrics' ->> 'sql');
end $do$;
