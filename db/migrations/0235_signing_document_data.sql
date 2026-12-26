-- The record data a signed document was drawn from (api/src/signing.ts,
-- docs/signing.md). The template's code was already copied when the document
-- was fixed, but the values in it were read again each time, so a deal edited
-- between two signatures changed what the first signer had signed. Now the
-- values the first signer saw are kept when they sign, and every later signer
-- and the signed PDF are drawn from them. Signatures, signing dates and
-- signing fields are still read as they are.

select set_config('crm.actor', 'system:migration', true);

-- Not a property of the request: it holds what the request's owner may read,
-- which is more than everyone who can open the request may. The API only adds
-- a row, it never changes one.
create table auth.signing_document_data (
  request_id text primary key check (request_id ~ '^[0-9a-f]{10}$'),
  -- JSON as text, so the keys keep their order and the page draws the same
  data text not null,
  created_at timestamptz not null default now()
);
grant select, insert on auth.signing_document_data to pc_api;

-- It goes with a request that is deleted (its row stays, marked deleted).
create function meta.tg_signing_document_data_forget() returns trigger
  language plpgsql security definer
  set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
begin
  delete from auth.signing_document_data where request_id = new.pc_0067_id;
  return null;
end $$;
revoke all on function meta.tg_signing_document_data_forget() from public;
create trigger signing_document_data_forget after update of record_status on crm.pc_0067
  for each row when (new.record_status = 'deleted') execute function meta.tg_signing_document_data_forget();
