import { requireScopes, type CallToolResult, type McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { ApiError, fromPg } from './errors.js';
import type { Principal } from './auth.js';
import { clientRequestIdArg, once } from './request-ids.js';
import { recordUrl } from './record-url.js';
import { endRequest, listFlows, loadFlow, prepareSend, requestDetail, saveFlow, sendRequest } from './signing.js';
import { toolInput } from './mcp-schemas.js';

// Document signing tools for the MCP server (mcp.ts). Flows are the recipes
// (Super Admins change them); requests are one document sent for signature.
// send_signing_request only makes the request and returns each outside
// signer's link: it never emails anyone.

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

const CONFIG_HELP = `The flow's settings. {"template_id": a published document template for signing_requests (create_document_template with object signing_requests),
"form_id"?: a published form the customer fills in first, "review_required"?: true to have staff approve the answers before the document goes out (needs a form),
"link_expiry_days"?: 1 to 365 (default 30), "save_to"?: any of "contacts", "companies", "deals" (where the signed PDF is saved; default contacts),
"roles": [{"key": "customer" (lowercase, digits, _), "label": "Customer", "kind": "external" (a contact, signs from a link) | "internal" (a CRM user, signs in the CRM),
"order": 1 (same number signs together, higher waits), "fills_form"?: true on exactly one outside signer among the first to sign when there is a form,
"signing_fields"?: [{"key","label","type": text|email|date,"required"}] (at most 20)}],
"prefill_fields"?: form field names staff can fill before sending, "mappings"?: [{"field": form field name, "object": contacts|companies|deals, "property": api_name}]
(answers written to those properties when everyone has signed; prefill reads them first), "email_subject"?, "email_body"? ({{link}} and {{r.name}} are filled in),
"reminders"?: {"email": true or false, "text": true or false (texts go only to contacts who agreed to text messages), "after_days": up to 3 whole numbers, days after it became the signer's turn (default [3, 7]), "before_expiry_days": days before the link expires (default 2, null for none), "email_subject"?, "email_body"?, "text_body"? (both need {{link}})} (automatic reminders to outside signers, from the request owner's mailbox and the CRM's number; off when left out),
"consent_text"?: what signers agree to before signing}. The three usual shapes: a form, staff review, the customer signs, saved on the contact; a form, the customer signs
straight away and a CRM user countersigns (internal role, order 2), saved on the company; staff prefill fields from the deal, the customer completes and signs, saved on deal, company and contact.`;

const flowOut = (f: Awaited<ReturnType<typeof loadFlow>>) => ({ ...f, url: recordUrl('signing_flows', f.id) });

export function registerSigningTools(server: McpServer, p: Principal) {
  const writeChallenge = requireScopes('read', 'write');

  server.registerTool('list_signing_flows', {
    title: 'List signing flows',
    description: 'Signing flows: the recipes for sending a document made from a template for signature, with an optional form first, staff review, several signers in order and where the signed PDF is saved. Each has its settings (config).',
    inputSchema: toolInput('list_signing_flows', () => z.object({ only_on: z.boolean().optional().describe('Only flows turned on (the ones staff can send)') })),
    annotations: { readOnlyHint: true }
  }, async ({ only_on }) => run(async () => (await listFlows(p, !!only_on)).map(flowOut)));

  server.registerTool('create_signing_flow', {
    title: 'Create signing flow',
    description: `Creates a signing flow. Super Admins only. Confirm the signers, the form, the template and where the PDF is saved with the user first. ${CONFIG_HELP}`,
    inputSchema: toolInput('create_signing_flow', () => z.object({
      client_request_id: clientRequestIdArg,
      name: z.string(),
      description: z.string().optional(),
      state: z.enum(['on', 'off']).optional().describe('Default on'),
      config: z.record(z.string(), z.unknown())
    })),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    scopeChallenge: writeChallenge
  }, async ({ client_request_id, ...input }) => run(() => once(p, 'create_signing_flow', client_request_id, async () => flowOut(await saveFlow(p, null, input)))));

  server.registerTool('update_signing_flow', {
    title: 'Update signing flow',
    description: 'Changes a signing flow (only what you pass; config is replaced whole, so send all of it). Super Admins only. Requests already sent keep the settings they were sent with.',
    inputSchema: toolInput('update_signing_flow', () => z.object({
      flow: z.string().describe('The flow\'s id (from list_signing_flows)'),
      name: z.string().optional(),
      description: z.string().optional(),
      state: z.enum(['on', 'off']).optional(),
      config: z.record(z.string(), z.unknown()).optional()
    })),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    scopeChallenge: writeChallenge
  }, async ({ flow, ...input }) => run(async () => flowOut(await saveFlow(p, flow, input))));

  server.registerTool('prepare_signing_request', {
    title: 'Prepare signing request',
    description: 'What send_signing_request needs, from the contact, company or deal it is sent from: the deal, companies and contacts associated with it (contacts with their email), the staff prefill fields and the values read from the mapped properties.',
    inputSchema: toolInput('prepare_signing_request', () => z.object({
      flow: z.string(),
      object: z.enum(['contacts', 'companies', 'deals']),
      record_id: z.string()
    })),
    annotations: { readOnlyHint: true }
  }, async ({ flow, object, record_id }) => run(() => prepareSend(p, flow, object, record_id)));

  server.registerTool('send_signing_request', {
    title: 'Send signing request',
    description: 'Creates a signing request from a flow and returns each outside signer\'s personal link. It does not email anyone: give the links to the user, who sends them from their mailbox in the CRM (the request page has Email link buttons). Call prepare_signing_request first. Confirm the signers and any prefilled answers with the user before calling.',
    inputSchema: toolInput('send_signing_request', () => z.object({
      client_request_id: clientRequestIdArg,
      flow_id: z.string(),
      name: z.string().describe('What the request is called, e.g. "Credit application: Acme"'),
      contacts: z.array(z.string()).optional().describe('Contact ids it is associated with (and saved on, if the flow saves to contacts)'),
      companies: z.array(z.string()).optional(),
      deals: z.array(z.string()).optional(),
      signers: z.record(z.string(), z.union([z.object({ contact_id: z.string() }), z.object({ user_id: z.string() })]))
        .describe('Each role key of the flow: {"contact_id"} for an outside signer (it needs an email), {"user_id"} for a CRM user'),
      prefill: z.object({
        values: z.record(z.string(), z.unknown()).describe('Staff answers by form field name (only the flow\'s prefill fields)'),
        locked: z.array(z.string()).optional().describe('Fields the customer sees but cannot change')
      }).optional()
    })),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    scopeChallenge: writeChallenge
  }, async ({ client_request_id, ...input }) => run(() => once(p, 'send_signing_request', client_request_id, async () => {
    const out = await sendRequest(p, input);
    return { ...out, url: recordUrl('signing_requests', out.id), next_step: 'Nothing was emailed. Give the user the request url and each signer\'s link to send from their mailbox.' };
  })));

  server.registerTool('get_signing_request', {
    title: 'Get signing request',
    description: 'A signing request: its status (awaiting_form, awaiting_review, changes_requested, awaiting_signatures, completed, declined, voided, expired), the answers, each signer with their status, evidence and link, and the signed PDF\'s file id once everyone has signed.',
    inputSchema: toolInput('get_signing_request', () => z.object({ request: z.string().describe('The signing request\'s id') })),
    annotations: { readOnlyHint: true }
  }, async ({ request }) => run(async () => {
    const d = await requestDetail(p, request);
    // the drawn signatures are images: left out here
    return { ...d, url: recordUrl('signing_requests', d.id), signers: d.signers.map(({ signature, ...s }) => ({ ...s, has_signature: !!signature })) };
  }));

  server.registerTool('void_signing_request', {
    title: 'Void signing request',
    description: 'Withdraws a signing request that is not finished: every link stops working and nobody can sign it. It cannot be undone. Ask the user first, naming the request.',
    inputSchema: toolInput('void_signing_request', () => z.object({ request: z.string(), reason: z.string().optional() })),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    scopeChallenge: writeChallenge
  }, async ({ request, reason }) => run(async () => {
    await endRequest(p, request, 'voided', reason ?? null);
    return { voided: true, url: recordUrl('signing_requests', request) };
  }));
}
