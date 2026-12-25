-- The calendar event and Zoom meeting a booking made, and the key of its
-- cancel and reschedule link, written by the booking page and kept apart from
-- the call, whose fields people could change: cancelling and moving use these
-- (api/src/routes/booking.ts). The call's own copies become read only.
select set_config('crm.actor', 'system:migration', true);
update meta.pc_0002 set read_only = true where object_type_id = 'pc_0030'
  and api_name in ('manage_key', 'calendar_connection_id', 'calendar_provider', 'calendar_id',
                   'calendar_event_id', 'meeting_platform', 'external_meeting_id');
select meta._log_change('update_property', 'pc_0030', null,
  '{"read_only":["manage_key","calendar_connection_id","calendar_provider","calendar_id","calendar_event_id","meeting_platform","external_meeting_id"]}');

create table auth.call_provider_bindings (
  call_id text primary key,
  manage_key text not null unique,
  host text not null,
  -- the calendar account; email finds it again when it was disconnected and
  -- connected anew, which gives it another id
  connection_id bigint not null,
  connection_email text,
  provider text not null,
  calendar_id text,
  event_id text not null check (event_id <> ''),
  zoom_id text,
  -- null: made before this table with no Zoom account connected now
  zoom_account_id text,
  check (zoom_id is not null or zoom_account_id is null)
);
grant select, insert on auth.call_provider_bindings to pc_api;

-- Bookings already made: what the booking page wrote when it made them, from
-- the history, never what the call says now. A Zoom meeting is taken to be in
-- the account connected now; in another one Zoom does not know its number.
-- One call, or all without p_call. The API uses this for a booking the version
-- before made while the update ran.
create function auth.bind_bookings(p_call text default null) returns void
language sql
set search_path to 'pg_catalog', 'pg_temp'
as $$
insert into auth.call_provider_bindings
  (call_id, manage_key, host, connection_id, connection_email, provider, calendar_id, event_id, zoom_id, zoom_account_id)
select b.record_id, b.props ->> 'manage_key', b.props -> 'owner' ->> 0, a.connection_id, c.email, b.props ->> 'calendar_provider',
       b.props ->> 'calendar_id', b.props ->> 'calendar_event_id', z.id,
       case when z.id is not null then (select zoom_account_id from auth.meeting_settings limit 1) end
from (
  select record_id, jsonb_object_agg(property, new_value) as props
  from meta.record_history
  where object_type_id = 'pc_0030' and (p_call is null or record_id = p_call) and source = 'booking_page' and changed_by = 'public'
    and old_value is null and new_value is not null
    and property in ('owner', 'calendar_connection_id', 'calendar_provider', 'calendar_id', 'calendar_event_id',
                     'manage_key', 'external_meeting_id', 'meeting_platform')
  group by record_id, changed_at
) b
cross join lateral (select case when b.props ->> 'calendar_connection_id' ~ '^[0-9]{1,18}$'
                                then (b.props ->> 'calendar_connection_id')::bigint end as connection_id) a
cross join lateral (select case when b.props -> 'meeting_platform' ? 'zoom' and b.props ->> 'external_meeting_id' ~ '^[0-9]+$'
                                then b.props ->> 'external_meeting_id' end as id) z
left join auth.calendar_connections c on c.id = a.connection_id
where b.props ->> 'manage_key' is not null and b.props -> 'owner' ->> 0 is not null and a.connection_id is not null
  and b.props ->> 'calendar_provider' is not null and b.props ->> 'calendar_event_id' <> ''
on conflict do nothing
$$;
revoke all on function auth.bind_bookings(text) from public;
grant execute on function auth.bind_bookings(text) to pc_api;
select auth.bind_bookings();
