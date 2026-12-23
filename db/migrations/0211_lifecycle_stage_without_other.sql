-- Contacts: "Other" is no longer one of the lifecycle stages the CRM ships
-- with (the user's request, 2026-12-23). Where no contact has it, as on a new
-- install, it is deleted. Where contacts do, it is archived: they keep it, and
-- the dropdown stops offering it. An option someone renamed is left alone.

select set_config('crm.actor', 'system:migration', true);

do $$
begin
  if not exists (
    select 1 from meta.pc_0003 o join meta.pc_0002 p on p.pc_0002_id = o.property_id
    where p.object_type_id = 'pc_0010' and p.api_name = 'lifecycle_stage'
      and o.api_value = 'other' and o.label = 'Other'
  ) then
    return;
  end if;
  begin
    perform meta.delete_option('contacts', 'lifecycle_stage', 'other');
  exception when object_in_use then -- 55006: records still have it
    perform meta.update_option(p_object => 'contacts', p_api_name => 'lifecycle_stage',
      p_api_value => 'other', p_record_status => 'archived');
  end;
end $$;
