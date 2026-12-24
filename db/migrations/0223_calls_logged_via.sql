-- Phone calls made or taken in the CRM (calling, 0214) say so in Logged via,
-- which only calendar meetings filled in. Calls already made get it too.
-- Recording URL now also holds the CRM's own address of a call's recording; the
-- API fills it in for earlier calls when it starts (api/src/calling/check.ts),
-- since only it knows that address.

select meta.add_option('calls', 'logged_via', 'calling', 'CRM phone call');

update crm.pc_0030 set logged_via = '{calling}'
where twilio_sid is not null and logged_via is null and record_status in ('active', 'archived');

update meta.pc_0002 set description = 'How the call or meeting came into the CRM. Empty when someone logged it by hand.'
where object_type_id = 'pc_0030' and api_name = 'logged_via';
update meta.pc_0002 set description = 'Link to the recording: a phone call''s opens it from the CRM, for people signed in who may see the call; a meeting''s comes from the meeting provider.'
where object_type_id = 'pc_0030' and api_name = 'recording_url';
select meta._log_change('update_property', 'pc_0030', null, '{"description": ["logged_via", "recording_url"]}');
