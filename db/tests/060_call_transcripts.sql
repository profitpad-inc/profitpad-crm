-- Call transcripts (0216, 0222): on to begin with, one row a call. Runs in a
-- transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;
do $t$
declare v_ok boolean := false;
begin
  if not (select transcripts from auth.call_settings) then raise exception 'transcripts start off'; end if;
  insert into auth.call_transcripts (call_id) values ('00000000aa');
  if (select state from auth.call_transcripts where call_id = '00000000aa') <> 'waiting' then raise exception 'a new row does not wait'; end if;
  begin
    insert into auth.call_transcripts (call_id) values ('00000000aa');
  exception when unique_violation then v_ok := true;
  end;
  if not v_ok then raise exception 'one call is queued twice'; end if;
  if not has_table_privilege('pc_api', 'auth.call_transcripts', 'select, insert, update, delete') then raise exception 'the API cannot use the queue'; end if;
end
$t$;
rollback;
