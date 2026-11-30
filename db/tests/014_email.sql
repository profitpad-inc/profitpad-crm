-- Email through Postmark (0094): campaign associations, the outbox and event log,
-- and the new emails and contacts properties.
-- Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;

do $t$
declare
  v_tpl text;
  v_tpl2 text;
  v_camp text;
  v_email text;
  v_contact text;
  v_n int;
  v_step bigint;
  v_step2 bigint;
  v_var bigint;
begin
  perform set_config('crm.actor', 'test', true);

  insert into crm.pc_0051 (name) values ('Newsletter') returning pc_0051_id into v_tpl;
  insert into crm.pc_0051 (name) values ('Other') returning pc_0051_id into v_tpl2;
  insert into crm.pc_0058 (name) values ('November news') returning pc_0058_id into v_camp;
  insert into crm.pc_0010 (name, email) values ('Ann', '[{"value": "ann@example.com"}]') returning pc_0010_id into v_contact;
  insert into crm.pc_0031 (name, direction, status, stream, provider_message_id, reply_token)
  values ('November news', '{outbound}', '{queued}', '{broadcast}', 'pm-1', 'tok1') returning pc_0031_id into v_email;

  -- associations
  if not meta.association_allowed('pc_0058', 'pc_0051') then raise exception 'campaigns associate with templates'; end if;
  if not meta.association_allowed('pc_0031', 'pc_0058') then raise exception 'campaigns associate with emails'; end if;
  if meta.association_allowed('pc_0051', 'pc_0010') then raise exception 'templates still associate with nothing else'; end if;
  if meta.association_allowed('pc_0058', 'pc_0010') then raise exception 'campaigns do not associate with contacts'; end if;
  if not meta.association_system_only('pc_0058', 'pc_0031') then raise exception 'only the system associates campaigns and emails'; end if;
  if not meta.association_allowed('pc_0031', 'pc_0010') then raise exception 'emails still associate with contacts'; end if;

  perform meta.associate('email_campaigns', v_camp, 'email_templates', v_tpl);
  -- 0165: a campaign may be associated with several templates (one per variant in use)
  perform meta.associate('email_campaigns', v_camp, 'email_templates', v_tpl2);
  perform meta.associate('emails', v_email, 'email_campaigns', v_camp);
  perform meta.associate('emails', v_email, 'contacts', v_contact);

  -- properties
  select count(*) into v_n from meta.pc_0002
  where object_type_id = 'pc_0031' and read_only and api_name in ('provider_message_id', 'open_count', 'replied_at');
  if v_n <> 3 then raise exception 'emails tracking properties are read-only'; end if;
  select count(*) into v_n from meta.pc_0003 o join meta.pc_0002 p on p.pc_0002_id = o.property_id
  where p.object_type_id = 'pc_0031' and p.api_name = 'status' and o.api_value in ('queued', 'delivered', 'complained');
  if v_n <> 3 then raise exception 'new email statuses'; end if;
  update crm.pc_0010 set email_opt_out = '{true}', email_opt_out_reason = '{unsubscribed}' where pc_0010_id = v_contact;

  -- reply tokens are unique
  begin
    insert into crm.pc_0031 (name, reply_token) values ('Dup', 'tok1');
    raise exception 'reply tokens are unique';
  exception when unique_violation then null;
  end;

  -- 0165: a new campaign has email 1 with variant A
  select s.id, v.id into v_step, v_var from auth.email_campaign_steps s join auth.email_campaign_variants v on v.step_id = s.id
  where s.campaign_id = v_camp and s.position = 1 and v.label = 'A';
  if v_step is null then raise exception 'a new campaign gets email 1 with variant A'; end if;
  insert into auth.email_campaign_steps (campaign_id, position, scheduled_at, audience, audience_step_id)
  values (v_camp, 2, now() + interval '1 day', 'not_opened', v_step) returning id into v_step2;
  insert into auth.email_campaign_variants (step_id, label) values (v_step2, 'A');
  begin
    insert into auth.email_campaign_steps (campaign_id, position) values (v_camp, 2);
    raise exception 'one email per position';
  exception when unique_violation then null;
  end;
  begin
    insert into auth.email_campaign_steps (campaign_id, position, audience) values (v_camp, 3, 'not_clicked');
    raise exception 'a follow-up condition names an earlier email';
  exception when check_violation then null;
  end;
  begin
    insert into auth.email_campaign_variants (step_id, label) values (v_step, 'F');
    raise exception 'at most five variants, A to E';
  exception when check_violation then null;
  end;

  -- outbox: one row per email (step) and contact
  insert into auth.email_outbox (campaign_id, step_id, variant_id, contact_id, email) values (v_camp, v_step, v_var, v_contact, 'ann@example.com');
  begin
    insert into auth.email_outbox (campaign_id, step_id, variant_id, contact_id, email) values (v_camp, v_step, v_var, v_contact, 'ann@example.com');
    raise exception 'one outbox row per email and contact';
  exception when unique_violation then null;
  end;
  -- the same contact gets email 2; held for a winner has no variant yet
  insert into auth.email_outbox (campaign_id, step_id, contact_id, email, status) values (v_camp, v_step2, v_contact, 'ann@example.com', 'held');
  begin
    insert into auth.email_outbox (campaign_id, step_id, contact_id, email) values (v_camp, v_step, v_tpl, 'x@example.com');
    raise exception 'a queued row needs a variant';
  exception when check_violation then null;
  end;

  -- events: a retried webhook call is recorded once
  insert into auth.email_events (event_key, record_type, payload) values ('trace-1', 'Open', '{}') on conflict do nothing;
  insert into auth.email_events (event_key, record_type, payload) values ('trace-1', 'Open', '{}') on conflict do nothing;
  select count(*) into v_n from auth.email_events where event_key = 'trace-1';
  if v_n <> 1 then raise exception 'events are kept once'; end if;

  -- settings has its one row
  select count(*) into v_n from auth.email_settings;
  if v_n <> 1 then raise exception 'one email settings row'; end if;

  -- 0151: opt-out reasons for Postmark refusals and repeated soft bounces
  select count(*) into v_n from meta.pc_0003 o join meta.pc_0002 p on p.pc_0002_id = o.property_id
  where p.object_type_id = 'pc_0010' and p.api_name = 'email_opt_out_reason' and o.api_value in ('suppressed', 'soft_bounces');
  if v_n <> 2 then raise exception 'opt-out reasons suppressed and soft_bounces'; end if;
  update crm.pc_0010 set email_opt_out_reason = '{soft_bounces}' where pc_0010_id = v_contact;
  insert into auth.email_soft_bounces (email, count) values ('ann@example.com', 1);
  begin
    insert into auth.email_soft_bounces (email, count) values ('Ann@Example.com', 1);
    raise exception 'soft bounce addresses are lower case';
  exception when check_violation then null;
  end;

  -- 0157: subscription types are one shared list behind two dropdowns
  select count(*) into v_n from meta.option_list_members m join meta.option_lists l on l.id = m.list_id
  join meta.pc_0002 p on p.pc_0002_id = m.property_id
  where l.api_name = 'email_subscription_types'
    and ((p.object_type_id = 'pc_0010' and p.api_name = 'email_unsubscribed_topics') or (p.object_type_id = 'pc_0058' and p.api_name = 'subscription_type'));
  if v_n <> 2 then raise exception 'both subscription type dropdowns share the list'; end if;
  perform meta.add_option('contacts', 'email_unsubscribed_topics', 'newsletter', 'Newsletter', null, 'Monthly news');
  perform meta.add_option('contacts', 'email_unsubscribed_topics', 'events', 'Events');
  select count(*) into v_n from meta.pc_0003 o join meta.pc_0002 p on p.pc_0002_id = o.property_id
  where p.object_type_id = 'pc_0058' and p.api_name = 'subscription_type' and o.api_value in ('newsletter', 'events');
  if v_n <> 2 then raise exception 'a type added on contacts reaches campaigns'; end if;
  update crm.pc_0058 set subscription_type = '{newsletter}' where pc_0058_id = v_camp;
  update crm.pc_0010 set email_unsubscribed_topics = '{newsletter,events}' where pc_0010_id = v_contact;
  begin
    update crm.pc_0058 set subscription_type = '{newsletter,events}' where pc_0058_id = v_camp;
    raise exception 'a campaign has one subscription type';
  exception when others then
    if sqlerrm = 'a campaign has one subscription type' then raise; end if;
  end;
  begin
    update crm.pc_0010 set email_unsubscribed_topics = '{nope}' where pc_0010_id = v_contact;
    raise exception 'unknown subscription types are refused';
  exception when others then
    if sqlerrm = 'unknown subscription types are refused' then raise; end if;
  end;
end
$t$;

rollback;
\echo all email tests passed
