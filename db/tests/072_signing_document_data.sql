-- What a signed document was drawn from (0235): the API adds it once, cannot
-- change or remove it, and it goes with a deleted request.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';
do $t$
declare
  v_request text;
begin
  insert into crm.pc_0067 (name) values ('Lease') returning pc_0067_id into v_request;
  set local role pc_api;
  insert into auth.signing_document_data (request_id, data) values (v_request, '{"b": 1, "a": 2}');
  begin
    insert into auth.signing_document_data (request_id, data) values (v_request, '{}');
    raise exception 'the data was kept twice';
  exception when unique_violation then null;
  end;
  begin
    update auth.signing_document_data set data = '{}' where request_id = v_request;
    raise exception 'the API changed the kept data';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from auth.signing_document_data where request_id = v_request;
    raise exception 'the API removed the kept data';
  exception when insufficient_privilege then null;
  end;
  reset role;
  perform meta.delete_record('pc_0067', v_request);
  if exists (select 1 from auth.signing_document_data where request_id = v_request) then raise exception 'the kept data outlived its request'; end if;
  raise notice 'ok: signing document data tests passed';
end $t$;
rollback;
