-- NPS and CSAT surveys, built on forms (api/src/forms.ts, api/src/surveys.ts).
--
-- A form's type is picked when it is made: a custom form, a CSAT survey or an
-- NPS survey. A survey's definition always starts with its score question
-- (field "score", type "rating"); the API checks that its definition matches
-- the type and refuses to change the type later, so a form's scores never mix.
--
-- Each answer to a survey is a form submission with real columns for the
-- type, score, score group and comment, so lists, filters, reports and
-- automation triggers can use them. Contacts, companies and tickets get the
-- latest scores as calculations.

-- ---- forms (pc_0052) -------------------------------------------------------------

select meta.create_property(
  p_object => 'forms', p_api_name => 'form_type', p_label => 'Form type', p_type => 'dropdown',
  p_options => '{"single_value": true}',
  p_dropdown_options => '[{"api_value": "custom", "label": "Custom form"}, {"api_value": "csat", "label": "CSAT survey"}, {"api_value": "nps", "label": "NPS survey"}]',
  p_description => 'Custom form, CSAT survey (1 to 5 satisfaction) or NPS survey (0 to 10 likely to recommend). Picked when the form is made; it cannot change later.',
  p_is_native => true);

-- existing forms are custom forms; the default (which also makes the type
-- required) is set only after they have one
update crm.pc_0052 set form_type = '{custom}' where form_type is null;
select meta.update_property(p_object => 'forms', p_api_name => 'form_type',
  p_options => '{"single_value": true, "default_value": "custom"}');

-- ---- form submissions (pc_0053) ----------------------------------------------------

select meta.create_property(
  p_object => 'form_submissions', p_api_name => 'survey_type', p_label => 'Survey type', p_type => 'dropdown',
  p_options => '{"single_value": true}',
  p_dropdown_options => '[{"api_value": "csat", "label": "CSAT"}, {"api_value": "nps", "label": "NPS"}]',
  p_description => 'CSAT or NPS when the submission answers a survey; empty for other forms. Set by the API.',
  p_is_native => true);
select meta.create_property(
  p_object => 'form_submissions', p_api_name => 'score', p_label => 'Score', p_type => 'number',
  p_options => '{"decimals": 0, "min": 0, "max": 10}',
  p_description => 'The survey score: 0 to 10 for NPS, 1 to 5 for CSAT. Set by the API.',
  p_is_native => true);
select meta.create_property(
  p_object => 'form_submissions', p_api_name => 'score_group', p_label => 'Score group', p_type => 'dropdown',
  p_options => '{"single_value": true}',
  p_dropdown_options => '[{"api_value": "promoter", "label": "Promoter"}, {"api_value": "passive", "label": "Passive"}, {"api_value": "detractor", "label": "Detractor"}, {"api_value": "satisfied", "label": "Satisfied"}, {"api_value": "neutral", "label": "Neutral"}, {"api_value": "dissatisfied", "label": "Dissatisfied"}]',
  p_description => 'NPS: promoter (9 or 10), passive (7 or 8), detractor (0 to 6). CSAT: satisfied (4 or 5), neutral (3), dissatisfied (1 or 2). Set by the API.',
  p_is_native => true);
select meta.create_property(
  p_object => 'form_submissions', p_api_name => 'comment', p_label => 'Comment', p_type => 'text',
  p_description => 'What the person wrote with their survey score. Set by the API.',
  p_is_native => true);

create index pc_0053_survey_form_idx on crm.pc_0053 (form_id, submitted_at desc) where survey_type is not null;

-- ---- contacts (pc_0010): latest scores ----------------------------------------------

select meta.create_property(
  p_object => 'contacts', p_api_name => 'latest_nps_score', p_label => 'Latest NPS score', p_type => 'calculation',
  p_options => '{"decimals": 0}',
  p_calc_sql => '(select s.score from crm.associations_both a join reporting.form_submissions s on s.pc_0053_id = a.other_record_id where a.object_type_id = ''pc_0010'' and a.record_id = r.pc_0010_id and a.other_object_type_id = ''pc_0053'' and s.survey_type = ''nps'' and s.score is not null order by s.submitted_at desc nulls last, s.pc_0053_id desc limit 1)',
  p_calc_output_type => 'number',
  p_description => 'The contact''s newest NPS answer (0 to 10), from any NPS survey.',
  p_is_native => true);
