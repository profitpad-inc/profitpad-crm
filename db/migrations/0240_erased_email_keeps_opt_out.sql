-- An address on the suppression list stays opted out when it comes back through
-- a public form or a booking too: anyone can type someone else's address there
-- (0182 took it off the list). The answers are saved as before; staff opt the
-- person back in with a reason. Only addresses new on the contact are checked,
-- so that choice holds when the list of addresses is edited later.
select set_config('crm.actor', 'system:migration', true);

create or replace function meta.tg_erased_email_check() returns trigger
  language plpgsql security definer
  set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_hashes text[];
begin
  if new.record_status = 'deleted' or new.email is null or jsonb_typeof(new.email) <> 'array' then return new; end if;
  if tg_op = 'UPDATE' and new.email is not distinct from old.email then return new; end if;
  if not exists (select 1 from auth.erased_emails) then return new; end if;
  select array_agg(meta.email_hash(j ->> 'value')) into v_hashes
  from jsonb_array_elements(new.email) j where coalesce(btrim(j ->> 'value'), '') <> '';
  if tg_op = 'UPDATE' and jsonb_typeof(old.email) = 'array' then
    select array_agg(h) into v_hashes from unnest(v_hashes) h
    where h not in (select meta.email_hash(j ->> 'value') from jsonb_array_elements(old.email) j where coalesce(btrim(j ->> 'value'), '') <> '');
  end if;
  if v_hashes is null or not exists (select 1 from auth.erased_emails where email_hash = any (v_hashes)) then return new; end if;
  new.email_opt_out := '{true}';
  new.email_opt_out_reason := '{erased}';
  new.email_opt_out_at := coalesce(new.email_opt_out_at, now());
  return new;
end $$;
