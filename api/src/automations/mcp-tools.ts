import { type CallToolResult, type McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { ApiError, badRequest, fromPg } from '../errors.js';
import type { Principal } from '../auth.js';
import { sourceExcerpt } from '../views.js';
import { clientRequestIdArg, once } from '../request-ids.js';
import { AUTOMATION_GUIDE_TOPICS, automationGuide } from './guide.js';
import {
  archiveAutomation, automationOut, automationSummary, createAutomation, flowchart, getVersion, listAutomationRows, listVersions, loadAccessibleAutomation, publishAutomation,
  restoreVersion, revertDraft, saveDraft, setAutomationState, updateAutomationSettings
} from './store.js';
import { cancelRun, replayRun, runAutomationNow, testAutomation } from './routes.js';
import { getRun, listRuns, recordAutomations } from './history.js';
import { getSettings } from './settings.js';
import { CONNECTION_TYPES, createConnection, deleteSpareConnection, listConnections } from './connections.js';
import { createSource, listSources } from './webhook-sources.js';
import { auditEvent } from './audit.js';
import { describeTrigger } from './model.js';
import { PASTE_WARNING } from './compile.js';
import { toolInput } from '../mcp-schemas.js';
import { withActsFor } from '../mcp-who.js';

// Automation tools for the MCP server (mcp.ts): for anyone whose role can view
// automations; changing them also needs edit (checked in store.ts).

const ok = (data: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(data) }] });

async function run(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return ok(await fn());
  } catch (err) {
    const mapped = err instanceof ApiError ? err : fromPg(err);
    if (!mapped) throw err;
    return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: mapped.code, message: mapped.message, details: mapped.details }) }] };
  }
}

const automationArg = z.string().describe('The automation\'s key or id');
const editsArg = z.array(z.object({ old_str: z.string(), new_str: z.string() }))
  .describe('Find-and-replace edits applied in order; each old_str must match exactly one place');
const queriesArg = z.union([z.string(), z.record(z.string(), z.union([z.string(), z.object({ sql: z.string(), params: z.record(z.string(), z.string()).optional() })]))])
  .describe('Named read-only SQL queries, same format and rules as custom views: {"name": {"sql": "select ...", "params": {"p": "text"}}}');
const configArg = z.record(z.string(), z.unknown()).describe('Triggers, enrollment, callable, scopes, history, concurrency, timeout_seconds, retries (automations_guide topic settings)');
const recordArg = z.object({ object: z.string(), id: z.string() }).optional().describe('The record the run is about: ctx.record');

const NEXT_TEST = 'Saved as a draft (nothing runs until published and turned on). Now, before replying: test it with test_automation (dry run) on a real record that goes down the working path, read what it would send or create (get_automation_run) and fix anything a person would not write (raw ids, [object Object], unformatted money or dates). Then in one plain reply show the user the flowchart (show_automation), the exact message or record it would produce, what you assumed, and its link; ask before publishing. If it could not be tested (a connection has no key yet), say so first.';

