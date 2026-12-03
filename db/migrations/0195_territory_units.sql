-- Territories: one unit per map. A map is made of zips or of counties, never
-- a mix (Settings > Territories, api/src/territories/). Drawn shapes, county
-- codes and the compile step leave the screen; their tables
-- (auth.territory_shapes, auth.territory_counties) are kept as they are for
-- custom polygons later, and nothing reads them now.
--
-- A zip map routes by one lookup in auth.territory_zips, as before. A county
-- map asks Google which county the record's address (or its zip) is in, and
-- looks that county up in auth.territory_map_counties.

alter table auth.territory_maps
  add column unit text not null default 'zip' check (unit in ('zip', 'county'));

-- The counties on a county map: each belongs to one territory. A county is
-- named the way Google names it: its state code and its name without the
-- word County, Parish and so on, lower case (county_key).
create table auth.territory_map_counties (
  map_id bigint not null references auth.territory_maps (id) on delete cascade,
  state text not null check (state ~ '^[A-Z]{2,3}$'),
  county_key text not null check (char_length(county_key) between 1 and 120 and county_key = lower(county_key)),
  -- as shown: "Alameda County"
  name text not null check (char_length(name) between 1 and 120),
  territory_id bigint not null references auth.territories (id) on delete cascade,
  -- Google's place id of the county's outline, which is what colours it on the map
  place_id text check (char_length(place_id) <= 300),
  -- a point inside it, to frame the map
  lat double precision check (lat between -90 and 90),
  lng double precision check (lng between -180 and 180),
  primary key (map_id, state, county_key)
);
create index territory_map_counties_territory_idx on auth.territory_map_counties (territory_id);

grant select, insert, update, delete on auth.territory_map_counties to pc_api;

-- The log says which county decided, on a county map.
alter table auth.territory_assignments drop constraint territory_assignments_matched_by_check;
alter table auth.territory_assignments add constraint territory_assignments_matched_by_check
  check (matched_by in ('zip', 'point', 'county'));
alter table auth.territory_assignments
  add column county text check (char_length(county) <= 120),
  add column county_state text check (char_length(county_state) <= 3);
create index territory_assignments_unmatched_county_idx on auth.territory_assignments (map_id, county_state, county) where not matched and county is not null;
