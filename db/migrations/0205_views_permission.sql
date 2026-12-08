-- Roles: a Views permission (the user's request, 2026-12-08). Everyone opens
-- the views their audience allows, as before; creating, changing, publishing
-- and archiving views needs this permission (or a Super Admin). It replaces
-- object access on the Views object (pc_0055): api/src/auth.ts gives a role
-- with Views every view record and roles without it none, and the Roles page
-- no longer lists Views under Object access. Stored rows for pc_0055 in
-- auth.role_object_permissions are kept but no longer used.

alter table auth.roles drop constraint roles_permissions_check;
alter table auth.roles add constraint roles_permissions_check check (
  permissions <@ array['api_keys', 'integrations', 'users', 'roles', 'import', 'export', 'properties', 'security_log', 'owner_rotations', 'views']
);
