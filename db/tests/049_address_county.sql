-- County, an optional address part on contacts and companies (0196): the
-- property exists as single-line text and shows in the generated views.
-- Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;

do $$
declare
  v_object text;
  v_type text;
  v_options jsonb;
begin
  foreach v_object in array array['contacts', 'companies'] loop
    select p.type, p.options into v_type, v_options
    from meta.pc_0002 p join meta.pc_0001 o on o.object_type_id = p.object_type_id
    where o.api_name = v_object and p.api_name = 'address_county' and p.record_status = 'active';
    if v_type is distinct from 'text' then
      raise exception '% has no text property address_county (got %)', v_object, v_type;
    end if;
    if v_options ->> 'single_line' is distinct from 'true' then
      raise exception '% address_county is not single line', v_object;
    end if;
  end loop;
  perform address_county from crm.contacts limit 0;
  perform address_county from crm.companies limit 0;
end $$;

rollback;
