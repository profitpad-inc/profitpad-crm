-- A contact's name: the preferred name stands in for the first name only, so
-- "Preferred Last" (it used to replace the whole name). Then first and last,
-- then the email, then the phone, as before.
--
-- Only changed where the name is still the built-in calculation, so a
-- workspace that wrote its own name formula keeps it. Every contact's name is
-- worked out again in the background (meta.enqueue_calcs).

do $$
begin
  if exists (
    select 1 from meta.properties
    where object_type_id = 'pc_0010' and api_name = 'name'
      and calc_sql = 'coalesce(nullif(r.preferred_name, ''''), nullif(concat_ws('' '', nullif(r.first_name, ''''), nullif(r.last_name, '''')), ''''), nullif(r.email, ''''), nullif(r.phone, ''''))'
  ) then
    perform meta.update_calculation(
      p_object => 'pc_0010',
      p_api_name => 'name',
      p_calc_sql => 'coalesce(nullif(concat_ws('' '', coalesce(nullif(r.preferred_name, ''''), nullif(r.first_name, '''')), nullif(r.last_name, '''')), ''''), nullif(r.email, ''''), nullif(r.phone, ''''))'
    );
  end if;
end $$;

-- the description said the preferred name was the whole name; only where it is still the built-in text
do $$
begin
  if exists (select 1 from meta.properties where object_type_id = 'pc_0010' and api_name = 'preferred_name'
             and description = 'The name the contact goes by. When set, it is their name.') then
    perform meta.update_property(
      p_object => 'pc_0010',
      p_api_name => 'preferred_name',
      p_description => 'The first name the contact goes by. When set, their name is the preferred name and the last name.'
    );
  end if;
end $$;