export function registerAutomationTools(server: McpServer, p: Principal) {
  server.registerTool('automations_guide', {
    title: 'Automations guide',
    description: `How to build automations: JavaScript the CRM runs on record changes, criteria, schedules, inbound webhooks or on request, instead of n8n. Read "overview" first (the workflow, including checking for an existing automation), then "code" and "settings". Topics: ${AUTOMATION_GUIDE_TOPICS.join(', ')}.`,
    inputSchema: toolInput('automations_guide', () => z.object({ topic: z.enum(AUTOMATION_GUIDE_TOPICS).optional() })),
    annotations: { readOnlyHint: true }
  }, async ({ topic = 'overview' }) => {
    const text = automationGuide(topic);
    return { content: [{ type: 'text', text: topic === 'overview' ? await withActsFor(p, text) : text }] };
  });

  server.registerTool('list_automations', {
    title: 'List automations',
    description: 'Accessible automations with their triggers (in words), scopes, state (off, on, paused) and folder. Call it before making a new one, to find one that already does it or has the same trigger.',
    inputSchema: toolInput('list_automations', () => z.object({ folder: z.string().optional(), state: z.enum(['off', 'on', 'paused']).optional() })),
    annotations: { readOnlyHint: true }
  }, async ({ folder, state }) => run(async () => {
    return (await listAutomationRows(p, { folder, state })).map(automationSummary);
  }));

  server.registerTool('get_automation', {
    title: 'Get automation',
    description: 'One automation: its handoff (read it first), settings, triggers, scopes, queries and code (draft and published), and its flowchart. lines or search return an excerpt of the draft code with line numbers instead of the whole code.',
    inputSchema: toolInput('get_automation', () => z.object({
      automation: automationArg,
      lines: z.tuple([z.number().int().min(1), z.number().int().min(1)]).optional(),
      search: z.string().optional(),
      context: z.number().int().min(0).max(20).optional()
    })),
    annotations: { readOnlyHint: true }
  }, async ({ automation, lines, search, context }) => run(async () => {
    const a = await loadAccessibleAutomation(p, automation);
    const out: Record<string, unknown> = automationOut(a);
    if (lines || search !== undefined) {
      if (!a.draft_source) throw badRequest('the draft has no code');
      out.source = undefined;
      out.published_source = undefined;
      out.source_excerpt = sourceExcerpt(a.draft_source, { lines, search, context });
    }
    return out;
  }));

  server.registerTool('create_automation', {
    title: 'Create automation',
    description: 'Creates an automation as a draft (off; nothing runs). Check list_automations first. Give name, description, folder, config, queries, source (the module) and handoff (HANDOFF.md with the six sections in automations_guide overview: Why, Triggers, What it does, Reads and writes, Edge cases, Change log; publishing refuses without them). Never put API keys in it: see automations_guide topic credentials.',
    inputSchema: toolInput('create_automation', () => z.object({
      name: z.string(),
      key: z.string().optional().describe('How views and other automations call it; made from the name when left out'),
      description: z.string().optional(),
      folder: z.string().optional(),
      config: configArg.optional(),
      queries: queriesArg.optional(),
      source: z.string().optional().describe('The whole module: export default async function run(ctx) {...}'),
      handoff: z.string().optional(),
      client_request_id: clientRequestIdArg
    }))
  }, async ({ client_request_id, ...input }) => run(() => once(p, 'create_automation', client_request_id, async () => {
    const r = await createAutomation(p, input);
    return { ...automationOut(r.automation, false), flowchart: flowchart(r.automation.draft_source, r.automation.draft_config), warnings: r.warnings, next_step: NEXT_TEST };
  })));

  server.registerTool('save_automation_draft', {
    title: 'Save automation draft',
    description: 'Changes the draft: source (whole module) or edits (find and replace), queries, config, handoff or handoff_edits. Update the handoff with every change. The published version keeps running until publish_automation.',
    inputSchema: toolInput('save_automation_draft', () => z.object({
      automation: automationArg,
      source: z.string().optional(),
      edits: editsArg.optional(),
      queries: queriesArg.optional(),
      config: configArg.optional(),
      handoff: z.string().optional(),
      handoff_edits: editsArg.optional()
    }))
  }, async ({ automation, ...input }) => run(async () => {
    const r = await saveDraft(p, automation, input);
    return { ...automationOut(r.automation, false), flowchart: flowchart(r.automation.draft_source, r.automation.draft_config), warnings: r.warnings, next_step: NEXT_TEST };
  }));

  server.registerTool('update_automation', {
    title: 'Update automation',
    description: 'Name, key, description or folder (not the code: save_automation_draft).',
    inputSchema: toolInput('update_automation', () => z.object({ automation: automationArg, name: z.string().optional(), key: z.string().optional(), description: z.string().optional(), folder: z.string().optional() }))
  }, async ({ automation, ...input }) => run(async () => automationOut(await updateAutomationSettings(p, automation, input), false)));

  server.registerTool('test_automation', {
    title: 'Test automation',
    description: 'Runs the DRAFT now and returns the run (run_id, status, output, error). dry_run (default true): reads, queries and AI calls happen; writes, emails, texts, notifications and outside calls that change things are only reported. as "me" (default) runs as you within the scopes; "automation" runs exactly as a trigger would. Then get_automation_run for each step.',
    inputSchema: toolInput('test_automation', () => z.object({
      automation: automationArg,
      record: recordArg,
      input: z.unknown().optional().describe('ctx.input (a webhook body, a view\'s input...)'),
      dry_run: z.boolean().optional(),
      as: z.enum(['me', 'automation']).optional()
    }))
  }, async ({ automation, ...b }) => run(async () => {
    const r = await testAutomation(p, automation, b);
    return { ...r, next_step: 'get_automation_run shows every step and call.' };
  }));

  server.registerTool('show_automation', {
    title: 'Show automation',
    description: 'How an automation works, as a flowchart (Mermaid) with its triggers, steps, delays and branches. Use it when the user asks how an automation works, and before asking to publish. Show the mermaid block to the user as a diagram.',
    inputSchema: toolInput('show_automation', () => z.object({ automation: automationArg, version: z.enum(['draft', 'published']).optional() })),
    annotations: { readOnlyHint: true }
  }, async ({ automation, version }) => run(async () => {
    const a = await loadAccessibleAutomation(p, automation);
    const draft = version === 'draft' || !a.source;
    const cfg = draft ? a.draft_config : a.published_config!;
    const chart = draft ? flowchart(a.draft_source, cfg) : flowchart(a.source, cfg);
    return {
      automation: a.key, name: a.name, version: draft ? 'draft' : 'published', state: a.state,
      triggers: cfg.triggers.map(describeTrigger), scopes: cfg.scopes, flowchart_mermaid: '```mermaid\n' + chart + '\n```', url: automationSummary(a).url
    };
  }));

  server.registerTool('publish_automation', {
    title: 'Publish automation',
    description: 'Makes the draft the running version. Only when the user asked. Needs access covering every scope; the answer lists scopes this version adds (tell the user). It does not turn it on: set_automation_enabled.',
    inputSchema: toolInput('publish_automation', () => z.object({ automation: automationArg }))
  }, async ({ automation }) => run(async () => {
    const r = await publishAutomation(p, automation);
    await auditEvent(p, 'automation.published', { type: 'automation', id: r.automation.id }, { key: r.automation.key, scopes: r.automation.published_config?.scopes, scopes_added: r.scopes_added });
    return { ...automationOut(r.automation, false), scopes_added: r.scopes_added, next_step: r.automation.state === 'on' ? 'Published; it is on, so the new version runs from now on.' : 'Published. Ask the user whether to turn it on (set_automation_enabled).' };
  }));

  server.registerTool('set_automation_enabled', {
    title: 'Turn an automation on or off',
    description: 'On: its triggers start runs. Off: they do not (runs already waiting stay until it is on again). Only when the user asked.',
    inputSchema: toolInput('set_automation_enabled', () => z.object({ automation: automationArg, enabled: z.boolean() }))
  }, async ({ automation, enabled }) => run(async () => {
    const a = await setAutomationState(p, automation, enabled);
    await auditEvent(p, 'automation.state_changed', { type: 'automation', id: a.id }, { key: a.key, state: a.state });
    return automationOut(a, false);
  }));

  server.registerTool('archive_automation', {
    title: 'Archive automation',
    description: 'Archives an automation, which is how one is deleted: it is turned off first, its triggers stop, and it leaves list_automations. Runs that were waiting on a delay are kept but never wake while it is archived (the answer says how many). It can be undone in the CRM: the Automations list with "Archived only" on, open it, Restore; it comes back off. Ask the user first, naming the automation.',
    inputSchema: toolInput('archive_automation', () => z.object({ automation: automationArg })),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true }
  }, async ({ automation }) => run(async () => {
    const r = await archiveAutomation(p, automation);
    // the archive itself is in the record's history; the security log notes an automation that was on being turned off
    if (r.was !== 'off') await auditEvent(p, 'automation.state_changed', { type: 'automation', id: r.automation.id }, { key: r.automation.key, state: 'off', archived: true });
    return {
      archived: r.automation.key,
      was: r.was,
      waiting_runs: r.waiting_runs,
      note: `${r.was === 'off' ? 'Archived.' : `It was ${r.was}: turned off, then archived.`}${r.waiting_runs ? ` ${r.waiting_runs} waiting or queued run${r.waiting_runs === 1 ? ' was' : 's were'} kept and will not run while it is archived.` : ''} To undo: in the CRM, the Automations list with "Archived only" on, open it, Restore; it comes back off.`
    };
  }));

  server.registerTool('run_automation', {
    title: 'Run automation now',
    description: 'Runs the PUBLISHED version once, now, as the user (not a dry run: it really writes). Only when the user asked.',
    inputSchema: toolInput('run_automation', () => z.object({ automation: automationArg, record: recordArg, input: z.unknown().optional() }))
  }, async ({ automation, ...b }) => run(() => runAutomationNow(p, automation, b, 'mcp')));

  server.registerTool('revert_automation_draft', {
    title: 'Revert automation draft',
    description: 'Throws the draft away: it becomes the published version again.',
    inputSchema: toolInput('revert_automation_draft', () => z.object({ automation: automationArg }))
  }, async ({ automation }) => run(async () => automationOut(await revertDraft(p, automation), false)));

  server.registerTool('list_automation_versions', {
    title: 'List automation versions',
    description: 'Every saved draft and publish, newest first, with how many runs used each.',
    inputSchema: toolInput('list_automation_versions', () => z.object({ automation: automationArg })),
    annotations: { readOnlyHint: true }
  }, async ({ automation }) => run(() => listVersions(p, automation)));

  server.registerTool('get_automation_version', {
    title: 'Get automation version',
    description: 'One earlier version: code, queries, settings and handoff.',
    inputSchema: toolInput('get_automation_version', () => z.object({ automation: automationArg, version: z.string() })),
    annotations: { readOnlyHint: true }
  }, async ({ automation, version }) => run(() => getVersion(p, automation, version)));

  server.registerTool('restore_automation_version', {
    title: 'Restore automation version',
    description: 'Copies an earlier version into the draft. The running version does not change until published.',
    inputSchema: toolInput('restore_automation_version', () => z.object({ automation: automationArg, version: z.string() }))
  }, async ({ automation, version }) => run(async () => {
    const r = await restoreVersion(p, automation, version);
    return { ...automationOut(r.automation, false), warnings: r.warnings };
  }));

  server.registerTool('list_automation_runs', {
    title: 'List automation runs',
    description: 'Execution history, newest first: status, trigger, record, timings, errors, AI cost. Filter by automation, status, or a record (object and record_id). before: a run id, for the next page.',
    inputSchema: toolInput('list_automation_runs', () => z.object({
      automation: automationArg.optional(),
      status: z.enum(['queued', 'running', 'waiting', 'succeeded', 'failed', 'canceled']).optional(),
      object: z.string().optional(),
      record_id: z.string().optional(),
      limit: z.number().int().min(1).max(200).optional(),
      before: z.string().optional()
    })),
    annotations: { readOnlyHint: true }
  }, async (q) => run(() => listRuns(p, q)));

  server.registerTool('get_automation_run', {
    title: 'Get automation run',
    description: 'One run with every step and call (queries, API calls, fetches, AI calls): status, timings, errors, and the full detail while it is kept (then what keep() picked, then the summary).',
    inputSchema: toolInput('get_automation_run', () => z.object({ run: z.string() })),
    annotations: { readOnlyHint: true }
  }, async ({ run: id }) => run(() => getRun(p, id)));

  server.registerTool('replay_automation_run', {
    title: 'Replay automation run',
    description: 'Runs a past run\'s input (record and payload) again, as you: on the draft (draft true, to check a fix) or the published version. dry_run defaults to true.',
    inputSchema: toolInput('replay_automation_run', () => z.object({ run: z.string(), draft: z.boolean().optional(), dry_run: z.boolean().optional() }))
  }, async ({ run: id, ...b }) => run(() => replayRun(p, id, b)));

  server.registerTool('cancel_automation_run', {
    title: 'Cancel automation run',
    description: 'Cancels a queued or waiting run (the record leaves the automation).',
    inputSchema: toolInput('cancel_automation_run', () => z.object({ run: z.string() }))
  }, async ({ run: id }) => run(() => cancelRun(p, id)));

  server.registerTool('get_record_automations', {
    title: 'Automations of a record',
    description: 'Which automations changed this record, and which it is enrolled in (current step, next wake time).',
    inputSchema: toolInput('get_record_automations', () => z.object({ object: z.string(), id: z.string() })),
    annotations: { readOnlyHint: true }
  }, async ({ object, id }) => run(() => recordAutomations(p, object, id)));

  server.registerTool('get_automation_settings', {
    title: 'Automation settings',
    description: 'The global switch, history tiers, the AI connection and monthly cap (and this month\'s spend). Changed by Super Admins in Settings > Automations.',
    annotations: { readOnlyHint: true }
  }, async () => run(() => getSettings(p)));

  server.registerTool('list_connections', {
    title: 'List connections',
    description: 'Stored credentials automations use (names, types, allowed hosts, whether the key is set). Never the keys.',
    annotations: { readOnlyHint: true }
  }, async () => run(() => listConnections(p)));

  server.registerTool('request_connection', {
    title: 'Request a connection',
    description: `Creates a connection WITHOUT its key, for an outside API an automation needs, and returns set_secret_url. ${PASTE_WARNING} Tell the user exactly that, with the link; never ask for the key in the chat. Types: ${Object.entries(CONNECTION_TYPES).map(([k, v]) => `${k}: ${v}`).join('; ')}. allowed_hosts: the hosts the key may be sent to (required, except for webhook_url, where the host of the pasted URL is used). For Slack, Teams, Discord, Zapier or Make, use webhook_url: the user copies the webhook URL from that tool and pastes it at set_secret_url; a webhook URL is a secret like a key, so never ask for it in the chat or put it in code.`,
    inputSchema: toolInput('request_connection', () => z.object({
      name: z.string(),
      type: z.enum(Object.keys(CONNECTION_TYPES) as [keyof typeof CONNECTION_TYPES, ...(keyof typeof CONNECTION_TYPES)[]]),
      description: z.string().optional(),
      allowed_hosts: z.array(z.string()).optional(),
      settings: z.record(z.string(), z.string()).optional()
    }))
  }, async (input) => run(() => createConnection(p, input)));

  server.registerTool('delete_connection', {
    title: 'Delete a connection',
    description: 'Deletes a connection you made by mistake: only one that has no key yet, or that no automation or setting uses (an AI key counts as used while any published automation has the ai scope). A connection with a key that is in use is deleted by a person in Settings > Connections. It cannot be undone (the key, if any, is gone). Ask the user first, naming the connection.',
    inputSchema: toolInput('delete_connection', () => z.object({ name: z.string() })),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true }
  }, async ({ name }) => run(() => deleteSpareConnection(p, name)));

  server.registerTool('list_inbound_webhook_sources', {
    title: 'List inbound webhook sources',
    description: 'Outside services allowed to start automations (Settings > Inbound webhooks): key, URL, check, on or off.',
    annotations: { readOnlyHint: true }
  }, async () => run(() => listSources(p)));

  server.registerTool('request_inbound_webhook_source', {
    title: 'Request an inbound webhook source',
    description: 'Adds an inbound webhook source, OFF and without its secret. A person sets the secret (or generates one to copy into the other service) and turns it on in the CRM at settings_url. verification header: the service sends the secret in header_name; hmac: it signs the body (header_name, algorithm, signature_prefix such as "sha256=").',
    inputSchema: toolInput('request_inbound_webhook_source', () => z.object({
      key: z.string(),
      name: z.string(),
      verification: z.enum(['header', 'hmac']).optional(),
      header_name: z.string().optional(),
      algorithm: z.enum(['sha256', 'sha1']).optional(),
      signature_prefix: z.string().optional(),
      rate_per_minute: z.number().int().optional()
    }))
  }, async (input) => run(() => createSource(p, input)));
}
