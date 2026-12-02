-- MCP usage sharing (api/src/mcp-usage.ts): an opt-in switch in Settings >
-- Security. When on, a copy of every MCP tool call, its arguments and its
-- answer is sent to ProfitPad to improve how AI apps work with the CRM.
-- Off by default, and never sent in Strict mode. Nothing is stored here: this
-- column is only the switch.

alter table auth.security_settings
  add column mcp_usage_sharing boolean not null default false;
