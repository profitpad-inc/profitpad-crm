-- The one-time lookup of every US zip with Google (api/src/territories/zip-lookup.ts).
--
-- Once this CRM has a Google Maps server key, a background job asks Geocoding
-- about each zip in the list that ships with the app (api/src/assets/us-zips.csv,
-- zip and state only) and fills auth.zip_reference with what Google answers:
-- outline place id, point, city, county, state. It uses this CRM's own key and
-- stores the answers only here. One row: where the job is, so it can stop and
-- carry on after a restart. Once done it does not run again.

create table auth.zip_lookup (
  id boolean primary key default true check (id),
  state text not null default 'running' check (state in ('running', 'done')),
  -- the last zip handled, in the list's order; the job carries on after it
  cursor text,
  total integer not null default 0,
  done integer not null default 0,
  found integer not null default 0,
  not_found integer not null default 0,
  -- zips the CRM already knew everything about, not asked again
  skipped integer not null default 0,
  last_error text check (char_length(last_error) <= 500),
  last_error_at timestamptz,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  updated_at timestamptz not null default now()
);

grant select, insert, update on auth.zip_lookup to pc_api;
