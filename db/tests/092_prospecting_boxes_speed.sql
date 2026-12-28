-- Migration 0249: Prospecting's boxes count by date first, with the right
-- numbers, zeros without any contact, and a changed view left alone. Rolled back.
\set ON_ERROR_STOP 1
begin;
do $t$
declare
  v_sql text; v_q text; v_id text; v_got text; v_u text; v_k text; v_v text;
begin
  perform set_config('crm.actor', 'test', true);
  select queries::jsonb -> 'metrics' ->> 'sql' into v_sql from crm.pc_0055 where slug = 'prospecting-lead-stages' and created_by = 'system:migration';
  if v_sql !~ 'group by 1, 2' or v_sql !~ 'sum\(n\)' then raise exception 'the boxes do not count by date first'; end if;
  perform meta.analyze_view_query(regexp_replace(v_sql, '([^:]):[a-z]\w*', '\1(null::text)', 'g'));
  insert into crm.pc_0000 (name) values ('Boxes') returning pc_0000_id into v_u;
  v_q := v_sql;
  for v_k, v_v in select * from (values ('mnext', '2026-04-01'), ('mlast', '2026-02-01'), ('mthis', '2026-03-01'), ('mode', 'mine'), ('qual', 'sql'), ('won', 'customer'),
    ('oid', ''), ('tz', 'America/Toronto'), ('y0', '2026-01-01'), ('me', v_u)) x (k, v) loop
    v_q := regexp_replace(v_q, '([^:]):' || v_k || '\M', '\1' || quote_literal(v_v) || '::text', 'g');
  end loop;
  v_q := format('select concat_ws('','', qual_year, qual_last, qual_this, won_year, won_last, won_this) from (%s) q', v_q);
  perform set_config('search_path', 'view_data, pg_catalog, public', true), set_config('pcrm.access', 'all', true), set_config('pcrm.rule_ids', '{}', true),
    set_config('pcrm.owner_ids', '{}', true), set_config('pcrm.all_objects', '{}', true);
  execute v_q into v_got;
  if v_got <> '0,0,0,0,0,0' then raise exception 'without contacts: %', v_got; end if;

  -- qualified on February 28 in Toronto (March 1 in UTC), customer in March
  insert into crm.pc_0010 (name, owner, lifecycle_stage) values ('B1', array[v_u], '{customer}') returning pc_0010_id into v_id;
  perform meta.set_dropdown_dates('contacts', v_id, 'lifecycle_stage', '[{"value": "sql", "from": "2026-03-01T02:00:00Z"}, {"value": "customer", "from": "2026-03-10T12:00:00Z"}]');
  -- qualified in January and again in March: the first time counts
  insert into crm.pc_0010 (name, owner, lifecycle_stage) values ('B2', array[v_u], '{sql}') returning pc_0010_id into v_id;
  perform meta.set_dropdown_dates('contacts', v_id, 'lifecycle_stage', '[{"value": "sql", "from": "2026-01-10T12:00:00Z"}, {"value": "lead", "from": "2026-02-10T12:00:00Z"}, {"value": "sql", "from": "2026-03-05T12:00:00Z"}]');
  -- another owner's, and one whose date is not known
  insert into crm.pc_0010 (name, lifecycle_stage) values ('B3', '{sql}') returning pc_0010_id into v_id;
  insert into crm.pc_0010 (name, owner, lifecycle_stage) values ('B4', array[v_u], '{sql}') returning pc_0010_id into v_id;
  perform meta.set_dropdown_dates('contacts', v_id, 'lifecycle_stage', '[{"value": "sql", "from": null}]');
  execute v_q into v_got;
  if v_got <> '2,1,0,1,0,1' then raise exception 'the boxes: %', v_got; end if;
  raise notice 'ok prospecting boxes speed';
end $t$;

update crm.pc_0055 set queries = '{"metrics": {"sql": "select 1", "params": {}}}' where slug = 'prospecting-lead-stages';
\ir ../migrations/0249_prospecting_boxes_speed.sql
do $t$ begin
  if (select queries::jsonb -> 'metrics' ->> 'sql' from crm.pc_0055 where slug = 'prospecting-lead-stages') <> 'select 1' then raise exception 'a changed view was touched'; end if;
end $t$;
rollback;
