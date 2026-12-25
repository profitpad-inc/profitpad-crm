-- What a payment was made for (0228): the quote or invoice the public page
-- associated it with, not one associated later. Rolled back.
\set ON_ERROR_STOP 1
begin;
do $t$
declare
  v_pay text;
  v_inv text;
  v_other text;
  v_quote text;
  v record;
begin
  perform set_config('crm.actor', 'public', true);
  perform set_config('crm.source', 'public_page', true);
  insert into crm.pc_0023 (name, status) values ('A', '{open}') returning pc_0023_id into v_inv;
  insert into crm.pc_0023 (name, status) values ('B', '{open}') returning pc_0023_id into v_other;
  insert into crm.pc_0022 (name) values ('Q') returning pc_0022_id into v_quote;
  insert into crm.pc_0024 (name, status, method, purpose) values ('P', '{pending}', '{etransfer}', '{invoice}') returning pc_0024_id into v_pay;
  perform meta.associate('payments', v_pay, 'invoices', v_inv);
  perform set_config('crm.actor', 'user:0000000001', true);
  perform meta.associate('payments', v_pay, 'invoices', v_other);
  set local role pc_api;
  select * into v from auth.original_payment_target(v_pay);
  if v.object is distinct from 'invoices' or v.record_id is distinct from v_inv or v.purpose is distinct from 'invoice' then
    raise exception 'wrong original: %', v;
  end if;
  insert into auth.payment_targets (payment_id, object, record_id, purpose) values (v_pay, v.object, v.record_id, v.purpose);
  reset role;
  if has_column_privilege('pc_api', 'auth.payment_targets', 'record_id', 'UPDATE') then raise exception 'targets must not change once made'; end if;

  -- a quote keeps the purpose it was made with
  perform set_config('crm.actor', 'public', true);
  insert into crm.pc_0024 (name, status, method, purpose) values ('P2', '{pending}', '{etransfer}', '{quote_deposit}') returning pc_0024_id into v_pay;
  perform meta.associate('payments', v_pay, 'quotes', v_quote);
  update crm.pc_0024 set purpose = '{quote_full}' where pc_0024_id = v_pay;
  select * into v from auth.original_payment_target(v_pay);
  if v.object is distinct from 'quotes' or v.purpose is distinct from 'quote_deposit' then raise exception 'wrong quote purpose: %', v; end if;

  -- made by hand: not certain
  perform set_config('crm.actor', 'user:0000000001', true);
  insert into crm.pc_0024 (name, status, method, purpose) values ('P3', '{pending}', '{etransfer}', '{invoice}') returning pc_0024_id into v_pay;
  perform meta.associate('payments', v_pay, 'invoices', v_inv);
  if exists (select 1 from auth.original_payment_target(v_pay)) then raise exception 'a payment added by hand has an original'; end if;

  begin
    insert into auth.payment_targets (payment_id, object, record_id, purpose) values (v_pay, 'invoices', v_inv, 'quote_full');
    raise exception 'an invoice took a quote purpose';
  exception when check_violation then null;
  end;
  insert into auth.payment_targets (payment_id) values (v_pay);
  raise notice 'ok 068 payment targets';
end $t$;
rollback;
