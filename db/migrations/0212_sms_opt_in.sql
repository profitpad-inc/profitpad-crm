-- Agreeing to text messages. Every form that asks for a phone number shows an
-- optional consent box (api/src/sms/consent.ts); ticking it sets these on the
-- contact. The form submission keeps the exact words the visitor agreed to,
-- the page, the time and the IP address.

select set_config('crm.actor', 'system:migration', true);

select meta.create_property(
  p_object => 'contacts', p_api_name => 'sms_opt_in', p_label => 'Agreed to text messages', p_type => 'dropdown',
  p_options => '{"single_value": true}',
  p_dropdown_options => '[{"api_value": "true", "label": "Yes"}, {"api_value": "false", "label": "No"}]',
  p_description => 'Yes: the contact ticked the text message box on a form (the form submission has the words they agreed to), or agreed some other way and it was set by hand. A STOP reply sets it to No.', p_is_native => true);
select meta.create_property(
  p_object => 'contacts', p_api_name => 'sms_opt_in_at', p_label => 'Agreed to texts at', p_type => 'datetime',
  p_description => 'When the contact last agreed to text messages on a form.', p_is_native => true);

update meta.pc_0002 set read_only = true where object_type_id = 'pc_0010' and api_name = 'sms_opt_in_at';
select meta._log_change('update_property', 'pc_0010', null, '{"read_only": ["sms_opt_in_at"]}');
