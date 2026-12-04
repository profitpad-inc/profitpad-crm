-- Values a territory map writes to records that go to "Everywhere else"
-- (api/src/territories/service.ts routeRecord), like a territory's own stamps.
-- A record in a territory with no route of its own gets both, the territory's
-- values winning where they name the same property.

alter table auth.territory_maps
  add column fallback_stamps jsonb not null default '{}'::jsonb
    check (jsonb_typeof(fallback_stamps) = 'object');
