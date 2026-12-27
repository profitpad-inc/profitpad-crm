-- Migration 0248: every dropdown keeps the dates its values were set, filled
-- from the history, kept by every write, corrected by meta.set_dropdown_dates,
-- and shown to views and formulas. Rolled back.
\set ON_ERROR_STOP 1
begin;
create function meta._dd_refused(p_sql text, p_like text) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'not refused: %', p_sql;
exception when others then
  if sqlerrm like 'not refused%' or sqlerrm not like p_like then raise; end if;
end $$;

do $t$
declare
  v_id text; v_b text; v_won text; v_u text; v_u2 text; v_code text; v_rec text; v_calc text;
  v_ls text := (select pc_0002_id from meta.pc_0002 where object_type_id = 'pc_0010' and api_name = 'lifecycle_stage');
  v_d jsonb; v_n int; v_h int;
  v_now text := meta.utc_text(now());
begin
  perform set_config('crm.actor', 'test', true);

  -- kept by every write
  insert into crm.pc_0010 (name, lifecycle_stage) values ('Dates A', '{lead}') returning pc_0010_id into v_id;
  update crm.pc_0010 set lifecycle_stage = '{sql}' where pc_0010_id = v_id;
  select lifecycle_stage__dates into v_d from crm.contacts where pc_0010_id = v_id;
  if v_d is distinct from jsonb_build_object('lead', jsonb_build_array(jsonb_build_array(v_now, v_now)), 'sql', jsonb_build_array(jsonb_build_array(v_now))) then raise exception 'dates after two writes: %', v_d; end if;
  update crm.pc_0010 set name = 'Dates A2' where pc_0010_id = v_id;
  if (select lifecycle_stage__dates from crm.contacts where pc_0010_id = v_id) <> v_d then raise exception 'another edit changed the dates'; end if;
  update crm.pc_0010 set row_dropdown_dates = '{}' where pc_0010_id = v_id;
  if (select lifecycle_stage__dates from crm.contacts where pc_0010_id = v_id) is distinct from v_d then raise exception 'the dates were written directly'; end if;
  if exists (select 1 from meta.record_history where record_id = v_id and property like '%dates%') then raise exception 'the dates are in the history'; end if;
  if has_column_privilege('pc_api', 'crm.pc_0010', 'row_dropdown_dates', 'UPDATE') then raise exception 'the API may write the dates itself'; end if;

  -- corrected: in any order, each ends when the next starts
  select count(*) into v_h from meta.record_history where record_id = v_id;
  v_d := meta.set_dropdown_dates('contacts', v_id, 'lifecycle_stage',
    '[{"value": "sql", "from": "2026-03-10T09:00:00-05:00"}, {"value": "lead", "from": "2026-01-05T10:00:00Z"}]');
  if v_d <> '{"lead": [["2026-01-05T10:00:00Z", "2026-03-10T14:00:00Z"]], "sql": [["2026-03-10T14:00:00Z"]]}' then raise exception 'corrected: %', v_d; end if;
  if (select count(*) from meta.record_history where record_id = v_id) <> v_h + 1
    or not exists (select 1 from meta.record_history where record_id = v_id and property = 'lifecycle_stage__dates' and new_value = v_d and changed_by = 'test') then
    raise exception 'the correction is not in the history, once';
  end if;
  perform meta.set_dropdown_dates('contacts', v_id, 'lifecycle_stage', '[{"value": "lead", "from": "2026-01-05T10:00:00Z"}, {"value": "sql", "from": "2026-03-10T14:00:00Z"}]');
  if (select count(*) from meta.record_history where record_id = v_id) <> v_h + 1 then raise exception 'saving the same dates wrote history'; end if;
  -- the next change carries on from the corrected dates
  update crm.pc_0010 set lifecycle_stage = '{customer}' where pc_0010_id = v_id;
  if (select lifecycle_stage__dates from crm.contacts where pc_0010_id = v_id)
    <> jsonb_build_object('lead', '[["2026-01-05T10:00:00Z", "2026-03-10T14:00:00Z"]]'::jsonb, 'sql', jsonb_build_array(jsonb_build_array('2026-03-10T14:00:00Z', v_now)), 'customer', jsonb_build_array(jsonb_build_array(v_now))) then
    raise exception 'a change after a correction';
  end if;
  perform meta._dd_refused(format('select meta.set_dropdown_dates(''contacts'', %L, ''lifecycle_stage'', %L)', v_id, x.p), x.e) from (values
    ('[{"value": "sql", "from": "2026-01-01"}]', '%needs an end date%'),
    ('[]', '%what the record has now%'),
    ('[{"value": "customer", "from": "2999-01-01"}]', '%future%'),
    ('[{"value": "customer", "from": "soon"}]', '%not valid%'),
    ('[{"value": "nope", "from": "2026-01-01"}]', '%not a choice%'),
    ('[{"value": "lead", "from": "2026-02-01", "to": "2026-01-01"}, {"value": "customer", "from": "2026-03-01"}]', '%ends before%'),
    ('[{"value": "lead", "from": "2026-01-01", "to": "2026-04-01"}, {"value": "customer", "from": "2026-03-01"}]', '%overlaps%'),
    ('{"value": "lead"}', '%must be a list%')) x (p, e);
  perform meta._dd_refused(format('select meta.set_dropdown_dates(''contacts'', %L, ''name'', ''[]'')', v_id), '%not a dropdown%');

  -- one row per period, only what the viewer may see
  set local role pc_view_reader;
  perform set_config('pcrm.access', 'all', true), set_config('pcrm.owner_ids', '{}', true), set_config('pcrm.rule_ids', '{}', true),
    set_config('pcrm.all_objects', '{}', true), set_config('pcrm.hidden_properties', '{}', true);
  select count(*) into v_n from view_data.dropdown_dates where object = 'contacts' and record_id = v_id and property = 'lifecycle_stage';
  if v_n <> 3 then raise exception '% periods', v_n; end if;
  if (select value from view_data.dropdown_dates where object = 'contacts' and record_id = v_id and property = 'lifecycle_stage' and is_current) <> 'customer' then raise exception 'the current period'; end if;
  perform set_config('pcrm.hidden_properties', '{"pc_0010:lifecycle_stage"}', true);
  select count(*) into v_n from view_data.dropdown_dates where record_id = v_id and property = 'lifecycle_stage';
  if v_n <> 0 then raise exception 'dates of a hidden dropdown'; end if;
  perform set_config('pcrm.hidden_properties', '{}', true), set_config('pcrm.access', 'restricted', true);
  select count(*) into v_n from view_data.dropdown_dates where record_id = v_id;
  if v_n <> 0 then raise exception 'dates of a record the viewer cannot read'; end if;
  reset role;
  if not (meta.analyze_view_query('select lifecycle_stage__dates as d from contacts') -> 'columns') @> '[{"object": "pc_0010", "column": "lifecycle_stage"}]' then
    raise exception 'reading the dates does not count as reading the dropdown';
  end if;

  -- a formula may read them, and follows a correction
  v_calc := meta.create_property('contacts', 'became_customer', 'Became customer', 'calculation', '{}', null, '[]',
    '(r.lifecycle_stage__dates -> ''customer'' -> 0 ->> 0)::timestamptz', 'datetime');
  if not exists (select 1 from meta.calc_dependencies where property_id = v_calc and rel_object = 'pc_0010' and column_name = 'lifecycle_stage') then raise exception 'the formula does not follow the dropdown'; end if;
  delete from meta.calc_queue;
  perform meta.set_dropdown_dates('contacts', v_id, 'lifecycle_stage', '[{"value": "customer", "from": "2026-04-01T00:00:00Z"}]');
  if not exists (select 1 from meta.calc_queue where record_id = v_id) then raise exception 'a correction does not work the formula out again'; end if;
  perform meta.process_calc_queue(100);
  if (select became_customer from crm.pc_0010 where pc_0010_id = v_id) is distinct from '2026-04-01T00:00:00Z'::timestamptz then raise exception 'the formula'; end if;

  -- several values: each has its own periods. A new object keeps dates too
  v_code := meta.create_object('dd_things', 'DD thing', 'DD things');
  perform meta.create_property('dd_things', 'tags', 'Tags', 'dropdown', '{}', null, '[{"api_value": "a", "label": "A"}, {"api_value": "b", "label": "B"}]');
  execute format('insert into crm.%I (name, tags) values (''x'', ''{a,b}'') returning %I', v_code, v_code || '_id') into v_rec;
  execute format('update crm.%I set tags = ''{b}''', v_code);
  execute 'select tags__dates from crm.dd_things' into v_d;
  if v_d <> jsonb_build_object('a', jsonb_build_array(jsonb_build_array(v_now, v_now)), 'b', jsonb_build_array(jsonb_build_array(v_now))) then raise exception 'several values: %', v_d; end if;
  perform meta.set_dropdown_dates('dd_things', v_rec, 'tags', '[{"value": "a", "from": "2026-01-01T00:00:00Z", "to": "2026-05-01T00:00:00Z"}, {"value": "b", "from": "2026-02-01T00:00:00Z"}]');
  if not exists (select 1 from view_data.dropdown_dates where object = 'dd_things' and value = 'a' and ended_at = '2026-05-01T00:00:00Z') then raise exception 'a new object in the periods'; end if;

  -- a write kept out of the history has no known start
  perform set_config('crm.skip_history', 'on', true);
  insert into crm.pc_0010 (name, lifecycle_stage) values ('Dates B', '{lead}') returning pc_0010_id into v_b;
  perform set_config('crm.skip_history', '', true);
  if (select lifecycle_stage__dates from crm.contacts where pc_0010_id = v_b) <> '{"lead": [[null]]}' then raise exception 'an unknown start'; end if;

  -- a merge brings the dates of what it fills in, and only those
  insert into crm.pc_0010 (name) values ('Dates C') returning pc_0010_id into v_won;
  perform meta.merge_records('contacts', v_won, v_id);
  if (select lifecycle_stage__dates from crm.contacts where pc_0010_id = v_won) is distinct from '{"customer": [["2026-04-01T00:00:00Z"]]}' then raise exception 'a merge lost the dates'; end if;
  insert into crm.pc_0010 (name, lifecycle_stage) values ('Dates D', '{sql}') returning pc_0010_id into v_id;
  perform meta.merge_records('contacts', v_won, v_id);
  if (select lifecycle_stage__dates from crm.contacts where pc_0010_id = v_won) ? 'sql' then raise exception 'a merge replaced the dates'; end if;

  perform meta.delete_record('contacts', v_won);
  if (select row_dropdown_dates from crm.pc_0010 where pc_0010_id = v_won) is not null then raise exception 'a deleted record kept its dates'; end if;

  update auth.roles set permissions = array_append(permissions, 'dropdown_dates') where id = (select min(id) from auth.roles);
  raise notice 'ok dropdown dates';
