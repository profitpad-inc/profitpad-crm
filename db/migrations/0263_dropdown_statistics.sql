-- Reports in custom views: how common each dropdown value is.
-- A dropdown is stored as a list, and views ask for its first value. Postgres
-- keeps no figures on that, so it took every value to be 1 record in 200: 1
-- active user instead of 7, 100 companies of one industry in Ontario instead of
-- 3,400. It then chose plans made for one record. The sales leaderboard counted
-- a year of calls and emails again for each user (0.8 s instead of 0.2 s), and
-- companies in one industry and province with their deals and contacts took over
-- 20 s (now 0.5 s). Statistics on the first value of every dropdown, new ones
-- too, put the estimates right. Only estimates change, never results.
-- Users are few, and Postgres looks at a table again after about 50 changes, so
-- it would never have looked at them.
-- Checked by db/tests/104_dropdown_statistics.sql.
-- pcrm:online

do $do$
declare
  v_def text;
  v_new text;
begin
  v_def := pg_get_functiondef('meta.create_property(text,text,text,text,jsonb,text,jsonb,text,text,boolean)'::regprocedure);
  v_new := replace(v_def, $s$  if p_type = 'dropdown' then
    perform meta._insert_options($s$, $s$  if p_type = 'dropdown' then
    -- how common each value is, for reports (0263)
    v_stmts := v_stmts || format('create statistics crm.%I on (%I[1]) from crm.%I', 'pcs_' || v_id, p_api_name, v_code);
    execute v_stmts[cardinality(v_stmts)];
    perform meta._insert_options($s$);
  if v_new = v_def then raise exception 'create_property statistics patch did not apply'; end if;
  execute v_new;
end $do$;

alter table crm.pc_0000 set (autovacuum_analyze_threshold = 2);

do $do$
declare
  v record;
begin
  for v in
    select c.relname, p.pc_0002_id as id, a.attname
    from meta.pc_0002 p
    join pg_class c on c.relname = p.object_type_id and c.relnamespace = 'crm'::regnamespace and c.relkind = 'r'
    join pg_attribute a on a.attrelid = c.oid and a.attname = p.api_name and not a.attisdropped and a.atttypid = 'text[]'::regtype
    where p.type = 'dropdown'
    order by c.relname, a.attnum
  loop
    execute format('create statistics if not exists crm.%I on (%I[1]) from crm.%I', 'pcs_' || v.id, v.attname, v.relname);
  end loop;
  -- the figures are gathered when a table is analyzed; it reads a sample
  for v in
    select distinct c.relname from pg_statistic_ext s join pg_class c on c.oid = s.stxrelid where s.stxname ~ '^pcs_' order by 1
  loop
    execute format('analyze crm.%I', v.relname);
  end loop;
end $do$;