select meta.create_property(
  p_object => 'contacts', p_api_name => 'latest_nps_at', p_label => 'Latest NPS answered at', p_type => 'calculation',
  p_calc_sql => '(select s.submitted_at from crm.associations_both a join reporting.form_submissions s on s.pc_0053_id = a.other_record_id where a.object_type_id = ''pc_0010'' and a.record_id = r.pc_0010_id and a.other_object_type_id = ''pc_0053'' and s.survey_type = ''nps'' and s.score is not null order by s.submitted_at desc nulls last, s.pc_0053_id desc limit 1)',
  p_calc_output_type => 'datetime',
  p_description => 'When the contact last answered an NPS survey. Filter lists on it to avoid asking too often.',
  p_is_native => true);
select meta.create_property(
  p_object => 'contacts', p_api_name => 'latest_csat_score', p_label => 'Latest CSAT score', p_type => 'calculation',
  p_options => '{"decimals": 0}',
  p_calc_sql => '(select s.score from crm.associations_both a join reporting.form_submissions s on s.pc_0053_id = a.other_record_id where a.object_type_id = ''pc_0010'' and a.record_id = r.pc_0010_id and a.other_object_type_id = ''pc_0053'' and s.survey_type = ''csat'' and s.score is not null order by s.submitted_at desc nulls last, s.pc_0053_id desc limit 1)',
  p_calc_output_type => 'number',
  p_description => 'The contact''s newest CSAT answer (1 to 5), from any CSAT survey.',
  p_is_native => true);
select meta.create_property(
  p_object => 'contacts', p_api_name => 'latest_csat_at', p_label => 'Latest CSAT answered at', p_type => 'calculation',
  p_calc_sql => '(select s.submitted_at from crm.associations_both a join reporting.form_submissions s on s.pc_0053_id = a.other_record_id where a.object_type_id = ''pc_0010'' and a.record_id = r.pc_0010_id and a.other_object_type_id = ''pc_0053'' and s.survey_type = ''csat'' and s.score is not null order by s.submitted_at desc nulls last, s.pc_0053_id desc limit 1)',
  p_calc_output_type => 'datetime',
  p_description => 'When the contact last answered a CSAT survey.',
  p_is_native => true);

-- ---- companies (pc_0011): newest answer of any of its contacts, or about the company itself

select meta.create_property(
  p_object => 'companies', p_api_name => 'latest_nps_score', p_label => 'Latest NPS score', p_type => 'calculation',
  p_options => '{"decimals": 0}',
  p_calc_sql => '(select x.score from (select s.score, s.submitted_at, s.pc_0053_id from crm.associations_both a join reporting.form_submissions s on s.pc_0053_id = a.other_record_id where a.object_type_id = ''pc_0011'' and a.record_id = r.pc_0011_id and a.other_object_type_id = ''pc_0053'' and s.survey_type = ''nps'' and s.score is not null union all select s.score, s.submitted_at, s.pc_0053_id from crm.associations_both a join crm.associations_both b on b.object_type_id = ''pc_0010'' and b.record_id = a.other_record_id and b.other_object_type_id = ''pc_0053'' join reporting.form_submissions s on s.pc_0053_id = b.other_record_id where a.object_type_id = ''pc_0011'' and a.record_id = r.pc_0011_id and a.other_object_type_id = ''pc_0010'' and s.survey_type = ''nps'' and s.score is not null) x order by x.submitted_at desc nulls last, x.pc_0053_id desc limit 1)',
  p_calc_output_type => 'number',
  p_description => 'The newest NPS answer (0 to 10) from any of the company''s contacts, or about the company itself.',
  p_is_native => true);
