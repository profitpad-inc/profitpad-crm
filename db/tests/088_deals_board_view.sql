-- The Deals board view every CRM ships with (0245): published, its queries pass
-- the check a saved view goes through, and the cards query groups, counts, caps
-- and filters right. Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;

-- the cards query with its params filled in
create function meta._test_board_cards(p_pipeline text, p_owner text, p_open boolean, p_pattern text, p_per int)
returns table (name text, col text, col_count bigint, col_total numeric) language plpgsql as $f$
declare s text;
begin
  select queries::jsonb -> 'cards' ->> 'sql' into s from crm.pc_0055 where slug = 'deals-board';
  s := replace(replace(replace(replace(replace(replace(s,
    ':pipeline', format('%L::text', p_pipeline)), ':owner', format('%L::text', p_owner)), ':open_only', format('%L::boolean', p_open)),
    ':pattern', format('%L::text', p_pattern)), ':per', p_per::text), ':me', 'null::text');
  perform set_config('search_path', 'view_data', true);
  return query execute format('select q.name, q.col, q.col_count, q.col_total from (%s) q', s);
end $f$;

do $t$
declare
  v record;
  q record;
  v_sql text;
  p record;
  n int := 0;
  got text;
begin
  select * into v from crm.pc_0055 where slug = 'deals-board' and record_status = 'active';
  if not found then raise exception 'the deals board is there on a new CRM'; end if;
  if v.status <> '{published}' or v.audience <> '{everyone}' then raise exception 'published for everyone'; end if;
  if v.source is distinct from v.draft_source or v.queries is distinct from v.draft_queries then raise exception 'the draft is the published version'; end if;

  for q in select key, value ->> 'sql' as sql, value -> 'params' as params from jsonb_each(v.queries::jsonb) loop
    v_sql := regexp_replace(q.sql, '(?<!:):me\M', 'null::text', 'g');
    for p in select key, value #>> '{}' as type from jsonb_each(q.params) loop
      v_sql := regexp_replace(v_sql, '(?<!:):' || p.key || '\M', 'null::' || case p.type when 'number' then 'numeric' else p.type end, 'g');
    end loop;
    begin
      perform meta.analyze_view_query(v_sql);
    exception when others then
      raise exception 'query % is refused: %', q.key, sqlerrm;
    end;
    n := n + 1;
  end loop;
  if n <> 5 then raise exception 'expected 5 queries, got %', n; end if;

  perform set_config('crm.actor', 'test', true);
  insert into crm.pc_0012 (name, pipeline, stage, close_date) values
    ('late', '{sales}', '{qualified}', '2020-01-01'), ('soon', '{sales}', '{qualified}', '2030-01-01'), ('undated', '{sales}', '{qualified}', null),
    ('won early', '{sales}', '{closed_won}', '2020-01-01'), ('won late', '{sales}', '{closed_won}', '2024-01-01'),
    ('stageless', null, null, null);

  -- first pipeline by default, with deals that have none; open stages by nearest
  -- close date, closed ones newest first; the count covers what the cap leaves out
  select string_agg(format('%s:%s:%s', c.col, c.name, c.col_count), ' ' order by c.col, c.col_count) into got from meta._test_board_cards(null, null, null, null, 1) c;
  if got <> ':stageless:1 closed_won:won late:2 qualified:late:3' then raise exception 'capped cards: %', got; end if;
  select string_agg(c.name, ',') into got from meta._test_board_cards('sales', null, null, null, 50) c where c.col = 'qualified';
  if got <> 'late,soon,undated' then raise exception 'order: %', got; end if;
  if exists (select 1 from meta._test_board_cards('sales', null, true, null, 50) c where c.col = 'closed_won') then raise exception 'open only leaves closed stages out'; end if;
  if exists (select 1 from meta._test_board_cards('elsewhere', null, null, null, 50)) then raise exception 'another pipeline has none of these'; end if;
  select string_agg(c.name || c.col_count, ',') into got from meta._test_board_cards(null, null, null, '%SOON%', 50) c;
  if got <> 'soon1' then raise exception 'search: %', got; end if;
  if (select count(*) from meta._test_board_cards(null, 'none', null, null, 50)) <> 6 or exists (select 1 from meta._test_board_cards(null, 'ffffffffff', null, null, 50)) then raise exception 'owner filter'; end if;

  raise notice 'ok deals board view';
end
$t$;

rollback;
