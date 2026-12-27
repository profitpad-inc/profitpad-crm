-- Create and edit are one permission: whoever may create an object's records
-- may edit them, and the other way round. Settings > Roles shows one switch,
-- "Create and edit" (Own: create, and edit the records they own; All: edit
-- every record). Both columns stay, so the API keeps its shape, and always
-- match. A role that had only one of the two gets the other, for records its
-- users own: no role loses anything.

update auth.role_object_permissions
set can_create = true, can_edit = true, can_read = true
where can_create <> can_edit;

alter table auth.role_object_permissions
  add constraint role_object_permissions_create_edit check (can_create = can_edit);