select meta.create_property(
  p_object => 'companies', p_api_name => 'latest_nps_at', p_label => 'Latest NPS answered at', p_type => 'calculation',
  p_calc_sql => '(select max(x.submitted_at) from (select s.submitted_at from crm.associations_both a join reporting.form_submissions s on s.pc_0053_id = a.other_record_id where a.object_type_id = ''pc_0011'' and a.record_id = r.pc_0011_id and a.other_object_type_id = ''pc_0053'' and s.survey_type = ''nps'' and s.score is not null union all select s.submitted_at from crm.associations_both a join crm.associations_both b on b.object_type_id = ''pc_0010'' and b.record_id = a.other_record_id and b.other_object_type_id = ''pc_0053'' join reporting.form_submissions s on s.pc_0053_id = b.other_record_id where a.object_type_id = ''pc_0011'' and a.record_id = r.pc_0011_id and a.other_object_type_id = ''pc_0010'' and s.survey_type = ''nps'' and s.score is not null) x)',
  p_calc_output_type => 'datetime',
  p_description => 'When anyone at the company last answered an NPS survey.',
  p_is_native => true);
select meta.create_property(
  p_object => 'companies', p_api_name => 'latest_csat_score', p_label => 'Latest CSAT score', p_type => 'calculation',
  p_options => '{"decimals": 0}',
  p_calc_sql => '(select x.score from (select s.score, s.submitted_at, s.pc_0053_id from crm.associations_both a join reporting.form_submissions s on s.pc_0053_id = a.other_record_id where a.object_type_id = ''pc_0011'' and a.record_id = r.pc_0011_id and a.other_object_type_id = ''pc_0053'' and s.survey_type = ''csat'' and s.score is not null union all select s.score, s.submitted_at, s.pc_0053_id from crm.associations_both a join crm.associations_both b on b.object_type_id = ''pc_0010'' and b.record_id = a.other_record_id and b.other_object_type_id = ''pc_0053'' join reporting.form_submissions s on s.pc_0053_id = b.other_record_id where a.object_type_id = ''pc_0011'' and a.record_id = r.pc_0011_id and a.other_object_type_id = ''pc_0010'' and s.survey_type = ''csat'' and s.score is not null) x order by x.submitted_at desc nulls last, x.pc_0053_id desc limit 1)',
  p_calc_output_type => 'number',
  p_description => 'The newest CSAT answer (1 to 5) from any of the company''s contacts, or about the company itself.',
  p_is_native => true);
select meta.create_property(
  p_object => 'companies', p_api_name => 'latest_csat_at', p_label => 'Latest CSAT answered at', p_type => 'calculation',
  p_calc_sql => '(select max(x.submitted_at) from (select s.submitted_at from crm.associations_both a join reporting.form_submissions s on s.pc_0053_id = a.other_record_id where a.object_type_id = ''pc_0011'' and a.record_id = r.pc_0011_id and a.other_object_type_id = ''pc_0053'' and s.survey_type = ''csat'' and s.score is not null union all select s.submitted_at from crm.associations_both a join crm.associations_both b on b.object_type_id = ''pc_0010'' and b.record_id = a.other_record_id and b.other_object_type_id = ''pc_0053'' join reporting.form_submissions s on s.pc_0053_id = b.other_record_id where a.object_type_id = ''pc_0011'' and a.record_id = r.pc_0011_id and a.other_object_type_id = ''pc_0010'' and s.survey_type = ''csat'' and s.score is not null) x)',
  p_calc_output_type => 'datetime',
  p_description => 'When anyone at the company last answered a CSAT survey.',
  p_is_native => true);

-- ---- tickets (pc_0013): CSAT about the ticket ------------------------------------------

select meta.create_property(
  p_object => 'tickets', p_api_name => 'csat_score', p_label => 'CSAT score', p_type => 'calculation',
  p_options => '{"decimals": 0}',
  p_calc_sql => '(select s.score from crm.associations_both a join reporting.form_submissions s on s.pc_0053_id = a.other_record_id where a.object_type_id = ''pc_0013'' and a.record_id = r.pc_0013_id and a.other_object_type_id = ''pc_0053'' and s.survey_type = ''csat'' and s.score is not null order by s.submitted_at desc nulls last, s.pc_0053_id desc limit 1)',
  p_calc_output_type => 'number',
  p_description => 'The newest CSAT answer (1 to 5) about this ticket, from a survey sent with the ticket as what it is about.',
  p_is_native => true);
