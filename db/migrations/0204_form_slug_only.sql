-- Forms: the page address (slug) is the only key (the user's request,
-- 2026-12-04). A new form gets a random one (16 bytes as 32 hex characters,
-- api/src/forms.ts) that the user can edit; the random public_key property is
-- removed from forms. Quotes, invoices and booking pages keep theirs.
--
-- Every form without a page address gets a random one. A key cannot become
-- the address (it may hold capitals and underscores, which an address may
-- not), so links and snippets that used a form's key stop working; links
-- that used its address keep working.

select set_config('crm.actor', 'system:migration', true);

do $$
begin
  perform set_config('crm.skip_history', 'on', true);
  update crm.pc_0052
     set slug = md5(pc_0052_id || coalesce(public_key, '') || random()::text || clock_timestamp()::text)
   where slug is null or btrim(slug) = '';
  perform set_config('crm.skip_history', '', true);
end $$;

-- saved tables of forms stop showing the column
update ui.views v set columns = coalesce((
  select jsonb_agg(c order by n) from jsonb_array_elements(v.columns) with ordinality as e(c, n)
  where c->>'property' is distinct from 'public_key'
), '[]'::jsonb)
where object_type_id = 'pc_0052' and v.columns @> '[{"property": "public_key"}]'::jsonb;

select meta.archive_property('forms', 'public_key');
select meta.delete_property('forms', 'public_key', 'public_key');
