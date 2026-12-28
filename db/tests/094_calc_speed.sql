-- Calculation speed (0251): plans kept per calculation never run a stale
-- formula, a save works out its own records and nobody else's, only formulas
-- that are understood leave notes out, and queueing whole objects after a
-- bulk load ends with the same values. Rolled back.
\set ON_ERROR_STOP 1
begin;

create function meta._test_settle() returns void language plpgsql as $$
begin
  for i in 1..200 loop
    while meta.process_calc_queue(1000) > 0 loop end loop;
    exit when meta.advance_calc_chains(100) is null;
  end loop;
end $$;

do $t$
declare
  v_ct text;
  v_ct2 text;
  v_co text;
  v_co2 text;
  v_deal text;
  v_line text;
  v_prop text;
  v_fn text;
  v_oid oid;
  v_before text;
  v_r record;
  v_n integer;
  c_assoc constant text := '(select count(*) from crm.associations_both a where a.object_type_id = ''pc_0011'' and a.record_id = r.pc_0011_id and a.other_object_type_id = ''pc_0012'')';
begin
  perform set_config('crm.actor', 'test', true);
  delete from meta.calc_chain_notes;
  delete from meta.calc_queue;

  -- ---- plans ----
  perform meta.create_property('contacts', 'shout', 'Shout', 'calculation', p_calc_sql => 'upper(r.first_name)', p_calc_output_type => 'text');
  select pc_0002_id into v_prop from meta.pc_0002 where object_type_id = 'pc_0010' and api_name = 'shout';
  v_fn := replace('_calc_run_' || v_prop || '_', '_', '\_') || '%';
  insert into crm.pc_0010 (first_name) values ('ann') returning pc_0010_id into v_ct;
  perform meta._test_settle();
  if (select shout from crm.pc_0010 where pc_0010_id = v_ct) <> 'ANN' then raise exception 'calculated through its function'; end if;
  select oid into v_oid from pg_proc where proname like v_fn;
  if v_oid is null then raise exception 'the calculation has its function'; end if;
  if has_function_privilege('pc_api', v_oid, 'execute') then raise exception 'the API may not run it by itself'; end if;
  update crm.pc_0010 set first_name = 'bea' where pc_0010_id = v_ct;
  perform meta._test_settle();
  if (select oid from pg_proc where proname like v_fn) is distinct from v_oid then raise exception 'the function is kept while nothing changes'; end if;
  -- the formula changes
  perform meta.update_calculation('contacts', 'shout', 'lower(r.first_name) || ''!''');
  perform meta._test_settle();
  if (select shout from crm.pc_0010 where pc_0010_id = v_ct) <> 'bea!' then raise exception 'follows a changed formula'; end if;
  if (select count(*) from pg_proc where proname like v_fn) <> 1 or exists (select 1 from pg_proc where oid = v_oid) then raise exception 'one function for each calculation'; end if;
  -- the type of its result changes
  perform meta.update_calculation('contacts', 'shout', 'char_length(r.first_name)', 'number');
  perform meta._test_settle();
  if (select shout from crm.pc_0010 where pc_0010_id = v_ct) <> 3 then raise exception 'follows a changed type'; end if;
  -- a column it reads changes type under it: Postgres renews the plan
  perform meta.create_property('contacts', 'note_a', 'Note A', 'text');
  perform meta.create_property('contacts', 'found', 'Found', 'calculation', p_calc_sql => 'r.note_a', p_calc_output_type => 'text');
  update crm.pc_0010 set note_a = 'x' where pc_0010_id = v_ct;
  perform meta._test_settle();
  if (select c."found" from crm.pc_0010 c where c.pc_0010_id = v_ct) <> 'x' then raise exception 'a property named like a PL/pgSQL variable'; end if;
  -- a formula that fails keeps its last value and its error; others go on
  perform meta.update_calculation('contacts', 'shout', '10 / nullif(char_length(r.first_name), 0)', 'number');
  perform meta._test_settle();
  v_before := (select shout::text from crm.pc_0010 where pc_0010_id = v_ct);
  update meta.pc_0002 set calc_sql = '10 / (char_length(r.first_name) - 4)' where pc_0002_id = v_prop;
  update crm.pc_0010 set first_name = 'dora' where pc_0010_id = v_ct;
  perform meta._test_settle();
  if (select calc_last_error from meta.pc_0002 where pc_0002_id = v_prop) is distinct from 'division by zero' then
    raise exception 'error kept as before: %', (select calc_last_error from meta.pc_0002 where pc_0002_id = v_prop);
  end if;
  if (select shout::text from crm.pc_0010 where pc_0010_id = v_ct) is distinct from v_before then raise exception 'the last value stays'; end if;
  if (select name from crm.pc_0010 where pc_0010_id = v_ct) <> 'dora' then raise exception 'the other calculations go on'; end if;
  update crm.pc_0010 set first_name = 'eleanor' where pc_0010_id = v_ct;
  perform meta._test_settle();
  if (select calc_last_error from meta.pc_0002 where pc_0002_id = v_prop) is not null then raise exception 'the error goes once it works'; end if;
  -- one that cannot be read at all says the same as before
  update meta.pc_0002 set calc_sql = 'r.no_such_column' where pc_0002_id = v_prop;
  update crm.pc_0010 set first_name = 'fay' where pc_0010_id = v_ct;
  perform meta._test_settle();
  if (select calc_last_error from meta.pc_0002 where pc_0002_id = v_prop) !~ '^column r.no_such_column does not exist' then raise exception 'unreadable formula: %', (select calc_last_error from meta.pc_0002 where pc_0002_id = v_prop); end if;
  -- archived: no longer run, and its function goes when the next one is made
  update meta.pc_0002 set record_status = 'archived' where pc_0002_id = v_prop;
  perform meta.create_property('contacts', 'shout2', 'Shout 2', 'calculation', p_calc_sql => 'upper(r.last_name)', p_calc_output_type => 'text');
  update crm.pc_0010 set last_name = 'gray' where pc_0010_id = v_ct;
  perform meta._test_settle();
  if exists (select 1 from pg_proc where proname like v_fn) then raise exception 'functions of archived calculations are removed'; end if;

  -- ---- what is known of a formula ----
  if not (select own_record from meta.calc_reach c join meta.pc_0002 p on p.pc_0002_id = c.property_id where p.object_type_id = 'pc_0010' and p.api_name = 'name') then raise exception 'contact names read their own record'; end if;
  if exists (select 1 from meta._calc_reach('pc_0010', '(select r.first_name)') where own_record) then raise exception 'a query is not analysed'; end if;
  create function public._test_reads(text) returns text language sql stable as 'select max(name) from crm.pc_0011';
  if exists (select 1 from meta._calc_reach('pc_0010', 'public._test_reads (r.first_name)') where own_record) then raise exception 'a function that might read is not analysed'; end if;
  if (select near_pairs from meta._calc_reach('pc_0011', c_assoc)) is not null then raise exception 'other association formulas depend on every association'; end if;

  -- ---- notes ----
  delete from meta.calc_chain_notes;
  insert into crm.pc_0010 (first_name) values ('hal') returning pc_0010_id into v_ct2;
  insert into crm.pc_0011 (name) values ('Reach Co') returning pc_0011_id into v_co;
  insert into crm.pc_0011 (name) values ('Other Co') returning pc_0011_id into v_co2;
  insert into crm.pc_0012 (name, amount) values ('Reach deal', 5) returning pc_0012_id into v_deal;
  if exists (select 1 from meta.calc_chain_notes) then raise exception 'own-record calculations leave no note'; end if;
  perform meta._test_settle();
  if exists (select 1 from meta.calc_dependencies d join meta.calc_reach c on c.property_id = d.property_id where d.rel_object = 'pc_0005' and c.near_pairs is null) then
    raise notice 'skipped: this CRM comes with association calculations that are not analysed';
  else
    perform meta.associate('deals', v_deal, 'contacts', v_ct2);
    if exists (select 1 from meta.calc_chain_notes) or exists (select 1 from meta.calc_queue) then raise exception 'deal to contact matters to no survey calculation'; end if;
    perform meta.associate('contacts', v_ct2, 'companies', v_co);
    if not exists (select 1 from meta.calc_queue where object_type_id = 'pc_0011' and record_id = v_co) then raise exception 'the company is queued'; end if;
    if exists (select 1 from meta.calc_chain_notes) then raise exception 'contact to company matters to that company only'; end if;
  end if;
  perform meta.create_property('companies', 'deal_count', 'Deals', 'calculation', p_calc_sql => c_assoc, p_calc_output_type => 'number');
  perform meta.associate('deals', v_deal, 'companies', v_co);
  if not exists (select 1 from meta.calc_chain_notes where record_id = v_deal and 'pc_0011' = any (target_types)) then raise exception 'a formula nobody analysed gets its notes'; end if;
  perform meta._test_settle();
  if (select deal_count from crm.pc_0011 where pc_0011_id = v_co) <> 1 then raise exception 'deal counted'; end if;

  -- ---- a save's own records ----
  delete from meta.calc_queue;
  update crm.pc_0010 set first_name = 'ida' where pc_0010_id = v_ct;
  update crm.pc_0010 set first_name = 'jan' where pc_0010_id = v_ct2;
  select * into v_r from meta.process_saved_calcs(array['pc_0010'], array[v_ct2]);
  if v_r.done <> 1 or v_r.waiting <> 0 then raise exception 'one record worked out, got %', v_r; end if;
  if (select name from crm.pc_0010 where pc_0010_id = v_ct2) <> 'jan' then raise exception 'the saved record has its new name'; end if;
  if not exists (select 1 from meta.calc_queue where record_id = v_ct) then raise exception 'somebody else''s record stays in the queue'; end if;
  if current_setting('crm.actor', true) <> 'test' then raise exception 'actor put back'; end if;
  -- also when it only waited at priority 2, and with the neighbour that reads it
  perform meta._test_settle();
  perform meta.create_property('companies', 'deal_sum', 'Deal sum', 'calculation',
    p_calc_sql => '(select sum(d.amount) from crm.associations_both a join reporting.deals d on d.pc_0012_id = a.other_record_id where a.object_type_id = ''pc_0011'' and a.record_id = r.pc_0011_id and a.other_object_type_id = ''pc_0012'')',
    p_calc_output_type => 'number');
  perform meta._test_settle();
  update crm.pc_0012 set amount = 70 where pc_0012_id = v_deal;
  insert into meta.calc_queue (object_type_id, record_id) values ('pc_0011', v_co2) on conflict do nothing;
  perform meta.process_saved_calcs(array['pc_0012'], array[v_deal]);
  if (select deal_sum from crm.pc_0011 where pc_0011_id = v_co) <> 70 then raise exception 'the associated company is worked out too'; end if;
  if not exists (select 1 from meta.calc_queue where record_id = v_co2) then raise exception 'another company is not'; end if;
  perform meta._test_settle();

  -- ---- whole objects after a bulk load ----
  insert into crm.pc_0011 (name) select 'Bulk ' || g from generate_series(1, 300) g;
  insert into crm.pc_0012 (name, amount) select 'Bulk ' || g, g from generate_series(1, 300) g;
  perform meta.associate('deals', d.id, 'companies', c.id)
  from (select pc_0012_id as id, name from crm.pc_0012 where name like 'Bulk %') d join (select pc_0011_id as id, name from crm.pc_0011 where name like 'Bulk %') c using (name);
  -- wrong on purpose: only a sweep reaches them once the queue is gone
  delete from meta.calc_queue;
  select count(*) into v_n from meta.calc_chain_notes;
  if v_n < 600 then raise exception 'notes for the load, got %', v_n; end if;
  if meta.advance_calc_chains(10, 100) <> 1 then raise exception 'first step'; end if;
  if exists (select 1 from meta.calc_chain_notes) then raise exception 'the sweep takes the notes'; end if;
  if not exists (select 1 from meta.calc_sweeps where object_type_id = 'pc_0011' and after_id = '') then raise exception 'companies are swept'; end if;
  if meta.advance_calc_chains(10, 100) <> 1 then raise exception 'second step'; end if;
  if (select count(*) from meta.calc_queue where object_type_id = 'pc_0011') <> 200 then raise exception 'a part at a time'; end if;
  if exists (select 1 from meta.calc_queue where priority = 1) then raise exception 'behind what people change'; end if;
  perform meta._test_settle();
  if exists (select 1 from meta.calc_sweeps) then raise exception 'sweep finished'; end if;
  if exists (select 1 from crm.pc_0011 c where c.name like 'Bulk %' and (c.deal_count, c.deal_sum) is distinct from (1::numeric, split_part(c.name, ' ', 2)::numeric)) then raise exception 'swept values'; end if;
  -- few notes are followed one by one, whatever gaps their ids have
  perform setval(pg_get_serial_sequence('meta.calc_chain_notes', 'id'), 1000000 + (select last_value from meta.calc_chain_notes_id_seq));
  insert into meta.calc_chain_notes (id, object_type_id, record_id, target_types, first_hop) overriding system value values (-5, 'pc_0012', v_deal, array['pc_0011'], 2);
  insert into meta.calc_chain_notes (object_type_id, record_id, target_types, first_hop) values ('pc_0012', v_deal, array['pc_0011'], 2);
  perform meta.advance_calc_chains(10, 100);
  if exists (select 1 from meta.calc_sweeps) then raise exception 'a gap in the ids starts no sweep'; end if;
  perform meta._test_settle();
  -- the background's steps give way to a save, never the other way round
  if (select count(*) from pg_proc where pronamespace = 'meta'::regnamespace and proname in ('work_calc_queue', 'advance_calc_chains') and 'lock_timeout=100ms' = any (proconfig)) <> 2 then raise exception 'background steps give way'; end if;
  raise notice 'ok calc speed';
end $t$;

-- as the API's own role
set local role pc_api;
select * from meta.process_saved_calcs(array['pc_0010'], array['0000000001']) \g /dev/null
select meta.work_calc_queue(10), meta.advance_calc_chains() \g /dev/null
reset role;

rollback;
