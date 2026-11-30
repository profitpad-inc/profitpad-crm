-- How often people sign in (Settings > Security, Super Admins only;
-- api/src/auth.ts sessionEndsAt):
--   idle_minutes        sign out after this long without use (0172), now up
--                       to 30 days
--   max_session_hours   sign in again this long after signing in, however
--                       active, up to 30 days (sessions are made for 30 days)
-- null keeps the built-in policy: 7 days idle and 30 days in all for users,
-- 24 hours and 7 days for admins. A set value applies to everyone.
-- Strict mode no longer picks a shorter idle time by itself.

alter table auth.security_settings drop constraint security_settings_idle_minutes_check;
alter table auth.security_settings add constraint security_settings_idle_minutes_check
  check (idle_minutes between 5 and 43200);
alter table auth.security_settings
  add column max_session_hours integer check (max_session_hours between 1 and 720);
