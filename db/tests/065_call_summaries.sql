-- Call summaries (0224): off to begin with, one row a call, a property of
-- their own. Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;
do $t$
declare v_ok boolean := false;
begin
  if (select summaries from auth.call_settings) then raise exception 'summaries start on'; end if;
  if not exists (select 1 from meta.pc_0002 where object_type_id = 'pc_0030' and api_name = 'ai_summary') then raise exception 'calls have no AI summary'; end if;
  insert into auth.call_summaries (call_id) values ('00000000aa');
  begin
    insert into auth.call_summaries (call_id) values ('00000000aa');
  exception when unique_violation then v_ok := true;
  end;
  if not v_ok then raise exception 'one call is queued twice'; end if;
  if not has_table_privilege('pc_api', 'auth.call_summaries', 'select, insert, update, delete') then raise exception 'the API cannot use the queue'; end if;
end
$t$;
rollback;
