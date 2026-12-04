-- The zip lookup job's row (0198): one row only, states checked.
-- Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;

do $$
begin
  insert into auth.zip_lookup (total) values (3);
  begin
    insert into auth.zip_lookup (id, total) values (false, 3);
    raise exception 'a second row was allowed';
  exception when check_violation then null;
  end;
  begin
    update auth.zip_lookup set state = 'paused';
    raise exception 'an unknown state was allowed';
  exception when check_violation then null;
  end;
  update auth.zip_lookup set state = 'done', cursor = '99950', done = 3, finished_at = now();
  if (select state from auth.zip_lookup) <> 'done' then
    raise exception 'the job row did not update';
  end if;
  raise notice 'ok: zip lookup tests passed';
end $$;

rollback;
