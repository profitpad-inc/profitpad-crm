-- County, an optional part of the built-in address on contacts and companies.
--
-- An address is still one property per part (street 1, street 2, city,
-- state/province, zip/postal code, county, country), tied together by an
-- address group (auth.address_settings.groups, defaults in api/src/address.ts).
-- The CRM shows and edits each group as one Address field. County is filled
-- by an address picked from suggestions and by territory routing from the
-- zip; people can also type it.
--
-- Skipped on an object that already has a property named address_county.

do $$
declare
  v_object text;
  v_whose text;
begin
  foreach v_object in array array['contacts', 'companies'] loop
    if exists (
      select 1 from meta.pc_0002 p join meta.pc_0001 o on o.object_type_id = p.object_type_id
      where o.api_name = v_object and p.api_name = 'address_county'
    ) then
      continue;
    end if;
    v_whose := case v_object when 'contacts' then 'contact''s' else 'company''s' end;
    perform meta.create_property(
      p_object => v_object, p_api_name => 'address_county', p_label => 'County', p_type => 'text',
      p_options => '{"single_line": true}',
      p_description => format('County of the %s address. Optional; filled from the zip when an address is picked or routed.', v_whose),
      p_is_native => true);
  end loop;
end $$;
