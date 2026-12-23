-- The Prospecting by lead stage view new CRMs ship with (0215).
-- Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;

do $t$
declare
  v record;
  q record;
  n int := 0;
begin
  select * into v from crm.pc_0055 where slug = 'prospecting-lead-stages' and record_status = 'active';
  if not found then raise exception 'the prospecting view is there on a new CRM'; end if;
  if v.status <> '{published}' or v.audience <> '{everyone}' then raise exception 'published for everyone'; end if;
  if v.icon is distinct from 'user-search' then raise exception 'its icon is %', v.icon; end if;
  if v.source is distinct from v.draft_source or v.queries is distinct from v.draft_queries then raise exception 'the draft is the published version'; end if;

  -- every query passes the check a saved view goes through; a null stands in for each :param
  for q in select key, value ->> 'sql' as sql from jsonb_each(v.queries::jsonb) loop
    begin
      perform meta.analyze_view_query(regexp_replace(q.sql, '(?<!:):([a-z_][a-z0-9_]*)', 'null::text', 'g'));
    exception when others then
      raise exception 'query % is refused: %', q.key, sqlerrm;
    end;
    n := n + 1;
  end loop;
  if n <> 8 then raise exception 'expected 8 queries, got %', n; end if;

  raise notice 'ok prospecting view';
end
$t$;

rollback;
