-- Scheduled texts (0218): the API may queue and update them; they move with a
-- merged contact and go with a deleted one.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';
do $t$
declare
  v_a text;
  v_b text;
begin
  insert into crm.pc_0010 (first_name) values ('Ann') returning pc_0010_id into v_a;
  insert into crm.pc_0010 (first_name) values ('Anne') returning pc_0010_id into v_b;
  set local role pc_api;
  insert into auth.scheduled_texts (contact_id, user_id, to_number, body, send_at) values (v_b, '00000000a1', '+16135550199', 'Hi', now() + interval '1 day');
  update auth.scheduled_texts set status = 'sending' where contact_id = v_b;
  begin
    update auth.scheduled_texts set status = 'lost' where contact_id = v_b;
    raise exception 'a bad status was accepted';
  exception when check_violation then null;
  end;
  reset role;
  perform meta.merge_records('pc_0010', v_a, v_b);
  if not exists (select 1 from auth.scheduled_texts where contact_id = v_a) then raise exception 'the text did not move to the merged contact'; end if;
  perform meta.delete_record('pc_0010', v_a);
  if exists (select 1 from auth.scheduled_texts where contact_id in (v_a, v_b)) then raise exception 'the text outlived its contact'; end if;
  raise notice 'ok: scheduled text tests passed';
end $t$;
rollback;
