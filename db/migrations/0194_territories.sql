-- Territories (Settings -> Territories, api/src/territories/). A territory map
-- routes records by postal code: each zip belongs to one territory, and each
-- territory says, per track (kinds of lead, such as Inquirer and Referrer),
-- who owns the record (a user or an owner rotation) and which booking page
-- the lead is offered. A map has one fallback row of routes for zips it does
-- not know.
--
-- A territory is defined by any mix of a zip list, counties and shapes drawn
-- on a map. Counties and shapes are compiled into zip rows when saved (source
-- 'county' or 'shape'), so routing is always one lookup in
-- auth.territory_zips. A zip typed or imported by hand (source 'manual') wins
-- over a shape, and a shape over a county.
--
-- Every record that reaches a map is logged in auth.territory_assignments,
-- whatever happened to it.

create table auth.territory_maps (
  id bigserial primary key,
  name text not null check (char_length(name) between 1 and 120),
  -- the object whose records it routes, and the property holding the zip
  object_type_id text not null default 'pc_0010' check (object_type_id ~ '^pc_[0-9]{4}$'),
  key_property text not null default 'address_postalcode' check (key_property ~ '^[a-z][a-z0-9_]{0,62}$'),
  -- [{"key": "inquirer", "label": "Inquirer"}, ...]; the first is the default
  tracks jsonb not null default '[{"key": "default", "label": "Default"}]' check (jsonb_typeof(tracks) = 'array'),
  -- the record property that picks the track, and which of its values pick
  -- which track: [{"value": "Professional", "track": "referrer"}]
  track_property text check (track_property ~ '^[a-z][a-z0-9_]{0,62}$'),
  track_rules jsonb not null default '[]' check (jsonb_typeof(track_rules) = 'array'),
  -- records written outside a form (imports, the API, edits) when their zip is
  -- set or changes: never routed, routed when they have no owner, or always.
  -- A record with an owner keeps it unless this is 'always'.
  reroute text not null default 'if_unowned' check (reroute in ('never', 'if_unowned', 'always')),
  -- fill an empty city and state from the zip
  fill_address boolean not null default true,
  -- users told about zips the map does not know
  notify_users text[] not null default '{}',
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  created_by text,
  updated_at timestamptz not null default now()
);
-- one map at most routes an object's records on its own
create unique index territory_maps_auto_idx on auth.territory_maps (object_type_id) where reroute <> 'never' and archived_at is null;

