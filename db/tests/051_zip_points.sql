-- Points asked of Google for the map's hover card (0201).
-- Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;

do $$
begin
  insert into auth.zip_points (spot, zip) values ('37.9000,-122.6000', '94965'), ('-14.2700,-170.7000', null);
  begin
    insert into auth.zip_points (spot, zip) values ('37.9,-122.6', '94965');
    raise exception 'a badly rounded point was allowed';
  exception when check_violation then null;
  end;
  if (select zip from auth.zip_points where spot = '37.9000,-122.6000') <> '94965' then
    raise exception 'the point was not kept';
  end if;
  raise notice 'ok: zip point tests passed';
end $$;

rollback;
