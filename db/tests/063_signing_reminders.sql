-- Signing reminders (0220): the API writes them, one per turn, time and
-- channel (by hand as often as wanted), and they go with a deleted request.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';
do $t$
declare
  v_request text;
  v_turn timestamptz := now();
  v_n int;
begin
  insert into crm.pc_0067 (name) values ('Lease') returning pc_0067_id into v_request;
  set local role pc_api;
  insert into auth.signing_reminders (request_id, signer_id, turn_started_at, slot, channel) values (v_request, '00000000a1', v_turn, 'after:3', 'email');
  insert into auth.signing_reminders (request_id, signer_id, turn_started_at, slot, channel) values (v_request, '00000000a1', v_turn, 'after:3', 'email') on conflict do nothing;
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'the same reminder was claimed twice'; end if;
  insert into auth.signing_reminders (request_id, signer_id, turn_started_at, slot, channel) values
    (v_request, '00000000a1', v_turn, 'after:3', 'text'), (v_request, '00000000a1', v_turn + interval '1 day', 'after:3', 'email'),
    (v_request, '00000000a1', v_turn, 'manual', 'email'), (v_request, '00000000a1', v_turn, 'manual', 'email');
  begin
    insert into auth.signing_reminders (request_id, signer_id, turn_started_at, slot, channel) values (v_request, '00000000a1', v_turn, 'soon', 'email');
    raise exception 'a bad time was accepted';
  exception when check_violation then null;
  end;
  reset role;
  perform meta.delete_record('pc_0067', v_request);
  if exists (select 1 from auth.signing_reminders where request_id = v_request) then raise exception 'the reminders outlived their request'; end if;
  raise notice 'ok: signing reminder tests passed';
end $t$;
rollback;
