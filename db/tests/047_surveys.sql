-- Surveys (0193): form type, submission score columns, latest scores on
-- contacts, companies (through their contacts) and tickets. Rolled back.
\set ON_ERROR_STOP 1
begin;

create function meta._t047_settle() returns void language plpgsql as $$
begin
  for i in 1..20 loop
    while meta.process_calc_queue(1000) > 0 loop end loop;
    exit when not exists (select 1 from meta.calc_chain_notes);
    perform meta.expand_calc_chains(100000);
  end loop;
end $$;

do $t$
declare
  v_form text;
  v_co text;
  v_ct text;
  v_tk text;
  v_s1 text;
  v_s2 text;
  v_s3 text;
begin
  perform set_config('crm.actor', 'test', true);
  delete from meta.calc_chain_notes;

  insert into crm.pc_0052 (name) values ('Plain form') returning pc_0052_id into v_form;
  if (select form_type from crm.pc_0052 where pc_0052_id = v_form) is distinct from '{standard}' then
    raise exception 'a new form is a standard form by default';
  end if;

  insert into crm.pc_0011 (name) values ('Survey Co') returning pc_0011_id into v_co;
  insert into crm.pc_0010 (first_name) values ('Sam') returning pc_0010_id into v_ct;
  insert into crm.pc_0013 (name) values ('Printer broke') returning pc_0013_id into v_tk;
  perform meta.associate('pc_0010', v_ct, 'pc_0011', v_co);

  insert into crm.pc_0053 (name, form_id, submitted_at, survey_type, score, score_group)
    values ('NPS 1', v_form, now() - interval '2 days', '{nps}', 6, '{detractor}') returning pc_0053_id into v_s1;
  insert into crm.pc_0053 (name, form_id, submitted_at, survey_type, score, score_group, comment)
    values ('NPS 2', v_form, now() - interval '1 day', '{nps}', 9, '{promoter}', 'Great') returning pc_0053_id into v_s2;
  insert into crm.pc_0053 (name, form_id, submitted_at, survey_type, score, score_group)
    values ('CSAT', v_form, now(), '{csat}', 2, '{dissatisfied}') returning pc_0053_id into v_s3;
  perform meta.associate('pc_0053', v_s1, 'pc_0010', v_ct);
  perform meta.associate('pc_0053', v_s2, 'pc_0010', v_ct);
  perform meta.associate('pc_0053', v_s3, 'pc_0010', v_ct);
  perform meta.associate('pc_0053', v_s3, 'pc_0013', v_tk);
  perform meta._t047_settle();

  if (select latest_nps_score from crm.pc_0010 where pc_0010_id = v_ct) is distinct from 9 then
    raise exception 'contact latest NPS is the newest answer';
  end if;
  if (select latest_csat_score from crm.pc_0010 where pc_0010_id = v_ct) is distinct from 2 then
    raise exception 'contact latest CSAT';
  end if;
  if (select latest_nps_at is null from crm.pc_0010 where pc_0010_id = v_ct) then
    raise exception 'contact latest NPS time';
  end if;
  if (select latest_nps_score from crm.pc_0011 where pc_0011_id = v_co) is distinct from 9 then
    raise exception 'company latest NPS comes through its contacts';
  end if;
  if (select csat_score from crm.pc_0013 where pc_0013_id = v_tk) is distinct from 2 then
    raise exception 'ticket CSAT score';
  end if;

  -- archiving the newest answer falls back to the one before
  perform meta.set_record_status('pc_0053', array[v_s2], 'archived');
  perform meta._t047_settle();
  if (select latest_nps_score from crm.pc_0010 where pc_0010_id = v_ct) is distinct from 6 then
    raise exception 'an archived answer no longer counts';
  end if;

  raise notice 'ok surveys';
end
$t$;

rollback;
