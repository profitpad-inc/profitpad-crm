-- Text reminders for booked meetings (0213): the API may queue and update
-- them, and they go with the meeting or the contact.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';
do $t$
declare
  v_call text;
  v_contact text;
  v_start timestamptz := now() + interval '2 days';
begin
  insert into crm.pc_0010 (first_name) values ('Ann') returning pc_0010_id into v_contact;
  insert into crm.pc_0030 (name, status, started_at) values ('Intro call', '{scheduled}', v_start) returning pc_0030_id into v_call;
  set local role pc_api;
  insert into auth.booking_texts (call_id, contact_id, minutes_before, meeting_start, send_at, to_number, body, status)
    values (v_call, v_contact, 60, v_start, v_start - interval '1 hour', '+16135550199', 'Reminder', 'queued');
  update auth.booking_texts set status = 'sending' where call_id = v_call;
  begin
    update auth.booking_texts set status = 'lost' where call_id = v_call;
    raise exception 'a bad status was accepted';
  exception when check_violation then null;
  end;
  reset role;
  perform meta.delete_record('pc_0010', v_contact);
  if exists (select 1 from auth.booking_texts where call_id = v_call) then raise exception 'the reminder outlived its contact'; end if;
  raise notice 'ok: booking text tests passed';
end $t$;
rollback;
