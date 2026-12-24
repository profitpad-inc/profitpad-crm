-- A contact who asks for no more texts in their own words ("please stop
-- texting me") is marked for a person to decide (api/src/sms/opt-out.ts). Only
-- the word STOP opts them out by itself.

select set_config('crm.actor', 'system:migration', true);

select meta.create_property(
  p_object => 'contacts', p_api_name => 'sms_stop_asked', p_label => 'May want texts to stop', p_type => 'dropdown',
  p_options => '{"single_value": true}',
  p_dropdown_options => '[{"api_value": "true", "label": "Yes"}, {"api_value": "false", "label": "No"}]',
  p_description => 'Yes: a reply seems to ask for no more texts, without being the word STOP. Decide on the SMS tab: opt them out or keep texting.', p_is_native => true);