end $t$;

-- corrections start no automation and no webhook
do $t$ begin
  if pg_get_functiondef('meta.tg_automation_capture()'::regprocedure) !~ '__dates' or pg_get_functiondef('meta.tg_webhook_capture()'::regprocedure) !~ '__dates' then
    raise exception 'corrections reach automations or webhooks';
  end if;
end $t$;

-- ---- filled from the history when the CRM is updated ----
create table meta._dd_case (id text, want jsonb);
do $t$
declare v_id text;
begin
  -- lead, sql, back to lead, customer
  insert into crm.pc_0010 (name, lifecycle_stage) values ('Fill 1', '{customer}') returning pc_0010_id into v_id;
  delete from meta.record_history where record_id = v_id and property = 'lifecycle_stage';
  insert into meta.record_history (object_type_id, record_id, property, old_value, new_value, changed_at) values
    ('pc_0010', v_id, 'lifecycle_stage', null, '["lead"]', '2026-01-01Z'), ('pc_0010', v_id, 'lifecycle_stage', '["lead"]', '["sql"]', '2026-02-01Z'),
    ('pc_0010', v_id, 'lifecycle_stage', '["sql"]', '["lead"]', '2026-03-01Z'), ('pc_0010', v_id, 'lifecycle_stage', '["lead"]', '["customer"]', '2026-04-01Z');
  insert into meta._dd_case values (v_id, '{"lead": [["2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z"], ["2026-03-01T00:00:00Z", "2026-04-01T00:00:00Z"]], "sql": [["2026-02-01T00:00:00Z", "2026-03-01T00:00:00Z"]], "customer": [["2026-04-01T00:00:00Z"]]}');
  -- no history at all, and a history that starts in the middle
  insert into crm.pc_0010 (name, lifecycle_stage) values ('Fill 2', '{lead}') returning pc_0010_id into v_id;
  delete from meta.record_history where record_id = v_id;
  insert into meta._dd_case values (v_id, '{"lead": [[null]]}');
  insert into crm.pc_0010 (name, lifecycle_stage) values ('Fill 3', '{sql}') returning pc_0010_id into v_id;
  delete from meta.record_history where record_id = v_id;
  insert into meta.record_history (object_type_id, record_id, property, old_value, new_value, changed_at) values
    ('pc_0010', v_id, 'lifecycle_stage', '["lead"]', '["sql"]', '2026-02-01Z');
  insert into meta._dd_case values (v_id, '{"lead": [[null, "2026-02-01T00:00:00Z"]], "sql": [["2026-02-01T00:00:00Z"]]}');
  -- emptied without history: it ended by the last change
  insert into crm.pc_0010 (name) values ('Fill 4') returning pc_0010_id into v_id;
  insert into meta.record_history (object_type_id, record_id, property, new_value, changed_at) values ('pc_0010', v_id, 'lifecycle_stage', '["lead"]', '2026-02-01Z');
  insert into meta._dd_case values (v_id, jsonb_build_object('lead', jsonb_build_array(jsonb_build_array('2026-02-01T00:00:00Z', meta.utc_text(now())))));
