-- Connections get a type for services where the address itself is the secret:
-- a Slack incoming webhook, a Teams or Discord webhook, a Zapier or Make catch
-- hook (api/src/automations/connections.ts, type webhook_url).
--
-- The whole URL is the connection's secret: pasted by a person in Settings >
-- Connections, sealed like every other secret, never shown again. Automation
-- code posts to it with connection('<name>').post({...}) and never sees it.
-- allowed_hosts may start empty for this type: the host of the pasted URL is
-- checked against it, or becomes it when it is empty.

alter table auth.automation_connections drop constraint automation_connections_type_check;
alter table auth.automation_connections add constraint automation_connections_type_check
  check (type in ('header', 'bearer', 'basic', 'query', 'anthropic', 'openai', 'gemini', 's3', 'webhook_url'));
