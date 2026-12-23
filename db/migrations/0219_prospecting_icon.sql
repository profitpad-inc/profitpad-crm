-- The Prospecting view's icon is a person with a magnifying glass (the user's
-- request); 0215 gave it a target. Only the stock view, and only while it
-- still has the target: an icon an admin picked stays.
-- Checked by db/tests/059_prospecting_view.sql.

select set_config('crm.actor', 'system:migration', true);

update crm.pc_0055 set icon = 'user-search'
where slug = 'prospecting-lead-stages' and icon = 'target' and created_by = 'system:migration';