end $t$;
do $t$
declare v_t regclass;
begin
  for v_t in select attrelid from pg_attribute a join pg_class c on c.oid = a.attrelid where attname = 'row_dropdown_dates' and relkind = 'r' loop
    execute format('alter table %s drop column row_dropdown_dates cascade', v_t);
  end loop;
end $t$;
\ir ../migrations/0248_dropdown_dates.sql
do $t$
declare v record;
begin
  for v in select c.lifecycle_stage__dates as got, d.want, c.name, c.updated_at from meta._dd_case d join crm.contacts c on c.pc_0010_id = d.id loop
    if v.got is distinct from v.want then raise exception '%: % instead of %', v.name, v.got, v.want; end if;
  end loop;
  if (select count(*) from meta._dd_case) <> 4 then raise exception 'cases missing'; end if;
  if to_regclass('meta._dd_dates') is not null or to_regproc('meta._first_dates') is not null then raise exception 'the update left its own tables'; end if;
  if exists (select 1 from crm.pc_0055 where slug = 'prospecting-lead-stages' and created_by = 'system:migration' and queries::jsonb -> 'metrics' ->> 'sql' !~ 'lifecycle_stage__dates') then
    raise exception 'Prospecting still reads the history for its boxes';
  end if;
  raise notice 'ok dropdown dates filled';
end $t$;
rollback;
