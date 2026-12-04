-- A territory route to an owner rotation offers each member's own booking page
-- (api/src/territories/routes.ts setRoute, service.ts routeRecord).
--
-- member_pages maps a rotation member's user id to the one-on-one booking page
-- leads are offered when the rotation gives the record to that member:
-- {"0000000004": "0000000008"}. Routes to one person keep booking_page_id.

alter table auth.territory_routes
  add column member_pages jsonb not null default '{}'::jsonb
    check (jsonb_typeof(member_pages) = 'object');
