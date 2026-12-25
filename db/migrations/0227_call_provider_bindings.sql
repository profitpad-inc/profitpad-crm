-- Ordinary writes (including copies, imports and forms) use the registry.
select set_config('crm.actor', 'system:migration', true);
update meta.pc_0002 set read_only = true where object_type_id = 'pc_0030'
  and api_name in ('manage_key', 'calendar_connection_id', 'calendar_provider', 'calendar_id',
                   'calendar_event_id', 'meeting_platform', 'external_meeting_id');
select meta._log_change('update_property', 'pc_0030', null,
  '{"read_only":["manage_key","calendar_connection_id","calendar_provider","calendar_id","calendar_event_id","meeting_platform","external_meeting_id"]}');

-- Only booking and calendar sync insert these. A synced meeting has no manage key.
create table auth.call_provider_bindings (
  call_id text primary key,
  host text not null,
  connection_id bigint not null,
  provider text not null,
  calendar_id text,
  event_id text not null check (event_id <> ''),
  manage_key text unique,
  zoom_id text,
  zoom_account_id text,
  check ((zoom_id is null) = (zoom_account_id is null)),
  check (manage_key is not null or zoom_id is not null)
);
grant select, insert on auth.call_provider_bindings to pc_api;

-- Recover only original booking writes, never the editable record values.
-- Historical Zoom bookings have no evidence of the creating Zoom account.
insert into auth.call_provider_bindings (call_id, host, connection_id, provider, calendar_id, event_id, manage_key)
select record_id, props->'owner'->>0, (props->>'calendar_connection_id')::bigint,
       props->>'calendar_provider', props->>'calendar_id', props->>'calendar_event_id', props->>'manage_key'
from (
  select record_id, jsonb_object_agg(property, new_value) as props
  from meta.record_history
  where object_type_id = 'pc_0030' and source = 'booking_page' and changed_by = 'public'
    and old_value is null and property in ('owner', 'calendar_connection_id', 'calendar_provider',
      'calendar_id', 'calendar_event_id', 'manage_key', 'external_meeting_id', 'meeting_platform')
  group by record_id, changed_at
) original
where props->>'manage_key' is not null and props->'owner'->>0 is not null
  and props->>'calendar_connection_id' ~ '^[0-9]{1,18}$' and props->>'calendar_provider' is not null
  and props->>'calendar_event_id' <> '' and not props ? 'external_meeting_id'
  and not coalesce(props->'meeting_platform' ? 'zoom', false);

-- Never act via a replacement connection or on a reassigned call.
create view auth.bound_call_providers as
select b.* from auth.call_provider_bindings b
join auth.calendar_connections a on a.id = b.connection_id and a.user_id = b.host
  and a.provider = b.provider and a.status = 'active'
join crm.pc_0030 c on c.pc_0030_id = b.call_id and c.owner[1] = b.host
  and c.calendar_provider = b.provider and c.calendar_connection_id = b.connection_id::text
  and c.calendar_id is not distinct from b.calendar_id and c.calendar_event_id = b.event_id
  and c.manage_key is not distinct from b.manage_key
  and (b.manage_key is null or c.external_meeting_id is not distinct from b.zoom_id)
  and (b.zoom_id is null or c.meeting_platform @> '{zoom}')
  and c.record_status in ('active','archived');
grant select on auth.bound_call_providers to pc_api;
