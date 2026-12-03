-- Territories (0194, 0195). Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';

do $t$
declare
  v_map bigint;
  v_map2 bigint;
  v_east bigint;
  v_west bigint;
  v_user text;
  v_rot bigint;
begin
  select pc_0000_id into v_user from crm.pc_0000 limit 1;
  if v_user is null then
    insert into crm.pc_0000 (name, email) values ('Territory tester', '[{"value": "territory@example.com"}]') returning pc_0000_id into v_user;
  end if;

  insert into auth.territory_maps (name) values ('Leads') returning id into v_map;
  if (select reroute from auth.territory_maps where id = v_map) <> 'if_unowned' then
    raise exception 'reroute should default to if_unowned';
  end if;
  if (select key_property from auth.territory_maps where id = v_map) <> 'address_postalcode' then
    raise exception 'the zip property should default to address_postalcode';
  end if;

  -- one map at most routes an object on its own
  begin
    insert into auth.territory_maps (name) values ('Second');
    raise exception 'two maps route contacts on their own';
  exception when unique_violation then null;
  end;
  insert into auth.territory_maps (name, reroute) values ('Second', 'never') returning id into v_map2;

  insert into auth.territories (map_id, name) values (v_map, 'East') returning id into v_east;
  insert into auth.territories (map_id, name) values (v_map, 'West') returning id into v_west;
  begin
    insert into auth.territories (map_id, name) values (v_map, 'east');
    raise exception 'two territories share a name';
  exception when unique_violation then null;
  end;

  -- a zip belongs to one territory per map
  insert into auth.territory_zips (map_id, zip, territory_id) values (v_map, '94110', v_east);
  begin
    insert into auth.territory_zips (map_id, zip, territory_id) values (v_map, '94110', v_west);
    raise exception 'a zip is in two territories';
  exception when unique_violation then null;
  end;
  begin
    insert into auth.territory_zips (map_id, zip, territory_id) values (v_map, 'bad zip!', v_east);
    raise exception 'a bad zip was accepted';
  exception when check_violation then null;
  end;
  begin
    insert into auth.territory_zips (map_id, zip, territory_id, source) values (v_map, '94111', v_east, 'guess');
    raise exception 'a bad zip source was accepted';
  exception when check_violation then null;
  end;

  -- a route goes to a user or a rotation, never both; one per territory and track
  insert into auth.owner_rotations (name) values ('Pair') returning id into v_rot;
  insert into auth.territory_routes (map_id, territory_id, track, user_id) values (v_map, v_east, 'default', v_user);
  insert into auth.territory_routes (map_id, territory_id, track, rotation_id) values (v_map, v_west, 'default', v_rot);
  insert into auth.territory_routes (map_id, territory_id, track, user_id) values (v_map, null, 'default', v_user);
  begin
    insert into auth.territory_routes (map_id, territory_id, track, user_id, rotation_id) values (v_map, v_east, 'other', v_user, v_rot);
    raise exception 'a route has a user and a rotation';
  exception when check_violation then null;
  end;
  begin
    insert into auth.territory_routes (map_id, territory_id, track, user_id) values (v_map, v_east, 'default', v_user);
    raise exception 'two routes for one territory and track';
  exception when unique_violation then null;
  end;
  begin
    insert into auth.territory_routes (map_id, territory_id, track, user_id) values (v_map, null, 'default', v_user);
    raise exception 'two fallback routes for one track';
  exception when unique_violation then null;
  end;

  -- shapes are polygons
  insert into auth.territory_shapes (territory_id, geojson)
  values (v_east, '{"type": "Polygon", "coordinates": [[[0, 0], [0, 1], [1, 1], [0, 0]]]}');
  begin
    insert into auth.territory_shapes (territory_id, geojson) values (v_east, '{"type": "Point", "coordinates": [0, 0]}');
    raise exception 'a point was accepted as a shape';
  exception when check_violation then null;
  end;
  insert into auth.territory_counties (territory_id, county_fips, name, state) values (v_east, '06001', 'Alameda', 'CA');
  begin
    insert into auth.territory_counties (territory_id, county_fips) values (v_east, '6001');
    raise exception 'a short county code was accepted';
  exception when check_violation then null;
  end;

  insert into auth.zip_reference (zip, lat, lng, city, state) values ('94110', 37.75, -122.41, 'San Francisco', 'CA');
  begin
    insert into auth.zip_reference (zip, lat) values ('94111', 123);
    raise exception 'a latitude over 90 was accepted';
  exception when check_violation then null;
  end;

  -- one unit per map (0195): zips by default, or counties
  if (select unit from auth.territory_maps where id = v_map) <> 'zip' then
    raise exception 'a map should be made of zips by default';
  end if;
  begin
    update auth.territory_maps set unit = 'shape' where id = v_map2;
    raise exception 'a bad unit was accepted';
  exception when check_violation then null;
  end;
  update auth.territory_maps set unit = 'county' where id = v_map2;
  -- a county belongs to one territory per map
  insert into auth.territory_map_counties (map_id, state, county_key, name, territory_id) values (v_map, 'CA', 'alameda', 'Alameda County', v_east);
  begin
    insert into auth.territory_map_counties (map_id, state, county_key, name, territory_id) values (v_map, 'CA', 'alameda', 'Alameda County', v_west);
    raise exception 'a county is in two territories';
  exception when unique_violation then null;
  end;
  begin
    insert into auth.territory_map_counties (map_id, state, county_key, name, territory_id) values (v_map, 'CA', 'Marin', 'Marin County', v_east);
    raise exception 'a county key with capitals was accepted';
  exception when check_violation then null;
  end;

  -- the log
  insert into auth.territory_assignments (map_id, source, object_type_id, record_id, zip_raw, zip, matched, territory_id, territory_name, track, status, owner)
  values (v_map, 'form', 'pc_0010', '00000000aa', '94110-1234', '94110', true, v_east, 'East', 'default', 'assigned', v_user);
  insert into auth.territory_assignments (map_id, source, object_type_id, matched, status, matched_by, county, county_state)
  values (v_map, 'api', 'pc_0010', true, 'assigned', 'county', 'Alameda County', 'CA');
  begin
    insert into auth.territory_assignments (map_id, source, object_type_id, status) values (v_map, 'zapier', 'pc_0010', 'assigned');
    raise exception 'a bad source was accepted';
  exception when check_violation then null;
  end;
  begin
    insert into auth.territory_assignments (map_id, source, object_type_id, status) values (v_map, 'api', 'pc_0010', 'done');
    raise exception 'a bad status was accepted';
  exception when check_violation then null;
  end;

  -- a rotation logs the picks a territory asked for
  insert into auth.owner_rotation_assignments (rotation_id, source, object_type_id, status) values (v_rot, 'territory', 'pc_0010', 'assigned');

  -- removing a territory takes its zips, routes, counties and shapes
  delete from auth.territories where id = v_east;
  if exists (select 1 from auth.territory_zips where territory_id = v_east)
     or exists (select 1 from auth.territory_routes where territory_id = v_east)
     or exists (select 1 from auth.territory_counties where territory_id = v_east)
     or exists (select 1 from auth.territory_map_counties where territory_id = v_east)
     or exists (select 1 from auth.territory_shapes where territory_id = v_east) then
    raise exception 'a removed territory left rows behind';
  end if;
  -- the fallback route and the log stay
  if not exists (select 1 from auth.territory_routes where map_id = v_map and territory_id is null) then
    raise exception 'the fallback route went with a territory';
  end if;
  if not exists (select 1 from auth.territory_assignments where map_id = v_map) then
    raise exception 'the log went with a territory';
  end if;

  raise notice 'ok territories';
end
$t$;

rollback;