create table auth.territories (
  id bigserial primary key,
  map_id bigint not null references auth.territory_maps (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  -- property values written to every record routed here: {"region": "East Bay"}
  stamps jsonb not null default '{}' check (jsonb_typeof(stamps) = 'object'),
  color text check (color ~ '^#[0-9a-fA-F]{6}$'),
  position integer not null default 0,
  created_at timestamptz not null default now()
);
create unique index territories_name_idx on auth.territories (map_id, lower(name));

create table auth.territory_zips (
  map_id bigint not null references auth.territory_maps (id) on delete cascade,
  zip text not null check (zip ~ '^[0-9A-Z][0-9A-Z -]{1,11}$'),
  territory_id bigint not null references auth.territories (id) on delete cascade,
  source text not null default 'manual' check (source in ('manual', 'shape', 'county')),
  primary key (map_id, zip)
);
create index territory_zips_territory_idx on auth.territory_zips (territory_id);

-- who gets a territory's records on a track, and the booking page offered.
-- territory_id null: the map's fallback for that track.
create table auth.territory_routes (
  id bigserial primary key,
  map_id bigint not null references auth.territory_maps (id) on delete cascade,
  territory_id bigint references auth.territories (id) on delete cascade,
  track text not null check (track ~ '^[a-z][a-z0-9_]{0,62}$'),
  user_id text check (user_id ~ '^[0-9a-f]{10}$'),
  rotation_id bigint references auth.owner_rotations (id),
  booking_page_id text check (booking_page_id ~ '^[0-9a-f]{10}$'),
  check (num_nonnulls(user_id, rotation_id) <= 1)
);
create unique index territory_routes_key_idx on auth.territory_routes (map_id, coalesce(territory_id, 0), track);

-- region builder: the counties and drawn shapes a territory is made of
create table auth.territory_counties (
  territory_id bigint not null references auth.territories (id) on delete cascade,
  county_fips text not null check (county_fips ~ '^[0-9]{5}$'),
  name text check (char_length(name) <= 120),
  state text check (char_length(state) <= 3),
  primary key (territory_id, county_fips)
);

create table auth.territory_shapes (
  id bigserial primary key,
  territory_id bigint not null references auth.territories (id) on delete cascade,
  name text check (char_length(name) <= 120),
  -- a GeoJSON Polygon or MultiPolygon
  geojson jsonb not null check (geojson ->> 'type' in ('Polygon', 'MultiPolygon')),
  created_at timestamptz not null default now()
);
create index territory_shapes_territory_idx on auth.territory_shapes (territory_id);

-- What is known about each zip: where it is (to compile counties and shapes
-- into zips, and to fill city and state) and its Google place id (to colour
-- it on the map). Filled by imports, Geocoding and clicks on the map.
create table auth.zip_reference (
  zip text primary key check (zip ~ '^[0-9A-Z][0-9A-Z -]{1,11}$'),
  place_id text check (char_length(place_id) <= 300),
  lat double precision check (lat between -90 and 90),
  lng double precision check (lng between -180 and 180),
  city text check (char_length(city) <= 120),
  county text check (char_length(county) <= 120),
  county_fips text check (county_fips ~ '^[0-9]{5}$'),
  state text check (char_length(state) <= 3),
  country text not null default 'US' check (country ~ '^[A-Z]{2}$'),
  -- standard, po_box, unique (one building or organization)
  kind text check (kind in ('standard', 'po_box', 'unique')),
  source text not null default 'import' check (source in ('import', 'census', 'geocoding', 'map')),
  updated_at timestamptz not null default now()
);
create index zip_reference_county_idx on auth.zip_reference (county_fips);

create table auth.territory_assignments (
  id bigserial primary key,
  map_id bigint not null references auth.territory_maps (id) on delete cascade,
  created_at timestamptz not null default now(),
  -- 'form', 'record' (a record written with a new zip), 'api', 'mcp', 'ui', 'backfill'
  source text not null check (source in ('form', 'record', 'api', 'mcp', 'ui', 'backfill')),
  -- the form, for source form
  source_id text check (char_length(source_id) <= 64),
  object_type_id text not null check (object_type_id ~ '^pc_[0-9]{4}$'),
  record_id text check (record_id ~ '^[0-9a-f]{10}$'),
  record_name text check (char_length(record_name) <= 300),
  -- the zip as it was on the record, and as it was looked up
  zip_raw text check (char_length(zip_raw) <= 100),
  zip text,
  -- false: the map does not know this zip
  matched boolean not null default false,
  territory_id bigint,
  territory_name text,
  track text,
  -- the map's fallback routes were used
  fallback boolean not null default false,
  -- assigned, kept_existing (already had an owner), no_route (nobody to give
  -- it to), error
  status text not null check (status in ('assigned', 'kept_existing', 'no_route', 'error')),
  previous_owner text,
  owner text,
  rotation_id bigint,
  booking_page_id text,
  reason text check (char_length(reason) <= 1000)
);
create index territory_assignments_map_idx on auth.territory_assignments (map_id, created_at desc);
create index territory_assignments_record_idx on auth.territory_assignments (object_type_id, record_id);
create index territory_assignments_unmatched_idx on auth.territory_assignments (map_id, zip) where not matched;

grant select, insert, update, delete on auth.territory_maps, auth.territories, auth.territory_zips, auth.territory_routes,
  auth.territory_counties, auth.territory_shapes, auth.zip_reference to pc_api;
grant select, insert, update on auth.territory_assignments to pc_api;
grant usage on sequence auth.territory_maps_id_seq, auth.territories_id_seq, auth.territory_routes_id_seq,
  auth.territory_shapes_id_seq, auth.territory_assignments_id_seq to pc_api;

-- A rotation used by a territory route logs its picks with source 'territory'.
alter table auth.owner_rotation_assignments drop constraint owner_rotation_assignments_source_check;
alter table auth.owner_rotation_assignments add constraint owner_rotation_assignments_source_check
  check (source in ('booking_page', 'api', 'mcp', 'ui', 'territory'));

-- The region builder's map (Settings > Territories > Map): a second Google key
-- that the browser loads Maps JavaScript with (restricted by website, so it is
-- not a secret), and the Map ID whose style has the Postal code and
-- Administrative area level 2 boundary layers switched on. Geocoding uses the
-- server key in google_key.
alter table auth.address_settings
  add column maps_browser_key text check (maps_browser_key ~ '^AIza[0-9A-Za-z_-]{30,60}$'),
  add column maps_map_id text check (maps_map_id ~ '^[0-9A-Za-z_-]{4,64}$');

-- Routing by address point: when the record has a street address, it is
-- geocoded and the point is tested against the map's drawn shapes before the
-- zip is looked up, so a shape can split a zip. The log keeps what decided.
alter table auth.territory_maps add column use_address boolean not null default false;
alter table auth.territory_assignments
  add column matched_by text check (matched_by in ('zip', 'point')),
  add column lat double precision check (lat between -90 and 90),
  add column lng double precision check (lng between -180 and 180),
  add column address text check (char_length(address) <= 500);
