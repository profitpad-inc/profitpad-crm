-- Menu paths in stored property descriptions are written the way the rest of
-- the CRM writes them: "Settings > Sending email", never "Settings → Email"
-- or "Settings, Currencies".
--
--   email campaigns from_name, from_address (0149): "Settings → Email" is the
--     page the menu now calls "Sending email" (web/src/pages/Settings.tsx)
--   users roles (0096): "Settings → Users"
--   amount_base on deals, quotes, invoices and the other money objects
--     (baseline): "(Settings, Currencies)"
--   the defense package's product line dropdowns (manifest.json):
--     "Settings, Properties"
--
-- A description is changed only while it is still exactly the text a
-- migration or the package wrote; one an admin edited is left alone. Each
-- object that changed gets an update_property entry in the change log.

do $$
declare
  v_changed jsonb;
  v_obj jsonb;
begin
  with fix (old_text, new_text) as (values
    ('Empty: the marketing from name in Settings → Email.',
     'Empty: the marketing from name in Settings > Sending email.'),
    ('Empty: the marketing from address in Settings → Email. Must be on a domain confirmed in Postmark.',
     'Empty: the marketing from address in Settings > Sending email. Must be on a domain confirmed in Postmark.'),
    -- 0094's first texts (0149 replaced them; harmless if none are left)
    ('Empty: the name in Settings → Email.',
     'Empty: the name in Settings > Sending email.'),
    ('Empty: the address in Settings → Email. Must be on a domain confirmed in Postmark.',
     'Empty: the address in Settings > Sending email. Must be on a domain confirmed in Postmark.'),
    ('The user''s roles, direct and through teams. Kept up to date by the CRM; change roles in Settings → Users.',
     'The user''s roles, direct and through teams. Kept up to date by the CRM; change roles in Settings > Users.'),
    ('The amount in the base currency (Settings, Currencies), at the exchange rate of its close date. Until that day has passed, or with no date, today''s rate is used. Empty when the currency has no rate.',
     'The amount in the base currency (Settings > Currencies), at the exchange rate of its close date. Until that day has passed, or with no date, today''s rate is used. Empty when the currency has no rate.'),
    ('The amount in the base currency (Settings, Currencies), at the exchange rate of the day the customer signed it. Until that day has passed, or with no date, today''s rate is used. Empty when the currency has no rate.',
     'The amount in the base currency (Settings > Currencies), at the exchange rate of the day the customer signed it. Until that day has passed, or with no date, today''s rate is used. Empty when the currency has no rate.'),
    ('The amount in the base currency (Settings, Currencies), at the exchange rate of its due date. Until that day has passed, or with no date, today''s rate is used. Empty when the currency has no rate.',
     'The amount in the base currency (Settings > Currencies), at the exchange rate of its due date. Until that day has passed, or with no date, today''s rate is used. Empty when the currency has no rate.'),
    ('The amount in the base currency (Settings, Currencies), at the exchange rate of the day it was created. Until that day has passed, or with no date, today''s rate is used. Empty when the currency has no rate.',
     'The amount in the base currency (Settings > Currencies), at the exchange rate of the day it was created. Until that day has passed, or with no date, today''s rate is used. Empty when the currency has no rate.'),
    ('Your product lines. Add your own in Settings, Properties.',
     'Your product lines. Add your own in Settings > Properties.')
  ), changed as (
    update meta.pc_0002 p
    set description = f.new_text
    from fix f
    where p.description = f.old_text
    returning p.object_type_id, p.api_name
  )
  select coalesce(jsonb_agg(jsonb_build_object('object', object_type_id, 'names', names) order by object_type_id), '[]')
  into v_changed
  from (select object_type_id, jsonb_agg(api_name order by api_name) as names from changed group by object_type_id) s;

  for v_obj in select * from jsonb_array_elements(v_changed) loop
    perform meta._log_change('update_property', v_obj->>'object', null,
      jsonb_build_object('description', v_obj->'names'));
  end loop;
end $$;
