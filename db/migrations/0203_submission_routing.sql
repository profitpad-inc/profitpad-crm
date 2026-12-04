-- Form submissions record where a form with territory routing sent the lead
-- (the user's request, 2026-12-04): the territory, the owner and the booking
-- page offered after sending. Set by the API when the submission is stored
-- (api/src/forms.ts applySubmission) and shown on the submission's activity
-- card in the record stream. Empty for forms without routing.

select set_config('crm.actor', 'system:migration', true);

select meta.create_property(
  p_object => 'form_submissions', p_api_name => 'routed_territory', p_label => 'Routed territory', p_type => 'text',
  p_options => '{"single_line": true}',
  p_description => 'The territory the form''s routing matched, or "Everywhere else" when none did. Set by the API.',
  p_is_native => true);
select meta.create_property(
  p_object => 'form_submissions', p_api_name => 'routed_owner', p_label => 'Routed owner', p_type => 'dropdown',
  p_options => '{"single_value": true, "auto_append_users": true}',
  p_description => 'The owner the form''s routing gave the contact. Set by the API.',
  p_is_native => true);
select meta.create_property(
  p_object => 'form_submissions', p_api_name => 'routed_booking_page_id', p_label => 'Routed booking page', p_type => 'text',
  p_options => '{"single_line": true}',
  p_description => 'The ID of the booking page the person was offered after sending the form. Set by the API.',
  p_is_native => true);

