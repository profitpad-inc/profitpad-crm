-- The views and sidebar a new CRM comes with (0215, 0217, 0245); an existing CRM
-- keeps its own. Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;

do $t$
declare
  v_slugs text[];
  v_menu text;
begin
  select array_agg(slug order by slug) into v_slugs from crm.pc_0055 where created_by = 'system:migration';
  if v_slugs is distinct from '{deals-board,prospecting-lead-stages,reporting}' then raise exception 'stock views are %', v_slugs; end if;
  if exists (select 1 from meta.record_history h where h.object_type_id = 'pc_0055'
             and not exists (select 1 from crm.pc_0055 v where v.pc_0055_id = h.record_id)) then
    raise exception 'history of a removed view is left behind';
  end if;
  select string_agg(coalesce(i ->> 'label', i ->> 'object', i ->> 'slug', i ->> 'type'), ' ' order by n) into v_menu
  from ui.nav_menus, jsonb_array_elements(items) with ordinality e(i, n) where scope = 'default';
  if v_menu <> 'home divider contacts companies deals tasks divider Deals board Prospecting reporting' then raise exception 'the sidebar is %', v_menu; end if;
end
$t$;

-- a CRM as it was before 0217
select set_config('crm.actor', 'system:migration', true);
insert into crm.pc_0055 (name, slug) values ('Contacts and companies', 'contacts-companies');
update ui.nav_menus set items = '[{"type": "home"}, {"type": "custom_view", "slug": "reporting"}]' where scope = 'default';
savepoint s;

-- it has a user: nothing changes
insert into crm.pc_0000 (name, email) values ('Someone', '[{"value": "someone@example.com"}]');
\ir ../migrations/0217_stock_views_and_menu.sql
do $t$ begin
  if not exists (select 1 from crm.pc_0055 where slug = 'contacts-companies') then raise exception 'an existing CRM keeps the view'; end if;
  if (select jsonb_array_length(items) from ui.nav_menus where scope = 'default') <> 2 then raise exception 'an existing CRM keeps its menu'; end if;
end $t$;
rollback to s;

-- no users: both change, and a second run adds nothing
\ir ../migrations/0217_stock_views_and_menu.sql
\ir ../migrations/0217_stock_views_and_menu.sql
do $t$ begin
  if exists (select 1 from crm.pc_0000) then raise exception 'this test needs a database without users'; end if;
  if exists (select 1 from crm.pc_0055 where slug = 'contacts-companies') then raise exception 'a new CRM loses the view'; end if;
  if (select jsonb_array_length(items) from ui.nav_menus where scope = 'default') <> 3 then raise exception 'Prospecting is added once'; end if;
end $t$;

-- 0245 on the CRM as 0217 leaves it: the board goes above Prospecting, once
\ir ../migrations/0245_deals_board_view.sql
\ir ../migrations/0245_deals_board_view.sql
do $t$
declare v_menu text;
begin
  select string_agg(coalesce(i ->> 'slug', i ->> 'type'), ' ' order by n) into v_menu
  from ui.nav_menus, jsonb_array_elements(items) with ordinality e(i, n) where scope = 'default';
  if v_menu <> 'home deals-board prospecting-lead-stages reporting' then raise exception 'the sidebar is %', v_menu; end if;
  if (select count(*) from crm.pc_0055 where slug = 'deals-board') <> 1 then raise exception 'the board is added once'; end if;
end $t$;
rollback to s;

-- an existing CRM without the board gets the view and keeps its menu
insert into crm.pc_0000 (name, email) values ('Someone', '[{"value": "someone@example.com"}]');
\ir ../migrations/0217_stock_views_and_menu.sql
delete from crm.pc_0055 where slug = 'deals-board';
update ui.nav_menus set items = '[{"type": "custom_view", "slug": "prospecting-lead-stages"}]' where scope = 'default';
\ir ../migrations/0245_deals_board_view.sql
do $t$ begin
  if not exists (select 1 from crm.pc_0055 where slug = 'deals-board') then raise exception 'an existing CRM gets the board'; end if;
  if (select jsonb_array_length(items) from ui.nav_menus where scope = 'default') <> 1 then raise exception 'an existing CRM keeps its menu'; end if;
  raise notice 'ok stock views and menu';
end $t$;

rollback;
