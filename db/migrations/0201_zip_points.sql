-- What Google said is at a point on the territory map (reverse Geocoding with
-- result_type=postal_code, api/src/address.ts zipsAround). The hover card asks
-- about a grid of points around the pointer; each answer is kept here for good,
-- so a point is only ever asked of Google once, across restarts. The zips
-- themselves go to auth.zip_reference.
--
-- auth.zip_lookup (0198) belonged to a one-time lookup of every US zip that was
-- taken out again (too many billed calls); it is left in place and unused.

create table auth.zip_points (
  -- the point, rounded to 4 decimals (about 10 m): "lat,lng"
  spot text primary key check (spot ~ '^-?[0-9]{1,2}\.[0-9]{4},-?[0-9]{1,3}\.[0-9]{4}$'),
  -- null: Google knows no zip there
  zip text check (zip ~ '^[0-9A-Z][0-9A-Z -]{1,11}$'),
  asked_at timestamptz not null default now()
);

grant select, insert, update on auth.zip_points to pc_api;

-- the hover card asks which zip an outline belongs to by its place id
create index zip_reference_place_idx on auth.zip_reference (place_id) where place_id is not null;
