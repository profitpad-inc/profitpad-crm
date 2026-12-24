-- A call's Outcome can be changed by hand: Twilio cannot tell a person from
-- their voicemail, so it is sometimes wrong. The CRM leaves an outcome a
-- person picked alone (api/src/calling/voicemail.ts).

select set_config('crm.actor', 'system:migration', true);

update meta.pc_0002 set read_only = false where object_type_id = 'pc_0030' and api_name = 'call_outcome';
select meta._log_change('update_property', 'pc_0030', null, '{"read_only": {"call_outcome": false}}');
