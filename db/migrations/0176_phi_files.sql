-- Files that hold health information (PHI), api/src/files.ts.
--
-- files.contains_phi ("Contains PHI", Yes/No) marks a file as PHI. A PHI file
-- belongs to the contacts it is associated with and opens only for:
--   - users whose role has phi_files = 'contacts' ("Open PHI files") and who
--     can read every contact the file is associated with (owner, team and
--     sharing rules, as for the contact itself)
--   - the user who uploaded it, while it is associated with no contact (so
--     they can associate it)
--   - users whose Super Admin role has phi_files = 'any' ("Open any PHI file")
-- Nothing else opens it: not the files object's own access, not file
-- properties of other records, not a Super Admin role without the option,
-- not keys without a user. PHI files never get public links, and custom view
-- queries never see them. The flag is read-only through the record API; the
-- API sets it (POST /v1/files/uploads, PUT /v1/files/{id}/phi).

select set_config('crm.actor', 'system:migration', true);

select meta.create_property(
  p_object => 'files', p_api_name => 'contains_phi', p_label => 'Contains PHI', p_type => 'dropdown',
  p_options => '{"single_value": true}',
  p_dropdown_options => '[{"api_value": "true", "label": "Yes"}, {"api_value": "false", "label": "No"}]',
  p_description => 'Yes: the file holds health information. It opens only for people whose role may open PHI files and who can read every contact it is associated with.',
  p_is_native => true);

update meta.pc_0002 set read_only = true where object_type_id = 'pc_0050' and api_name = 'contains_phi';
select meta._log_change('update_property', 'pc_0050', null, '{"read_only": ["contains_phi"]}');

create index pc_0050_contains_phi on crm.pc_0050 (pc_0050_id) where contains_phi = '{true}';

-- what a role may do with PHI files
alter table auth.roles add column phi_files text not null default 'none'
  check (phi_files in ('none', 'contacts', 'any'));
alter table auth.roles add constraint roles_phi_files_kind
  check ((phi_files = 'any' and is_admin) or (phi_files = 'contacts' and not is_admin) or phi_files = 'none');

-- Custom view queries never see PHI files: the files policy gets one more
-- condition. meta.refresh_rls (0123, patched by 0145) is patched the same way.
do $m$
declare
  v_def text;
  v_new text;
begin
  v_def := pg_get_functiondef('meta.refresh_rls(text)'::regprocedure);
  v_new := replace(v_def,
    $s$  execute format('alter table crm.%I enable row level security', p_code);$s$,
    $s$  -- PHI files never reach custom views (0176)
  if p_code = 'pc_0050' and exists (select 1 from meta.pc_0002 where object_type_id = 'pc_0050' and api_name = 'contains_phi') then
    v_using := format('(%s) and not coalesce(contains_phi, ''{}'') @> ''{true}''', v_using);
  end if;
  execute format('alter table crm.%I enable row level security', p_code);$s$);
  if v_new = v_def then raise exception 'refresh_rls patch did not apply'; end if;
  execute v_new;
end $m$;

select meta.refresh_rls('pc_0050');
