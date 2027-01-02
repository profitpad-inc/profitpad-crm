import { OPERATORS } from './search.js';
import { getRegistry, isSingleValue, type ObjectDef, type PropertyDef } from './registry.js';
import { isWritable } from './values.js';

// The spec is generated from the live registry, so custom objects and
// properties appear in the docs as soon as they are created.

type Schema = Record<string, unknown>;

function propertySchema(p: PropertyDef): Schema {
  const type = p.type === 'calculation' ? p.calc_output_type : p.type;
  const base: Schema = { description: [p.label, p.description, p.type === 'calculation' ? `Calculated: ${p.calc_sql}` : null].filter(Boolean).join('. ') };
  switch (type) {
    case 'number':
      return { ...base, type: 'number', nullable: true, minimum: p.options.min, maximum: p.options.max };
    case 'date':
      return { ...base, type: 'string', format: 'date', nullable: true };
    case 'datetime':
      return { ...base, type: 'string', format: 'date-time', nullable: true };
    case 'dropdown': {
      const values = p.dropdown_options.filter((o) => o.record_status === 'active').map((o) => o.api_value);
      const item: Schema = values.length && !p.options.allow_user_add ? { type: 'string', enum: values } : { type: 'string' };
      const labels = p.dropdown_options.map((o) => `${o.api_value} = ${o.label}`).join(', ');
      const desc = `${base.description}${labels ? `. Options: ${labels}` : ''}`;
      return isSingleValue(p) ? { ...item, description: desc, nullable: true } : { description: desc, type: 'array', items: item, nullable: true };
    }
    case 'file':
    case 'id_list':
      return { ...base, type: 'array', items: { type: 'string', pattern: '^[0-9a-f]{10}$' }, nullable: true };
    case 'email':
    case 'phone':
      return {
        description: `${base.description}. A list; the first entry is the primary. On write, a list replaces it and a plain string adds that ${type === 'email' ? 'address' : 'number'} at the top unless it is already there.`,
        type: 'array',
        nullable: true,
        items: {
          type: 'object',
          required: ['value'],
          properties: {
            value: { type: 'string', example: type === 'email' ? 'jane@acme.com' : '+18882345678ext9' },
            label: { type: 'string', maxLength: 40, description: type === 'email' ? 'work, personal or any text' : 'cell, landline, work or any text' }
          }
        }
      };
    default:
      return {
        ...base,
        type: 'string',
        nullable: true,
        pattern: p.options.regex && p.options.regex_scope !== 'ui' ? p.options.regex : undefined,
        readOnly: p.type === 'id' || p.type === 'actor' || undefined
      };
  }
}

function pascal(s: string): string {
  return s.replace(/(^|_)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase());
}

function objectSchemas(o: ObjectDef): Record<string, Schema> {
  const active = o.properties.filter((p) => p.record_status === 'active');
  const out: Schema = { type: 'object', properties: Object.fromEntries(active.map((p) => [p.api_name, propertySchema(p)])) };
  const input: Schema = {
    type: 'object',
    additionalProperties: false,
    properties: Object.fromEntries(active.filter(isWritable).map((p) => [p.api_name, propertySchema(p)]))
  };
  const n = pascal(o.api_name);
  return {
    [`${n}Properties`]: out,
    [`${n}Input`]: input,
    [`${n}Record`]: {
      type: 'object',
      properties: {
        id: { type: 'string', pattern: '^[0-9a-f]{10}$' },
        object_type_id: { type: 'string', enum: [o.object_type_id] },
        record_status: { type: 'string', enum: ['active', 'archived'] },
        properties: { $ref: `#/components/schemas/${n}Properties` },
        requested_id: { type: 'string', description: 'Batch read only: the merged id that was asked for' },
        associations: { type: 'object', description: 'Keyed by associated object api_name', additionalProperties: { type: 'array', items: ref('AssociatedRecord') } }
      }
    }
  };
}

// Shown at the top of the docs page (Markdown).
const AUTH_GUIDE = `## Authentication

Send a credential in the \`Authorization\` header: \`Authorization: Bearer <credential>\`. There are two kinds, and both act as one CRM user, never with more access than that user's roles give.

| | API key | OAuth access token |
|---|---|---|
| Looks like | \`pcrm_<prefix>_<secret>\` | \`pcrm_at_...\` |
| For | Your own scripts, n8n flows and scheduled jobs | Apps a user connects themselves (AI assistants, other tools) |
| Made by | An admin, in Settings > API keys (or \`POST /v1/api-keys\`) | The app, after the user signs in and clicks Allow |
| Lasts | 90, 180 or 365 days; can be rotated | 1 hour, renewed with a rotating refresh token (30 days; 7 for admins) |
| Scopes | read, write, schema, admin | read, write |
| Works at | \`/v1\` | \`/v1\` or \`/mcp\`, whichever it was issued for |

**API keys.** Store the key once (it is shown only when created). Each key belongs to a user; the admin scope needs a user with an admin role. Super Admins and roles with the API keys permission manage keys; only Super Admins make keys for a Super Admin or with the schema scope. Rotate with \`POST /v1/api-keys/{id}/rotate\`. Keys are not accepted by the MCP server.

**OAuth (for apps).** Standard OAuth 2.1 authorization code flow with PKCE (S256); apps are public clients without secrets. Discover the endpoints at \`/.well-known/oauth-authorization-server\`. An app identifies itself with a client ID metadata document (its client_id is an https URL to a JSON file with \`client_id\`, \`client_name\` and \`redirect_uris\`) or registers at \`POST /oauth/register\`. Redirect URIs must be https or http on localhost. Send the user to \`/oauth/authorize\` with \`response_type=code\`, \`client_id\`, \`redirect_uri\`, \`code_challenge\`, \`code_challenge_method=S256\`, \`state\`, \`scope\` (\`read\` or \`read write\`) and \`resource\`: the API URL for tokens used at \`/v1\`, or the MCP URL (\`<API URL>/mcp\`, the default) for the MCP server. The user signs in and allows (or unticks write); the app gets \`code\`, \`state\` and \`iss\` on its redirect URI and trades the code at \`POST /oauth/token\`. Refresh tokens change on every refresh; using an old one again revokes the whole chain. Users see and disconnect their apps in Settings > Connected apps; admins can block an app for everyone. Apps never get the schema or admin scopes, so admin endpoints need an API key or a signed-in admin.

**MCP server.** AI clients such as Claude connect to \`<API URL>/mcp\` (Streamable HTTP, MCP 2026-07-28 and 2025 clients). It needs an OAuth token issued for that address; a request without one gets \`401\` with a \`WWW-Authenticate\` header pointing at \`/.well-known/oauth-protected-resource/mcp\`, from which clients start the OAuth flow by themselves. Tools: list_objects, describe_object, search_records, get_record, create_record, update_record and associate_records (the last three need the write scope).`;

const SEARCH_GUIDE = `## Searching

Record searches (\`/v1/objects/{object}/search\`) use the HTTP \`QUERY\` method by default: a read-only method that carries a JSON body, so a search is safe to retry. The CRM web app searches this way.

\`\`\`
QUERY /v1/objects/contacts/search
Authorization: Bearer <credential>
Content-Type: application/json

{"query": "smith", "limit": 20, "properties": ["name", "email"]}
\`\`\`

**POST fallback.** Some tools cannot send \`QUERY\` (several HTTP clients, low-code tools and SDK generators only offer the common methods). Send the same request with \`POST\` instead: same path, same body, same result. \`POST\` stays supported, but use \`QUERY\` where your tool allows it.`;

// OAuth server, connection management and the MCP endpoint (src/oauth.ts, src/mcp.ts).
function oauthPaths(): Record<string, unknown> {
  const tags = ['OAuth and MCP'];
  const form = (properties: Schema, required: string[]) => ({
    required: true,
    content: { 'application/x-www-form-urlencoded': { schema: { type: 'object', required, properties } } }
  });
  const oauthError = { 400: json({ type: 'object', properties: { error: { type: 'string' }, error_description: { type: 'string' } } }, 'OAuth error') };
  const id = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };
  return {
    '/.well-known/oauth-authorization-server': { get: { tags, security: [], summary: 'Authorization server metadata (RFC 8414)', description: 'Endpoints, scopes (read, write), PKCE S256, client ID metadata document support.', operationId: 'oauth_server_metadata', responses: { 200: json({ type: 'object' }) } } },
    '/.well-known/oauth-protected-resource': { get: { tags, security: [], summary: 'Protected resource metadata for the REST API (RFC 9728)', operationId: 'oauth_resource_metadata_api', responses: { 200: json({ type: 'object' }) } } },
    '/.well-known/oauth-protected-resource/mcp': { get: { tags, security: [], summary: 'Protected resource metadata for the MCP server (RFC 9728)', operationId: 'oauth_resource_metadata_mcp', responses: { 200: json({ type: 'object' }) } } },
    '/oauth/register': { post: { tags, security: [], summary: 'Register an app (dynamic client registration)', description: 'RFC 7591, for clients that do not use a client ID metadata document. Body {client_name, redirect_uris, ...}; every app is a public client (token_endpoint_auth_method none). The consent page shows registered names as unverified.', operationId: 'oauth_register', requestBody: body({ type: 'object', required: ['redirect_uris'], properties: { client_name: { type: 'string' }, redirect_uris: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20 }, client_uri: { type: 'string' } } }), responses: { 201: json({ type: 'object', properties: { client_id: { type: 'string' }, client_id_issued_at: { type: 'integer' }, client_name: { type: 'string' }, redirect_uris: { type: 'array', items: { type: 'string' } }, token_endpoint_auth_method: { type: 'string' } } }, 'Registered'), ...oauthError } } },
    '/oauth/authorize': { get: { tags, security: [], summary: 'Sign-in and consent page', description: 'Opened in the user\'s browser, not called by code. Shows sign-in when needed, then the consent page; redirects to redirect_uri with code, state and iss (or error).', operationId: 'oauth_authorize', parameters: ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'].map((name) => ({ name, in: 'query', required: ['response_type', 'client_id', 'code_challenge', 'code_challenge_method'].includes(name), schema: { type: 'string' } })), responses: { 200: { description: 'HTML sign-in or consent page' }, 302: { description: 'Back to the app' } } } },
    '/oauth/token': { post: { tags, security: [], summary: 'Get or refresh tokens', description: 'grant_type authorization_code (code, code_verifier, client_id, redirect_uri, resource?) or refresh_token (refresh_token, client_id, scope?). Access tokens last 1 hour; each refresh returns a new refresh token.', operationId: 'oauth_token', requestBody: form({ grant_type: { type: 'string', enum: ['authorization_code', 'refresh_token'] }, client_id: { type: 'string' }, code: { type: 'string' }, code_verifier: { type: 'string' }, redirect_uri: { type: 'string' }, refresh_token: { type: 'string' }, scope: { type: 'string' }, resource: { type: 'string' } }, ['grant_type', 'client_id']), responses: { 200: json({ type: 'object', properties: { access_token: { type: 'string' }, token_type: { type: 'string' }, expires_in: { type: 'integer' }, refresh_token: { type: 'string' }, scope: { type: 'string' } } }), ...oauthError } } },
    '/oauth/revoke': { post: { tags, security: [], summary: 'Revoke a token (RFC 7009)', description: 'Revoking a refresh token also ends the access tokens issued with it. Always 200.', operationId: 'oauth_revoke', requestBody: form({ token: { type: 'string' }, client_id: { type: 'string' } }, ['token']), responses: { 200: json({ type: 'object' }) } } },
    '/v1/oauth/connections': { get: { tags, summary: 'Apps the caller has connected', description: 'all=true lists every user\'s connections (admin). Not available to OAuth tokens.', operationId: 'list_oauth_connections', parameters: [{ name: 'all', in: 'query', required: false, schema: { type: 'boolean' } }], responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/oauth/connections/{id}': { delete: { tags, summary: 'Disconnect an app', description: 'Ends every token of the connection at once. Your own requires write or admin scope. Someone else\'s requires admin scope and, for browser sessions, a sign-in within the last 4 hours. Not available to OAuth tokens.', operationId: 'delete_oauth_connection', parameters: [id], responses: { 204: { description: 'Disconnected' }, ...errors } } },
    '/v1/oauth/apps': { get: { tags, summary: 'Apps that have asked for access (admin)', operationId: 'list_oauth_apps', responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/oauth/apps/{id}/block': { post: { tags, summary: 'Block an app for everyone (admin)', description: 'Its tokens stop working and nobody can connect it until unblocked.', operationId: 'block_oauth_app', parameters: [id], responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/oauth/apps/{id}/unblock': { post: { tags, summary: 'Unblock an app (admin)', operationId: 'unblock_oauth_app', parameters: [id], responses: { 200: json({ type: 'object' }), ...errors } } },
    '/mcp': { post: { tags, security: [{ oauth2: ['read'] }], summary: 'MCP server (Streamable HTTP)', description: 'JSON-RPC for MCP clients; use an MCP client library rather than calling it by hand. Needs an OAuth token issued for this address (API keys are refused). Write tools need the write scope; a read-only token gets 403 insufficient_scope.', operationId: 'mcp', requestBody: body({ type: 'object' }), responses: { 200: json({ type: 'object' }), 401: { description: 'No valid token; see the WWW-Authenticate header' } } } }
  };
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: Schema, description = 'OK') => ({ description, content: { 'application/json': { schema } } });
const errors = {
  400: { $ref: '#/components/responses/Error' },
  401: { $ref: '#/components/responses/Error' },
  403: { $ref: '#/components/responses/Error' },
  404: { $ref: '#/components/responses/Error' },
  409: { $ref: '#/components/responses/Error' }
};
// Custom views (views.ts, routes/views.ts)
function viewPaths(): Record<string, Schema> {
  const tags = ['Custom views'];
  const slug = { name: 'slug', in: 'path', required: true, description: 'The view\'s page address or id', schema: { type: 'string' } };
  const draft = { name: 'draft', in: 'query', required: false, description: '1: the draft (schema scope)', schema: { type: 'string', enum: ['1'] } };
  const queries = { type: 'object', description: 'Named queries: {"name": {"sql": "select ...", "params": {"p": "text|number|date|datetime|boolean"}}} or {"name": "select ..."}', additionalProperties: true };
  const view = { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, slug: { type: 'string' }, icon: { type: 'string', nullable: true }, url_path: { type: 'string' }, description: { type: 'string', nullable: true }, status: { type: 'string', enum: ['draft', 'published'] }, audience: { type: 'string', enum: ['admins', 'everyone'] }, unpublished_changes: { type: 'boolean' }, published_at: { type: 'string', format: 'date-time', nullable: true }, draft_source: { type: 'string', nullable: true }, draft_queries: queries, source: { type: 'string', nullable: true }, queries } };
  const result = { type: 'object', properties: { columns: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, type: { type: 'string' } } } }, rows: { type: 'array', items: { type: 'object' } }, truncated: { type: 'boolean' }, ms: { type: 'integer', description: 'How long the database took' } } };
  return {
    '/v1/views': {
      get: { tags, summary: 'Views the caller can open', description: 'Published views for their audience; admins also see drafts. Without code.', operationId: 'list_openable_views', responses: { 200: json({ type: 'object' }), ...errors } },
      post: { tags, summary: 'Create a view (draft)', description: 'Schema scope. The source (TSX with a default export, imports limited to react, @pcrm/view and recharts) is compiled and every query checked first; 400 explains what is wrong. slug defaults from the name.', operationId: 'create_view', requestBody: body({ type: 'object', required: ['name'], properties: { name: { type: 'string' }, slug: { type: 'string' }, icon: { type: 'string', description: 'Lucide icon name, like chart-column' }, description: { type: 'string' }, audience: { type: 'string', enum: ['admins', 'everyone'] }, source: { type: 'string' }, queries } }), responses: { 201: json(view, 'Created'), ...errors } }
    },
    '/v1/views/{slug}': { get: { tags, summary: 'A view, ready to draw', description: 'The compiled module and the names and params of its queries.', operationId: 'open_view', parameters: [slug, draft], responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/views/{slug}/code': { get: { tags, summary: 'A view\'s code and queries', description: 'Schema scope. Draft and published.', operationId: 'view_code', parameters: [slug], responses: { 200: json(view), ...errors } } },
    '/v1/views/{slug}/queries/{name}': { post: { tags, summary: 'Run one of a view\'s queries', description: 'Read-only, as the caller with row-level security, 10 seconds, at most 5000 rows. 403 when the caller\'s roles cannot read an object the query reads, or hide a property it reads.', operationId: 'run_view_query', parameters: [slug, { name: 'name', in: 'path', required: true, schema: { type: 'string' } }, draft], requestBody: body({ type: 'object', properties: { params: { type: 'object' } } }), responses: { 200: json(result), ...errors } } },
    '/v1/views/{slug}/draft': { put: { tags, summary: 'Save the draft', description: 'Schema scope. Changes the draft source and/or queries (what is not sent stays), after the same checks as create. The source: either source (all of it) or edits (find and replace in the current draft; each old_str must match exactly once, applied in order). The queries: either queries (all of them) or set_queries (add or replace by name) and remove_queries (names).', operationId: 'save_view_draft', parameters: [slug], requestBody: body({ type: 'object', properties: {
      source: { type: 'string' },
      edits: { type: 'array', items: { type: 'object', required: ['old_str', 'new_str'], properties: { old_str: { type: 'string' }, new_str: { type: 'string' } } } },
      queries, set_queries: queries, remove_queries: { type: 'array', items: { type: 'string' } }
    } }), responses: { 200: json(view), ...errors } } },
    '/v1/views/{slug}/errors': {
      post: { tags, summary: 'Report errors from a running view', description: 'Read scope and access to the view. Sent by the CRM page hosting the view: crashes, uncaught errors, console errors, failed queries (at most 20 per call; repeats within a day are counted).', operationId: 'report_view_errors', parameters: [slug, draft], requestBody: body({ type: 'object', properties: { errors: { type: 'array', items: { type: 'object', required: ['kind', 'message'], properties: { kind: { type: 'string', enum: ['crash', 'error', 'console', 'query', 'start', 'integration'] }, message: { type: 'string', maxLength: 2000 }, detail: { type: 'string', maxLength: 4000 }, width: { type: 'integer', description: 'Frame width in pixels' } } } } } }), responses: { 200: json({ type: 'object', properties: { logged: { type: 'integer' } } }), ...errors } },
      get: { tags, summary: 'Errors reported for a view', description: 'Schema scope. Newest first; by default the draft\'s errors seen since the draft was last saved (published=1: the published version\'s since publishing; all=1: everything kept, up to 200 per view). The text of other people\'s errors is for Super Admins only (text_hidden).', operationId: 'list_view_errors', parameters: [slug,
        { name: 'published', in: 'query', schema: { type: 'string', enum: ['1'] } },
        { name: 'since', in: 'query', schema: { type: 'string', format: 'date-time' } },
        { name: 'all', in: 'query', schema: { type: 'string', enum: ['1'] } },
        { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } }
      ], responses: { 200: json({ type: 'object' }), ...errors } }
    },
    '/v1/views/{slug}/publish': { post: { tags, summary: 'Publish the draft', description: 'Schema scope. The draft becomes what everyone with access sees.', operationId: 'publish_view', parameters: [slug], responses: { 200: json(view), ...errors } } },
    '/v1/views/{slug}/revert': { post: { tags, summary: 'Throw away the draft', description: 'Schema scope. The draft becomes the published code and queries again. 400 if the view was never published.', operationId: 'revert_view_draft', parameters: [slug], responses: { 200: json(view), ...errors } } },
    '/v1/views/try-query': { post: { tags, summary: 'Try SQL without saving it', description: 'Schema scope. Same rules as view queries, with the caller\'s access. At most 50 rows.', operationId: 'try_view_query', requestBody: body({ type: 'object', required: ['sql'], properties: { sql: { type: 'string' }, params: { type: 'object', description: '{"since": "date"}' }, values: { type: 'object', description: '{"since": "2026-01-01"}' } } }), responses: { 200: json(result), ...errors } } }
  };
}

// Landing pages (landing-pages.ts, routes/landing-pages.ts)
function landingPagePaths(): Record<string, Schema> {
  const tags = ['Landing pages'];
  const slug = { name: 'slug', in: 'path', required: true, description: 'The page\'s address (slug) or id', schema: { type: 'string' } };
  const page = { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, slug: { type: 'string' }, description: { type: 'string', nullable: true }, status: { type: 'string', enum: ['draft', 'published'] }, url_path: { type: 'string', description: '/p/page/<slug>' }, url: { type: 'string', description: 'The page\'s address: /p/page/<slug> on the CRM\'s host' }, draft_url: { type: 'string' }, meta_title: { type: 'string', nullable: true }, meta_description: { type: 'string', nullable: true }, og_image: { type: 'string', nullable: true }, unpublished_changes: { type: 'boolean' }, published_at: { type: 'string', format: 'date-time', nullable: true }, draft_html: { type: 'string', nullable: true }, html: { type: 'string', nullable: true } } };
  const settings = { name: { type: 'string' }, slug: { type: 'string' }, description: { type: 'string', nullable: true }, meta_title: { type: 'string', nullable: true, description: 'Title for search engines and link previews (default: the page\'s <title>)' }, meta_description: { type: 'string', nullable: true, description: 'Description for search results and link previews (default: the page\'s <meta name="description">)' }, og_image: { type: 'string', nullable: true, description: 'https address of the link preview image' } };
  const version = { name: 'version', in: 'path', required: true, description: 'Version id from the versions list', schema: { type: 'string' } };
  const obj = { type: 'object' };
  const edits = { type: 'array', items: { type: 'object', required: ['old_str', 'new_str'], properties: { old_str: { type: 'string' }, new_str: { type: 'string' } } } };
  return {
    '/v1/landing-pages': {
      get: { tags, summary: 'Landing pages', description: 'Schema scope. Every landing page, without HTML.', operationId: 'list_landing_pages', responses: { 200: json({ type: 'object' }), ...errors } },
      post: { tags, summary: 'Create a landing page (draft)', description: 'Schema scope. html is the whole document (up to 1,000,000 characters). slug defaults from the name.', operationId: 'create_landing_page', requestBody: body({ type: 'object', required: ['name'], properties: { ...settings, html: { type: 'string' } } }), responses: { 201: json(page, 'Created'), ...errors } }
    },
    '/v1/landing-pages/{slug}': {
      get: { tags, summary: 'A landing page with its HTML', description: 'Schema scope. Draft and published HTML.', operationId: 'get_landing_page', parameters: [slug], responses: { 200: json(page), ...errors } },
      patch: { tags, summary: 'Change a page\'s settings', description: 'Schema scope. Name, page address (a new slug moves the page; the old address stops working), description, and the search and link preview fields. An empty string clears a field.', operationId: 'update_landing_page', parameters: [slug], requestBody: body({ type: 'object', properties: settings }), responses: { 200: json(page), ...errors } }
    },
    '/v1/landing-pages/{slug}/duplicate': { post: { tags, summary: 'Copy a page', description: 'Schema scope. A new draft page with this page\'s draft HTML and settings. name defaults to "<name> (copy)", slug from the name.', operationId: 'duplicate_landing_page', parameters: [slug], requestBody: body({ type: 'object', properties: { name: { type: 'string' }, slug: { type: 'string' }, description: { type: 'string' } } }), responses: { 201: json(page, 'Created'), ...errors } } },
    '/v1/landing-pages/{slug}/versions': { get: { tags, summary: 'Earlier versions', description: 'Schema scope. Saved drafts (the newest 30) and publishes (the newest 30), newest first, without their HTML.', operationId: 'list_landing_page_versions', parameters: [slug], responses: { 200: json(obj), ...errors } } },
    '/v1/landing-pages/{slug}/versions/{version}': { get: { tags, summary: 'One version\'s HTML', description: 'Schema scope.', operationId: 'get_landing_page_version', parameters: [slug, version], responses: { 200: json(obj), ...errors } } },
    '/v1/landing-pages/{slug}/versions/{version}/restore': { post: { tags, summary: 'Restore a version into the draft', description: 'Schema scope. The published page does not change until it is published.', operationId: 'restore_landing_page_version', parameters: [slug, version], responses: { 200: json(page), ...errors } } },
    '/v1/landing-pages/{slug}/preview-links': {
      get: { tags, summary: 'Shareable preview links', description: 'Schema scope. Links made for this page (not their tokens), with active, expires_at, revoked_at and last_used_at.', operationId: 'list_landing_page_preview_links', parameters: [slug], responses: { 200: json(obj), ...errors } },
      post: { tags, summary: 'Make a shareable preview link', description: 'Schema scope. A link that shows the current draft to anyone holding it, without signing in, until it expires (expires_in_hours, default 168, at most 2160) or is revoked. The url is returned only here.', operationId: 'create_landing_page_preview_link', parameters: [slug], requestBody: body({ type: 'object', properties: { expires_in_hours: { type: 'number' }, label: { type: 'string' } } }), responses: { 201: json(obj, 'Created'), ...errors } }
    },
    '/v1/landing-pages/{slug}/draft-link': { post: { tags, summary: 'The page\'s draft address', description: 'Schema scope. One secret address that shows the current draft to anyone holding it, without signing in, and never expires; asking again gives the same address. It is listed with the preview links; revoking it gives the page a new one next time.', operationId: 'get_landing_page_draft_link', parameters: [slug], responses: { 200: json(obj), ...errors } } },
    '/v1/landing-pages/{slug}/preview-links/{link}/revoke': { post: { tags, summary: 'Turn a preview link off', description: 'Schema scope.', operationId: 'revoke_landing_page_preview_link', parameters: [slug, { name: 'link', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: json(obj), ...errors } } },
    '/v1/landing-pages/{slug}/stats': { get: { tags, summary: 'Visits and form submissions by day', description: 'Schema scope. views: each time the published page was opened (UTC days); form_submissions: CRM form submissions sent from the page. days: 1 to 365, default 30.', operationId: 'get_landing_page_stats', parameters: [slug, { name: 'days', in: 'query', required: false, schema: { type: 'integer' } }], responses: { 200: json(obj), ...errors } } },
    '/v1/landing-page-assets': {
      get: { tags, summary: 'Uploaded page assets', description: 'Schema scope. Images and other files uploaded for landing pages, with their public url. ?page=<slug> for one page\'s.', operationId: 'list_landing_page_assets', parameters: [{ name: 'page', in: 'query', required: false, schema: { type: 'string' } }], responses: { 200: json(obj), ...errors } },
      post: { tags, summary: 'Upload a page asset', description: 'Schema scope. url (https on a public host, downloaded by the server) or data_base64. PNG, JPEG, GIF, WebP, AVIF, MP4, WebM or PDF, at most 15 MB (the type is read from the bytes). Returns a stable public https url.', operationId: 'upload_landing_page_asset', requestBody: body({ type: 'object', properties: { url: { type: 'string' }, data_base64: { type: 'string' }, name: { type: 'string' }, page: { type: 'string' } } }), responses: { 201: json(obj, 'Created'), ...errors } }
    },
    '/v1/landing-pages/{slug}/draft': { put: { tags, summary: 'Save the draft', description: 'Schema scope. Either html (the whole document) or edits (find and replace in the current draft; each old_str must match exactly once, applied in order).', operationId: 'save_landing_page_draft', parameters: [slug], requestBody: body({ type: 'object', properties: { html: { type: 'string' }, edits } }), responses: { 200: json(page), ...errors } } },
    '/v1/landing-pages/{slug}/publish': { post: { tags, summary: 'Publish the draft', description: 'Schema scope. The draft becomes the public page.', operationId: 'publish_landing_page', parameters: [slug], responses: { 200: json(page), ...errors } } },
    '/v1/landing-pages/{slug}/unpublish': { post: { tags, summary: 'Take the page down', description: 'Schema scope. The address shows "Page not found" until it is published again; the HTML is kept.', operationId: 'unpublish_landing_page', parameters: [slug], responses: { 200: json(page), ...errors } } },
    '/v1/landing-pages/{slug}/revert': { post: { tags, summary: 'Throw away the draft', description: 'Schema scope. The draft becomes the last published HTML again. 400 if it was never published.', operationId: 'revert_landing_page_draft', parameters: [slug], responses: { 200: json(page), ...errors } } },
    '/v1/landing-pages/{slug}/preview': { get: { tags, summary: 'Where the draft is', description: 'Schema scope. For the page shell on /p/page/{slug}?draft=1: the title and a signed link to the draft HTML, good for an hour.', operationId: 'preview_landing_page', parameters: [slug], responses: { 200: json({ type: 'object', properties: { slug: { type: 'string' }, title: { type: 'string' }, html_url: { type: 'string' }, draft: { type: 'boolean' } } }), ...errors } } },
    '/v1/public/pages/{slug}': { get: { tags, summary: 'A published page (no sign-in)', description: 'For the page shell on /p/page/{slug}: the title and where the HTML is. 404 when the page is missing, archived or not published.', operationId: 'public_landing_page', security: [], parameters: [slug], responses: { 200: json({ type: 'object', properties: { slug: { type: 'string' }, title: { type: 'string' }, html_url: { type: 'string' } } }), 404: { $ref: '#/components/responses/Error' } } } },
    '/v1/public/pages/{slug}/preview': { get: { tags, summary: 'A draft through a preview link (no sign-in)', description: 'For the page shell on /p/page/{slug}?preview=<token>: the title and a signed link to the draft HTML. 404 when the token is unknown, expired or revoked.', operationId: 'public_landing_page_preview', security: [], parameters: [slug, { name: 'token', in: 'query', required: true, schema: { type: 'string' } }], responses: { 200: json(obj), 404: { $ref: '#/components/responses/Error' } } } },
    '/v1/public/pages/{slug}/html': { get: { tags, summary: 'A published page\'s HTML (no sign-in)', description: 'text/html inside a CSP sandbox (scripts, forms, popups; same-origin only on an explicitly configured, dedicated PAGES_URL origin). ?draft=<token> from the preview link serves the draft.', operationId: 'public_landing_page_html', security: [], parameters: [slug, { name: 'draft', in: 'query', required: false, schema: { type: 'string' } }], responses: { 200: { description: 'The page', content: { 'text/html': { schema: { type: 'string' } } } }, 404: { description: 'Page not found (HTML)' } } } }
  };
}

// Live updates for record pages (live.ts)
// Lists (pc_0064): records of one object, static or dynamic. The lists
// themselves are records (/v1/objects/lists); these are about their members.
function listPaths(): Record<string, Schema> {
  const tags = ['Lists'];
  const id = { name: 'id', in: 'path', required: true, description: 'The list\'s record id', schema: { type: 'string', pattern: '^[0-9a-f]{10}$' } };
  const ids = { type: 'object', required: ['ids'], properties: { ids: { type: 'array', maxItems: 10000, items: { type: 'string' } } } };
  const condition = {
    type: 'object', required: ['property', 'operator'],
    description: 'A search filter (the Filter schema: property, operator, value or values, case_sensitive, association), or a comparison with another property through compare_to.',
    properties: {
      property: { type: 'string' }, operator: { type: 'string' }, value: {}, values: { type: 'array', items: {} }, case_sensitive: { type: 'boolean' },
      association: { type: 'object', properties: { object: { type: 'string' }, label_id: { type: 'string' } } },
      compare_to: {
        type: 'object', required: ['property'],
        description: 'Compare with another property instead of a value: of this record (no association), of its associated records (association, with quantifier any or all; all needs at least one), or of the same associated record (the same association object as the condition). Operators eq, neq, lt, lte, gt, gte; text only eq and neq; both sides the same kind (number, date, text).',
        properties: {
          property: { type: 'string' },
          association: { type: 'object', properties: { object: { type: 'string' }, label_id: { type: 'string' } } },
          quantifier: { type: 'string', enum: ['any', 'all'], default: 'any' }
        }
      }
    }
  };
  const definition = {
    type: 'object',
    description: 'A dynamic list\'s filters, stored as JSON text in its definition property. match "all": every group must match, and a group matches when any of its conditions does. match "any": any group, all conditions in it. No groups: every record.',
    properties: { match: { type: 'string', enum: ['all', 'any'] }, groups: { type: 'array', maxItems: 10, items: { type: 'object', properties: { conditions: { type: 'array', minItems: 1, maxItems: 20, items: condition } } } } }
  };
  return {
    '/v1/lists/{id}/records': {
      get: { tags, summary: 'Records in a list', description: 'Read scope. The list\'s members that the caller may open, newest first, each with added_at. A dynamic list\'s members are as of its last refresh (last_refreshed_at).', operationId: 'list_records', parameters: [id, { name: 'properties', in: 'query', description: 'Comma-separated property api_names (default: all the caller may see)', schema: { type: 'string' } }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } }, { name: 'after', in: 'query', description: 'The previous page\'s next', schema: { type: 'string' } }, { name: 'q', in: 'query', description: 'Search the members, as the object\'s table search does (name, email, ...)', schema: { type: 'string' } }, { name: 'count', in: 'query', description: 'none returns total null (faster), only returns the total and no records', schema: { type: 'string', enum: ['with', 'none', 'only'], default: 'with' } }, { name: 'associations', in: 'query', description: 'Comma-separated objects (up to 10): each member gets its associated records of them, with their names (associations)', schema: { type: 'string' } }], responses: { 200: json({ type: 'object', properties: { list: { type: 'object' }, total: { type: 'integer' }, results: { type: 'array', items: { type: 'object' } }, next: { type: 'string', nullable: true } } }), ...errors } }
    },
    '/v1/lists/{id}/members': {
      post: { tags, summary: 'Add records to a static list', description: 'Write scope. {ids} (records the caller may read; others come back in not_found) or {search} (a search request: query, status, filter_groups) for every record it matches. Dynamic lists refuse: their filters decide.', operationId: 'add_list_members', parameters: [id], requestBody: body({ type: 'object', properties: { ids: ids.properties.ids, search: { type: 'object', properties: { query: { type: 'string' }, status: { type: 'string', enum: ['active', 'archived'] }, filter_groups: { type: 'array', maxItems: 5, items: { type: 'object', properties: { filters: { type: 'array', items: ref('Filter') } } } } } } } }), responses: { 200: json({ type: 'object', properties: { added: { type: 'integer' }, members: { type: 'integer' }, not_found: { type: 'array', items: { type: 'string' } } } }), ...errors } },
      delete: { tags, summary: 'Remove records from a static list', description: 'Write scope.', operationId: 'remove_list_members', parameters: [id], requestBody: body(ids), responses: { 200: json({ type: 'object', properties: { removed: { type: 'integer' }, members: { type: 'integer' } } }), ...errors } }
    },
    '/v1/lists/{id}/refresh': {
      post: { tags, summary: 'Refresh a list from its filters', description: 'Write scope and edit access to the list. Works out its members from its definition (at most 60 s) and logs who joined and left. A dynamic list refreshes now instead of waiting for its schedule; a static list with a saved definition is filled once with the records it matches, replacing its members (keep_added_by_hand: true keeps the members people added by hand), and then stays as it is.', operationId: 'refresh_list', parameters: [id], requestBody: { required: false, content: { 'application/json': { schema: { type: 'object', properties: { keep_added_by_hand: { type: 'boolean', default: false } } } } } }, responses: { 200: json({ type: 'object', properties: { added: { type: 'integer' }, removed: { type: 'integer' }, members: { type: 'integer' } } }), ...errors } }
    },
    '/v1/lists/{id}/changes': {
      get: { tags, summary: 'Who joined and left a list', description: 'Read scope. Newest first, for members the caller may open. Page with before = the previous answer\'s next_before.', operationId: 'list_member_changes', parameters: [id, { name: 'limit', in: 'query', schema: { type: 'integer', maximum: 200 } }, { name: 'before', in: 'query', schema: { type: 'integer' } }], responses: { 200: json({ type: 'object' }), ...errors } }
    },
    '/v1/lists/{id}/sql': {
      get: { tags, summary: 'The SQL that picks a list\'s members', description: 'Read scope. For reading only: values are written into the text.', operationId: 'list_sql', parameters: [id], responses: { 200: json({ type: 'object', properties: { sql: { type: 'string' } } }), ...errors } }
    },
    '/v1/lists/preview': {
      post: { tags, summary: 'Try a list definition', description: 'Read scope. How many records the filters match (every record, as a refresh would), up to five the caller may open, and the SQL.', operationId: 'preview_list', requestBody: body({ type: 'object', required: ['object'], properties: { object: { type: 'string', description: 'The listed object\'s api_name' }, definition: definition } }), responses: { 200: json({ type: 'object', properties: { count: { type: 'integer' }, sample: { type: 'array', items: { type: 'object' } }, sql: { type: 'string' } } }), ...errors } }
    }
  };
}

function livePaths(): Record<string, Schema> {
  return {
    '/v1/live/records': { get: {
      tags: ['Live updates'], summary: 'Stream changes to records (CRM web app)',
      description: 'Browser sessions only (API keys and OAuth apps get 403). A Server-Sent Events stream: event `ready` {watching}, then `change` {object, id, by: {actor, name} | null, self} each time a watched record changes (values are not sent; read the record again), and `bulk` {objects} after a big import or recalculation. Records the caller cannot read are left out when the stream opens; 204 when none is left (browsers then stop reconnecting). The stream ends after about 10 minutes; browsers reconnect by themselves.',
      operationId: 'live_records',
      parameters: [{ name: 'watch', in: 'query', required: true, description: 'Up to 200 records as <object>:<id>, comma separated', schema: { type: 'string' } }],
      responses: { 200: { description: 'text/event-stream', content: { 'text/event-stream': { schema: { type: 'string' } } } }, ...errors }
    } }
  };
}

// Webhooks (webhooks.ts, routes/webhooks.ts)
function webhookPaths(): Record<string, Schema> {
  const tags = ['Webhooks'];
  const id = { name: 'id', in: 'path', required: true, schema: { type: 'integer' } };
  const events = ['created', 'updated', 'merged', 'archived', 'restored', 'association_added', 'association_removed', 'property_changed', 'property_cleared'];
  const endpoint = { type: 'object', properties: { name: { type: 'string', maxLength: 100 }, description: { type: 'string', nullable: true }, url: { type: 'string' }, secret_header: { type: 'string', nullable: true, description: 'Optional header sent with every delivery, e.g. for n8n header auth' }, secret_value: { type: 'string', writeOnly: true }, enabled: { type: 'boolean' }, batch_max: { type: 'integer', minimum: 1, maximum: 1000, default: 10, description: 'Most events per POST' } } };
  const subscription = { type: 'object', properties: {
    endpoint_id: { type: 'integer', description: 'Create only' },
    object: { type: 'string', description: 'Object api_name, e.g. contacts (create only)' },
    event: { type: 'string', enum: events },
    properties: { type: 'array', items: { type: 'string' }, description: 'property_changed / property_cleared: the properties watched (required). updated: optional, fire only when one of them changes.' },
    send_properties: { type: 'array', items: { type: 'string' }, maxItems: 3, description: 'Up to 3 properties whose current values are sent with every delivery in record.properties. Empty (default) sends none.' },
    target_object: { type: 'string', nullable: true, description: 'Association events: the other object (null = any)' },
    label_id: { type: 'string', nullable: true, description: 'Association events: one association label (null = any)' },
    filter_groups: { type: 'array', maxItems: 5, items: { type: 'object', properties: { filters: { type: 'array', items: ref('Filter') } } }, description: 'Same as search: filters in a group are ANDed, groups are ORed. Checked against the record when the event is processed (normally milliseconds after the change)' },
    description: { type: 'string', nullable: true },
    enabled: { type: 'boolean' }
  } };
  const delivery = 'Events are POSTed in batches: the events for one endpoint within 50 ms of the first, up to the endpoint batch_max (default 10, 1 to 1000; at most 5 MB per POST), as JSON {batch_id, endpoint_id, attempt, sent_at, events: [...]}, also when there is one event. Each event is {id (the same on retries, for de-duplication), event, object, object_type_id, record_id, occurred_at, changed_by, source, subscription_id, endpoint_id, attempt, record ({id, object_type_id, record_status, properties} with the current values of the subscription send_properties only), changes | change | association | merged_ids}. Each row in the log is one event; batch_id groups them. Headers: X-PCRM-Batch-Id (same on retries), X-PCRM-Event-Count, X-PCRM-Delivery-Attempt, X-PCRM-Signature t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<body>" with the signing secret>. A 2xx answer within 10 seconds is success; otherwise the whole batch is retried after 1, 5, 30, 120, 360, 720 and 1440 minutes, then failed. Kept 30 days.';
  return {
    '/v1/webhooks/events': { get: { tags, summary: 'Event types', operationId: 'list_webhook_events', responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/webhooks/endpoints': {
      get: { tags, summary: 'Endpoints with their subscriptions (admin)', description: 'Never returns secrets. ' + delivery, operationId: 'list_webhook_endpoints', responses: { 200: json({ type: 'object' }), ...errors } },
      post: { tags, summary: 'Add an endpoint (admin)', description: 'Admins (a browser session needs a sign-in within 4 hours; OAuth tokens need the schema scope). url must be https on a public address. The answer holds signing_secret, shown only here (Settings can reveal it later).', operationId: 'create_webhook_endpoint', requestBody: body({ ...endpoint, required: ['name', 'url'] }), responses: { 201: json({ type: 'object' }), ...errors } }
    },
    '/v1/webhooks/endpoints/{id}': {
      get: { tags, summary: 'An endpoint (admin)', operationId: 'get_webhook_endpoint', parameters: [id], responses: { 200: json({ type: 'object' }), ...errors } },
      patch: { tags, summary: 'Change an endpoint (admin)', description: 'Fields not sent stay. secret_header null removes the header. A disabled endpoint keeps its pending deliveries and sends them once enabled.', operationId: 'update_webhook_endpoint', parameters: [id], requestBody: body(endpoint), responses: { 200: json({ type: 'object' }), ...errors } },
      delete: { tags, summary: 'Delete an endpoint (admin)', description: 'Also deletes its subscriptions and deliveries.', operationId: 'delete_webhook_endpoint', parameters: [id], responses: { 204: { description: 'Deleted' }, ...errors } }
    },
    '/v1/webhooks/endpoints/{id}/secret': { post: { tags, summary: 'Reveal the signing secret (admin)', description: 'People only, not OAuth tokens. Logged.', operationId: 'reveal_webhook_secret', parameters: [id], responses: { 200: json({ type: 'object', properties: { signing_secret: { type: 'string' } } }), ...errors } } },
    '/v1/webhooks/endpoints/{id}/rotate-secret': { post: { tags, summary: 'Replace the signing secret (admin)', description: 'The old secret stops at once.', operationId: 'rotate_webhook_secret', parameters: [id], responses: { 200: json({ type: 'object', properties: { signing_secret: { type: 'string' } } }), ...errors } } },
    '/v1/webhooks/endpoints/{id}/test': { post: { tags, summary: 'Send a test event (admin)', description: 'Posts {id, event: "test", ...} now, signed like real deliveries; not stored.', operationId: 'test_webhook_endpoint', parameters: [id], responses: { 200: json({ type: 'object', properties: { ok: { type: 'boolean' }, status: { type: 'integer', nullable: true }, response_ms: { type: 'integer' }, error: { type: 'string', nullable: true } } }), ...errors } } },
    '/v1/webhooks/subscriptions': {
      get: { tags, summary: 'Subscriptions (admin)', operationId: 'list_webhook_subscriptions', parameters: [{ name: 'endpoint_id', in: 'query', required: false, schema: { type: 'integer' } }], responses: { 200: json({ type: 'object' }), ...errors } },
      post: { tags, summary: 'Subscribe an endpoint to an event (admin)', description: 'One object and event per subscription; add several for more. Every object is supported. summary in the answer describes it in words.', operationId: 'create_webhook_subscription', requestBody: body({ ...subscription, required: ['endpoint_id', 'object', 'event'] }), responses: { 201: json({ type: 'object' }), ...errors } }
    },
    '/v1/webhooks/subscriptions/{id}': {
      patch: { tags, summary: 'Change a subscription (admin)', description: 'endpoint_id and object cannot change.', operationId: 'update_webhook_subscription', parameters: [id], requestBody: body(subscription), responses: { 200: json({ type: 'object' }), ...errors } },
      delete: { tags, summary: 'Delete a subscription (admin)', operationId: 'delete_webhook_subscription', parameters: [id], responses: { 204: { description: 'Deleted' }, ...errors } }
    },
    '/v1/webhooks/deliveries': { get: { tags, summary: 'The sent log, newest first (admin)', description: `${delivery} The answer has results, next_before (pass as before for the next page), totals per status for the same filters (all pages) and kept_days.`, operationId: 'list_webhook_deliveries', parameters: ['endpoint_id', 'subscription_id', 'before'].map((name) => ({ name, in: 'query', required: false, schema: { type: 'integer' } })).concat([
      { name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['pending', 'succeeded', 'failed', 'cancelled'] } } as never,
      { name: 'event', in: 'query', required: false, schema: { type: 'string', enum: events } } as never,
      { name: 'object', in: 'query', required: false, schema: { type: 'string' }, description: 'Object api_name' } as never,
      { name: 'record_id', in: 'query', required: false, schema: { type: 'string' } } as never,
      { name: 'since', in: 'query', required: false, schema: { type: 'string', format: 'date-time' }, description: 'Inclusive; a date also works' } as never,
      { name: 'until', in: 'query', required: false, schema: { type: 'string', format: 'date-time' }, description: 'Exclusive; a date also works' } as never,
      { name: 'limit', in: 'query', required: false, schema: { type: 'integer', maximum: 200 } } as never
    ]), responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/webhooks/deliveries/{id}': { get: { tags, summary: 'A delivery with its payload (admin)', operationId: 'get_webhook_delivery', parameters: [id], responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/webhooks/deliveries/{id}/retry': { post: { tags, summary: 'Send a failed delivery again (admin)', description: 'The failed events of its batch come back too and are batched again; the answer says how many (retried).', operationId: 'retry_webhook_delivery', parameters: [id], responses: { 200: json({ type: 'object' }), ...errors } } }
  };
}

// Notification emails (notifications/routes.ts, migrations 0099 and 0100)
function notificationPaths(): Record<string, Schema> {
  const tags = ['Notification emails'];
  const id = { name: 'id', in: 'path', required: true, schema: { type: 'string', pattern: '^[0-9]{1,18}$' } };
  const kind = { type: 'string', enum: ['mention', 'task_assigned', 'invite', 'api', 'test', 'sign_in_as'] };
  const status = { type: 'string', enum: ['queued', 'sending', 'sent', 'failed', 'skipped'] };
  const sender = { type: 'object', nullable: true, properties: {
    provider: { type: 'string', enum: ['google', 'microsoft', 'postmark'] },
    mailbox: { type: 'string', description: 'The user the service account acts as (with Postmark: the from address)' },
    from_address: { type: 'string', description: 'The mailbox or one of its aliases' },
    from_name: { type: 'string', nullable: true },
    enabled: { type: 'boolean' },
    invite_new_users: { type: 'boolean' },
    status: { type: 'string', enum: ['unchecked', 'ok', 'error'], description: 'From the last test' },
    last_error: { type: 'string', nullable: true },
    last_checked_at: { type: 'string', format: 'date-time', nullable: true }
  } };
  const settings = json({ type: 'object', properties: {
    sender,
    providers: { type: 'array', items: { type: 'object', properties: { provider: { type: 'string' }, ready: { type: 'boolean' }, domains: { type: 'array', items: { type: 'string' } } } } },
    ui_url_set: { type: 'boolean' }
  } });
  const email = { type: 'object', properties: {
    id: { type: 'string' }, kind, status,
    source_object: { type: 'string', nullable: true, description: 'pc_0032 note, pc_0034 comment, pc_0033 task, pc_0000 user' },
    source_id: { type: 'string', nullable: true },
    user_id: { type: 'string', nullable: true, description: 'The user it goes to' },
    actor_user_id: { type: 'string', nullable: true, description: 'The user who caused it' },
    to_address: { type: 'string' },
    subject: { type: 'string', nullable: true, description: 'Null until written (emails from triggers are written when sent)' },
    link: { type: 'string', nullable: true },
    attempts: { type: 'integer' },
    next_attempt_at: { type: 'string', format: 'date-time', nullable: true },
    last_error: { type: 'string', nullable: true, description: 'Why it failed or was skipped' },
    provider: { type: 'string', nullable: true },
    from_address: { type: 'string', nullable: true },
    created_by: { type: 'string', nullable: true },
    created_at: { type: 'string', format: 'date-time' },
    sent_at: { type: 'string', format: 'date-time', nullable: true }
  } };
  const delivered = json({ type: 'object', properties: { ok: { type: 'boolean' }, status, error: { type: 'string', nullable: true } } });
  const prefValue = { type: 'string', enum: ['email', 'off'] };
  const prefs = json({ type: 'object', properties: {
    notify_mentions: { ...prefValue, description: 'Being @mentioned in a note or a comment' },
    notify_tasks: { ...prefValue, description: 'A task assigned to them by someone else' },
    sender_on: { type: 'boolean', description: 'Whether notification emails go out at all' }
  } });
  return {
    '/v1/notifications/settings': {
      get: { tags, summary: 'The system sender (admin)', description: 'The address notification emails come from, sent through the Google or Microsoft service account of Settings > Mailboxes, plus which providers are ready. sender is null until set up.', operationId: 'get_notification_settings', responses: { 200: settings, ...errors } },
      put: { tags, summary: 'Set up the system sender (admin)', description: 'Admins; a browser session needs a sign-in within 4 hours. Fields not sent stay. via picks the way out: mailbox (default; the provider follows from the mailbox, which must be in a domain of a ready provider in Settings > Mailboxes) or postmark (Postmark\'s transactional stream from Settings > Sending email; no mailbox, from_address required, on a domain confirmed in Postmark). from_address defaults to the mailbox and must be the mailbox or one of its aliases (checked by the test, not here). Changing the mailbox or From resets the test status.', operationId: 'update_notification_settings', requestBody: body({ type: 'object', properties: {
        via: { type: 'string', enum: ['mailbox', 'postmark'] },
        mailbox: { type: 'string', example: 'noreply@example.com' },
        from_address: { type: 'string', example: 'noreply@example.com' },
        from_name: { type: 'string', nullable: true, example: 'ProfitPad CRM' },
        enabled: { type: 'boolean' },
        invite_new_users: { type: 'boolean', description: 'Email an invite to each user created with an email address' }
      } }), responses: { 200: settings, ...errors } }
    },
    '/v1/notifications/settings/test': { post: { tags, summary: 'Send a test email now (admin)', description: 'Checks the From against the mailbox\'s aliases, then sends one email at once, to address or the admin\'s own. Works while sending is off. Recorded in the log as kind test.', operationId: 'test_notification_email', requestBody: body({ type: 'object', properties: { address: { type: 'string' } } }), responses: { 200: json({ type: 'object', properties: { ok: { type: 'boolean' }, id: { type: 'string' }, to: { type: 'string' }, error: { type: 'string', nullable: true } } }), ...errors } } },
    '/v1/notifications/email': { post: { tags, summary: 'Email CRM users from the system sender (admin)', description: 'Admins, or API keys with the admin scope (and write). Goes to CRM users only: each of to is a user ID or the email address of an active user (400 names any other). One email per user, queued and sent within seconds; follow each with GET /v1/notifications/emails/{id}. text is plain text (blank lines make paragraphs); html is cleaned (no scripts). Either one is required. link (an https URL or a CRM path like /objects/deals/0000000001) adds a button. 409 not_configured while notification emails are off. Users\' notification settings do not apply.', operationId: 'send_notification_email', requestBody: body({ type: 'object', required: ['to', 'subject'], properties: {
      to: { type: 'array', items: { type: 'string' }, maxItems: 50, example: ['0000000001', 'ann@example.com'] },
      subject: { type: 'string', maxLength: 300 },
      text: { type: 'string', maxLength: 50000 },
      html: { type: 'string', maxLength: 100000 },
      link: { type: 'string', maxLength: 2000 },
      link_label: { type: 'string', maxLength: 60, description: 'Button text (default: Open in the CRM)' }
    } }), responses: { 202: json({ type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } }, status }, }, 'Queued'), ...errors } } },
    '/v1/notifications/emails': { get: { tags, summary: 'The sent log, newest first (admin)', description: 'Every notification email of the last 90 days: mentions, tasks assigned, invites, API emails and tests. The answer has results, next_before (pass as before for the next page) and totals per status for the same filters (all pages).', operationId: 'list_notification_emails', parameters: [
      { name: 'status', in: 'query', required: false, schema: status },
      { name: 'kind', in: 'query', required: false, schema: kind },
      { name: 'q', in: 'query', required: false, description: 'Part of the recipient\'s address', schema: { type: 'string' } },
      { name: 'user_id', in: 'query', required: false, schema: { type: 'string' } },
      { name: 'before', in: 'query', required: false, description: 'An id, for the next page', schema: { type: 'string' } },
      { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } }
    ], responses: { 200: json({ type: 'object', properties: { results: { type: 'array', items: email }, next_before: { type: 'string', nullable: true }, totals: { type: 'object', additionalProperties: { type: 'integer' } } } }), ...errors } } },
    '/v1/notifications/emails/{id}': { get: { tags, summary: 'One notification email (admin)', description: 'With its HTML as sent, the mailbox and the provider\'s message id.', operationId: 'get_notification_email', parameters: [id], responses: { 200: json({ ...email, properties: { ...email.properties, html: { type: 'string', nullable: true }, mailbox: { type: 'string', nullable: true }, provider_message_id: { type: 'string', nullable: true } } }), ...errors } } },
    '/v1/notifications/emails/{id}/retry': { post: { tags, summary: 'Send a failed or skipped email again, now (admin)', description: 'A skipped email from a mention or a task is written again first, so it can be skipped again for the same reason. 409 for any other status.', operationId: 'retry_notification_email', parameters: [id], responses: { 200: delivered, ...errors } } },
    '/v1/me/notifications': {
      get: { tags, summary: 'Your own notification settings', description: 'The notify_mentions and notify_tasks properties of the caller\'s user record. Users only (not service keys).', operationId: 'get_my_notification_settings', responses: { 200: prefs, ...errors } },
      put: { tags, summary: 'Change your own notification settings', description: 'Write scope. Works whatever the caller\'s role allows on users, for their own record only; admins change anyone\'s through the users object (PATCH /v1/objects/users/{id} with notify_mentions or notify_tasks). Fields not sent stay.', operationId: 'update_my_notification_settings', requestBody: body({ type: 'object', properties: { notify_mentions: prefValue, notify_tasks: prefValue } }), responses: { 200: prefs, ...errors } }
    }
  };
}

const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string', pattern: '^[0-9a-f]{10}$' } };
const toObjectParam = { name: 'toObject', in: 'path', required: true, description: 'Object api_name or code', schema: { type: 'string' } };
const toIdParam = { name: 'toId', in: 'path', required: true, schema: { type: 'string', pattern: '^[0-9a-f]{10}$' } };
const objectParam = { name: 'object', in: 'path', required: true, description: 'Object api_name (contacts) or code (pc_0010)', schema: { type: 'string' } };
const body = (schema: Schema) => ({ required: true, content: { 'application/json': { schema } } });

function recordPaths(o: ObjectDef): Record<string, Schema> {
  const n = pascal(o.api_name);
  const tag = o.label_plural;
  const base = `/v1/objects/${o.api_name}`;
  const rec = ref(`${n}Record`);
  const list = { type: 'object', properties: { total: { type: 'integer', nullable: true }, total_capped: { type: 'boolean', description: 'Only when true: there are more matches than total' }, results: { type: 'array', items: rec }, next: { type: 'string', nullable: true } } };
  return {
    [base]: {
      get: {
        tags: [tag], summary: `List ${o.label_plural.toLowerCase()}`, operationId: `list_${o.api_name}`,
        parameters: [
          { name: 'limit', in: 'query', schema: { type: 'integer', maximum: 200 } },
          { name: 'after', in: 'query', schema: { type: 'string' } },
          { name: 'properties', in: 'query', description: 'Comma-separated property api_names', schema: { type: 'string' } },
          { name: 'status', in: 'query', description: 'archived = archived records only', schema: { type: 'string', enum: ['active', 'archived'] } }
        ],
        responses: { 200: json(list), ...errors }
      },
      post: {
        tags: [tag], summary: `Create a ${o.label_singular.toLowerCase()}`, operationId: `create_${o.api_name}`,
        requestBody: body({
          type: 'object',
          properties: {
            properties: ref(`${n}Input`),
            associations: { type: 'array', items: ref('AssociationInput') }
          }
        }),
        responses: { 201: json(rec, 'Created'), ...errors }
      }
    },
    // QUERY is the default (see SEARCH_GUIDE); POST keeps operationId
    // search_<object> so clients generated before QUERY keep their names.
    [`${base}/search`]: {
      query: {
        tags: [tag], summary: `Search ${o.label_plural.toLowerCase()}`, operationId: `search_${o.api_name}_query`,
        description: 'The default way to search. QUERY is a read-only HTTP method that carries a body, so it is safe to retry. If your tool cannot send QUERY, use POST on the same path, which takes the same body and returns the same result.',
        requestBody: body(ref('SearchRequest')), responses: { 200: json(list), ...errors }
      },
      post: {
        tags: [tag], summary: `Search ${o.label_plural.toLowerCase()} (POST fallback)`, operationId: `search_${o.api_name}`,
        description: 'For tools that cannot send QUERY. Same body and result as QUERY on this path; prefer QUERY where you can.',
        requestBody: body(ref('SearchRequest')), responses: { 200: json(list), ...errors }
      }
    },
    [`${base}/batch`]: {
      post: {
        tags: [tag], summary: 'Batch create, update or upsert', description: 'Up to 100 records in one all-or-nothing transaction.', operationId: `batch_${o.api_name}`,
        requestBody: body({
          type: 'object', required: ['mode', 'inputs'],
          properties: {
            mode: { type: 'string', enum: ['create', 'update', 'upsert'] },
            id_property: { type: 'string', description: 'Unique text property to match on for upsert' },
            inputs: { type: 'array', maxItems: 100, items: { type: 'object', properties: { id: { type: 'string' }, properties: ref(`${n}Input`) } } }
          }
        }),
        responses: { 200: json({ type: 'object' }), ...errors }
      }
    },
    [`${base}/bulk/update`]: {
      post: {
        tags: [tag], summary: 'Set the same values on many records', operationId: `bulk_update_${o.api_name}`,
        description: 'Up to 500 records in one all-or-nothing transaction. Unique properties are refused. modes sets append, remove or replace (default) per multi-choice dropdown.',
        requestBody: body({
          type: 'object', required: ['ids', 'properties'],
          properties: {
            ids: { type: 'array', maxItems: 500, items: { type: 'string' } },
            properties: ref(`${n}Input`),
            modes: { type: 'object', additionalProperties: { type: 'string', enum: ['append', 'remove', 'replace'] } }
          }
        }),
        responses: { 200: json({ type: 'object', properties: { updated: { type: 'integer' } } }), ...errors }
      }
    },
    [`${base}/bulk/archive`]: {
      post: {
        tags: [tag], summary: 'Archive many records', operationId: `bulk_archive_${o.api_name}`,
        description: 'Up to 500 records in one all-or-nothing transaction; they are archived like DELETE.',
        requestBody: body({ type: 'object', required: ['ids'], properties: { ids: { type: 'array', maxItems: 500, items: { type: 'string' } } } }),
        responses: { 200: json({ type: 'object', properties: { archived: { type: 'integer' } } }), ...errors }
      }
    },
    [`${base}/bulk/restore`]: {
      post: {
        tags: [tag], summary: 'Restore many records', operationId: `bulk_restore_${o.api_name}`,
        description: 'Up to 500 archived records in one all-or-nothing transaction; they are restored like /restore.',
        requestBody: body({ type: 'object', required: ['ids'], properties: { ids: { type: 'array', maxItems: 500, items: { type: 'string' } } } }),
        responses: { 200: json({ type: 'object', properties: { restored: { type: 'integer' } } }), ...errors }
      }
    },
    [`${base}/bulk/permanently-delete`]: {
      post: {
        tags: [tag], summary: 'Permanently delete many archived records', operationId: `bulk_permanently_delete_${o.api_name}`,
        description: 'Admin only. Up to 500 records in one all-or-nothing transaction, each wiped like /permanently-delete (values and history gone, only the id kept). Every id must be archived; cannot be undone.',
        requestBody: body({ type: 'object', required: ['ids'], properties: { ids: { type: 'array', maxItems: 500, items: { type: 'string' } } } }),
        responses: { 200: json({ type: 'object', properties: { deleted: { type: 'integer' } } }), ...errors }
      }
    },
    [`${base}/batch/read`]: {
      post: {
        tags: [tag], summary: 'Batch read', operationId: `batch_read_${o.api_name}`,
        description: 'Up to 100 records by id. Merged ids return their winner with requested_id set; missing ids are listed in not_found.',
        requestBody: body({
          type: 'object', required: ['ids'],
          properties: {
            ids: { type: 'array', maxItems: 100, items: { type: 'string' } },
            properties: { type: 'array', items: { type: 'string' } },
            associations: { type: 'array', maxItems: 10, items: ref('AssociationRequest') }
          }
        }),
        responses: {
          200: json({ type: 'object', properties: { results: { type: 'array', items: rec }, not_found: { type: 'array', items: { type: 'string' } } } }),
          207: json({ type: 'object', description: 'Partial success — some ids were not found; see not_found array.', properties: { results: { type: 'array', items: rec }, not_found: { type: 'array', items: { type: 'string' } } } }),
          ...errors
        }
      }
    },
    [`${base}/merge`]: {
      post: {
        tags: [tag], summary: 'Merge two records', operationId: `merge_${o.api_name}`,
        description: 'The loser is marked merged into the winner (reads of its id return the winner) and its associations move to the winner. Each property keeps the winner\'s value, else the loser\'s; properties overrides chosen values on the merged record.',
        requestBody: body({ type: 'object', required: ['winner_id', 'loser_id'], properties: { winner_id: { type: 'string' }, loser_id: { type: 'string' }, properties: { type: 'object', additionalProperties: true, description: 'Values the merged record ends up with, by property api_name' } } }),
        responses: { 200: json(rec), ...errors }
      }
    },
    [`${base}/{id}/clone`]: {
      post: {
        tags: [tag], summary: `Clone a ${o.label_singular.toLowerCase()}`, operationId: `clone_${o.api_name}`, parameters: [idParam],
        description: 'Creates a new record with the same values, leaving out unique properties, calculations, files, read-only and system properties, and archived dropdown choices. Associations are copied only for the associated records listed in associations, each with the labels the source has it under.',
        requestBody: { ...body({ type: 'object', properties: { associations: { type: 'array', description: 'Records associated with the source that the copy is associated with as well', items: { type: 'object', required: ['object', 'id'], properties: { object: { type: 'string', description: 'Object api_name' }, id: { type: 'string' } } } } } }), required: false },
        responses: { 201: json(rec), ...errors }
      }
    },
    [`${base}/{id}`]: {
      get: {
        tags: [tag], summary: `Get a ${o.label_singular.toLowerCase()}`, operationId: `get_${o.api_name}`,
        parameters: [
          idParam,
          { name: 'properties', in: 'query', description: 'Comma-separated property api_names', schema: { type: 'string' } },
          { name: 'associations', in: 'query', description: 'Comma-separated objects whose associated records to include, e.g. companies,deals', schema: { type: 'string' } },
          { name: 'association_properties', in: 'query', description: 'Properties of associated records, as object:property pairs, e.g. companies:name,companies:domain. Without this only ids and labels are returned', schema: { type: 'string' } }
        ],
        responses: { 200: json(rec), ...errors }
      },
      patch: {
        tags: [tag], summary: `Update a ${o.label_singular.toLowerCase()}`, operationId: `update_${o.api_name}`, parameters: [idParam],
        requestBody: body({ type: 'object', properties: { properties: ref(`${n}Input`) } }),
        responses: { 200: json(rec), ...errors }
      },
      delete: { tags: [tag], summary: 'Archive', description: 'Archives the record (record_status archived). Restore with /restore.', operationId: `archive_${o.api_name}`, parameters: [idParam], responses: { 204: { description: 'Archived' }, ...errors } }
    },
    [`${base}/{id}/dropdown-dates`]: {
      get: {
        tags: [tag], summary: 'When dropdowns were set', operationId: `dropdown_dates_${o.api_name}`,
        description: 'For each dropdown, one period per time it had a value, oldest first: value, label, from and to. to null: it has the value now. from null: not known. can_correct says whether you may correct them.',
        parameters: [idParam, { name: 'property', in: 'query', description: 'One dropdown by api_name', schema: { type: 'string' } }],
        responses: { 200: json({ type: 'object' }), ...errors }
      }
    },
    [`${base}/{id}/dropdown-dates/{property}`]: {
      put: {
        tags: [tag], summary: 'Correct when a dropdown was set', operationId: `correct_dropdown_dates_${o.api_name}`,
        description: 'Needs the Correct dropdown dates permission. Send every period that should remain: one left out is removed. A period without to ends when the next one starts; the value the record has now stays, as the newest and without to. The change history keeps what happened and gets a row <property>__dates. Starts no automations or webhooks.',
        parameters: [idParam, { name: 'property', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: body({ type: 'object', required: ['periods'], properties: { periods: { type: 'array', maxItems: 500, items: { type: 'object', required: ['value'], properties: { value: { type: 'string' }, from: { type: 'string', format: 'date-time', nullable: true }, to: { type: 'string', format: 'date-time', nullable: true } } } } } }),
        responses: { 200: json({ type: 'object' }), ...errors }
      }
    },
    [`${base}/{id}/history`]: {
      get: {
        tags: [tag], summary: 'Property change history', operationId: `history_${o.api_name}`,
        description: 'Newest first. Each row has changed_by (user:<id>, api:<key prefix>, system:<job>, ...) with changed_by_name for users, source, via (crm_ui, api, mcp, calculation or other) and the api_key_id / api_key_name used. facets lists the property, changed_by and via values of the whole history, for filters. Changes made before via was recorded show other when they cannot be told apart.',
        parameters: [
          idParam,
          { name: 'property', in: 'query', description: "A property api_name, or 'association'", schema: { type: 'string' } },
          { name: 'changed_by', in: 'query', description: 'An actor, e.g. user:<id>', schema: { type: 'string' } },
          { name: 'via', in: 'query', schema: { type: 'string', enum: ['crm_ui', 'api', 'mcp', 'calculation', 'other'] } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 100, maximum: 1000 } }
        ], responses: { 200: json({ type: 'object' }), ...errors } }
    },
    [`${base}/{id}/permanently-delete`]: {
      post: { tags: [tag], summary: 'Permanently delete', description: 'Admin only. Send {"confirm": "<record ID>"}. Wipes every value and the history; cannot be undone.', operationId: `permanently_delete_${o.api_name}`, parameters: [idParam], responses: { 204: { description: 'Deleted' }, ...errors } }
    },
    ...(o.api_name === 'contacts' ? {
      [`${base}/{id}/erase-preview`]: {
        get: { tags: [tag], summary: 'What erasing a person does', description: 'Admin only. Counts, by object, of the records erasing this contact would wipe (erase), keep because another contact is on them (keep_shared) and only unassociate (unassociate), plus page views, campaign sends and email events.', operationId: 'erase_preview_contacts', parameters: [idParam], responses: { 200: json({ type: 'object' }), ...errors } }
      },
      [`${base}/{id}/erase`]: {
        post: { tags: [tag], summary: 'Erase a person (GDPR)', description: 'Admin only. Send {"confirm": "<contact ID>"}. Wipes the contact, contacts merged into it, its activities, comments and files that no other contact shares, page views, campaign sends, email events and automation runs, and puts a hash of each address on the suppression list. Companies, deals and other records stay, unassociated. Cannot be undone; logged in the security log.', operationId: 'erase_contacts', parameters: [idParam], responses: { 200: json({ type: 'object', properties: { erased: { type: 'boolean' }, counts: { type: 'object' } } }), ...errors } }
      },
      [`${base}/{id}/personal-data`]: {
        get: { tags: [tag], summary: 'Export a person\'s data (GDPR)', description: 'Admin only. A ZIP with data.json (the contact, records about them, associated record names, page views, campaign sends, email events, list memberships, history, files) and the files themselves while they fit (25 MB each, 250 MB in all). Logged in the security log.', operationId: 'personal_data_contacts', parameters: [idParam], responses: { 200: { description: 'ZIP archive', content: { 'application/zip': { schema: { type: 'string', format: 'binary' } } } }, ...errors } }
      }
    } : {}),
    [`${base}/{id}/associations`]: {
      get: { tags: [tag], summary: 'List associations', description: 'Every association of this record with a record the caller may read, one row per label, oldest first, up to 1000 a page (next for the rest).', operationId: `associations_${o.api_name}`, parameters: [idParam, { name: 'to_object', in: 'query', schema: { type: 'string' } }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 1000, default: 1000 } }, { name: 'after', in: 'query', description: 'The previous page\'s next', schema: { type: 'string' } }], responses: { 200: json({ type: 'object', properties: { results: { type: 'array', items: { type: 'object' } }, next: { type: 'string', nullable: true } } }), ...errors } }
    },
    [`${base}/{id}/associated`]: {
      get: { tags: [tag], summary: 'Associated record counts', description: 'Read scope. How many active records of each object the caller may read are associated with this record (objects with none, or that the caller cannot read, are left out).', operationId: `associated_counts_${o.api_name}`, parameters: [idParam], responses: { 200: json({ type: 'object', properties: { results: { type: 'array', items: { type: 'object', properties: { object: { type: 'string' }, total: { type: 'integer' } } } } } }), ...errors } }
    },
    [`${base}/{id}/associated/{other}`]: {
      get: {
        tags: [tag], summary: 'Associated records of one object',
        description: 'Read scope. The active records of another object associated with this one that the caller may read, in the order they were first associated, a page at a time, each with its associations (label_id, label, side).',
        operationId: `associated_${o.api_name}`,
        parameters: [
          idParam,
          { name: 'other', in: 'path', required: true, description: 'The other object (api_name)', schema: { type: 'string' } },
          { name: 'properties', in: 'query', description: 'Comma-separated property api_names (default: all the caller may see)', schema: { type: 'string' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 1000, default: 10 } },
          { name: 'after', in: 'query', description: 'The previous page\'s next', schema: { type: 'string' } }
        ],
        responses: { 200: json({ type: 'object', properties: { total: { type: 'integer' }, results: { type: 'array', items: { type: 'object' } }, next: { type: 'string', nullable: true } } }), ...errors }
      }
    },
    [`${base}/{id}/activities`]: {
      get: {
        tags: [tag], summary: 'Activity stream',
        description: 'Read scope. The calls, emails, notes, tasks, signing requests and form submissions associated with this record that the caller may read, merged newest first (by start, sent, due or submitted time, else created), a page at a time. Bodies are short plain-text previews (body_cut marks one that was cut); read the activity itself for the whole body. counts has every associated activity of each type, whatever the filters; thread_sizes how many associated emails each thread on this page has. An email may also have unread (incoming, and the signed-in user has not opened it), from_user_id (the CRM user who sent it) and attachments (names).',
        operationId: `activities_${o.api_name}`,
        parameters: [
          idParam,
          { name: 'types', in: 'query', description: 'Comma-separated activity objects (default: all)', schema: { type: 'string' } },
          { name: 'call_type', in: 'query', description: 'Only meetings, or only calls that are not meetings (default: both). Other activities are not filtered by it', schema: { type: 'string', enum: ['call', 'meeting'] } },
          { name: 'q', in: 'query', description: 'Words that must all appear (title, subject, body, addresses, answers)', schema: { type: 'string' } },
          { name: 'since', in: 'query', description: 'Only activities at or after this date and time', schema: { type: 'string', format: 'date-time' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 25 } },
          { name: 'after', in: 'query', description: 'The previous page\'s next', schema: { type: 'string' } }
        ],
        responses: { 200: json({ type: 'object', properties: { results: { type: 'array', items: { type: 'object', properties: { object: { type: 'string' }, at: { type: 'string' }, record: { type: 'object' }, body_cut: { type: 'boolean' }, unread: { type: 'boolean' }, from_user_id: { type: 'string' }, attachments: { type: 'array', items: { type: 'string' } } } } }, next: { type: 'string', nullable: true }, counts: { type: 'object' }, thread_sizes: { type: 'object' }, call_type_filter: { type: 'boolean', description: 'Whether call_type can be used here: false when the caller cannot see the type of a call' } } }), ...errors }
      }
    },
    ...(o.api_name !== 'contacts' && o.associates_with.includes('contacts') ? { [`${base}/{id}/sms-contacts`]: {
      get: {
        tags: [tag], summary: 'Contacts to text',
        description: 'Read scope. The active contacts associated with this record that the caller may read, for the Texts tab: the one with the newest text first, then those without texts, newest created first. texts counts the ones the caller may read.',
        operationId: `sms_contacts_${o.api_name}`,
        parameters: [
          idParam,
          { name: 'q', in: 'query', description: 'Part of the name', schema: { type: 'string' } },
          { name: 'contact', in: 'query', description: 'A contact ID to include even when it is past the first 100', schema: { type: 'string' } }
        ],
        responses: { 200: json({ type: 'object', properties: { results: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string', nullable: true }, texts: { type: 'integer' }, last_text_at: { type: 'string', nullable: true } } } }, total: { type: 'integer' }, unlisted_number: { type: 'string', nullable: true, description: 'Companies: the company\'s phone number, when it can be texted and no contact has it' } } }), ...errors }
      }
    } } : {}),
    [`${base}/{id}/associations/{toObject}/{toId}`]: {
      put: { tags: [tag], summary: 'Associate', description: 'Associates this record with another. Optional body {"label_id"}; without it the default unlabeled type is used.', operationId: `associate_${o.api_name}`, parameters: [idParam, toObjectParam, toIdParam], requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { label_id: { type: 'string' } } } } } }, responses: { 200: json({ type: 'object' }), ...errors } },
      delete: { tags: [tag], summary: 'Remove association', description: 'Removes one label (label_id query parameter) or every label between the two records.', operationId: `dissociate_${o.api_name}`, parameters: [idParam, toObjectParam, toIdParam, { name: 'label_id', in: 'query', schema: { type: 'string' } }], responses: { 200: json({ type: 'object' }), ...errors } }
    },
    [`${base}/imports`]: {
      post: { tags: [tag], summary: 'Import', description: 'CSV or JSON, create or upsert (id_property: a unique text property; rows without a value for it are created). Dropdown cells match a choice by internal value, then by label. new_options adds dropdown choices first (needs the schema scope, or a dropdown that allows added choices). dry_run checks every row and saves nothing. batch_id (a UUID) groups calls into one import in the history, file_name names it, row_numbers (one per row) puts the source\'s row numbers in errors, and skipped ([{ row, error }]) records rows the caller left out. Bad rows are reported without stopping the import.', operationId: `import_${o.api_name}`, requestBody: body({ type: 'object', required: ['format', 'data'], properties: { format: { type: 'string', enum: ['csv', 'json'] }, data: {}, mode: { type: 'string', enum: ['create', 'upsert'] }, id_property: { type: 'string' }, new_options: { type: 'object', additionalProperties: { type: 'array', items: { type: 'object', required: ['api_value'], properties: { api_value: { type: 'string' }, label: { type: 'string' } } } } }, dry_run: { type: 'boolean' }, batch_id: { type: 'string', format: 'uuid' }, file_name: { type: 'string' }, row_numbers: { type: 'array', items: { type: 'integer' } }, skipped: { type: 'array', items: { type: 'object', properties: { row: { type: 'integer' }, error: { type: 'string' } } } } } }), responses: { 201: json({ type: 'object' }), ...errors } }
    },
    [`${base}/exports`]: {
      post: { tags: [tag], summary: 'Export a search as CSV or Excel', description: 'Same body as search, plus headings and format. Up to 1,000,000 records: Record ID, then the requested properties in order, each once and at most 200 (every property you can see when none). A large export is sent while it is made: if the connection ends early, the file is not complete. The x-record-count header says how many records it has (for a large one, how many matched when it started). CSV puts an apostrophe in front of text a spreadsheet would run as a formula (not phone numbers); an import takes it off. headings: names (default) uses internal names and values; labels uses property and dropdown choice labels, which an import matches. format: csv (default), or xlsx for an Excel workbook, with times in time_zone (an IANA name, default UTC) and cells cut at Excel\'s 32,767 characters. Logged in the export history.', operationId: `export_${o.api_name}`, requestBody: body({ allOf: [ref('SearchRequest'), { type: 'object', properties: { headings: { type: 'string', enum: ['names', 'labels'] }, format: { type: 'string', enum: ['csv', 'xlsx'] }, time_zone: { type: 'string' } } }] }), responses: { 200: { description: 'The file', content: { 'text/csv': { schema: { type: 'string' } }, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { schema: { type: 'string', format: 'binary' } } } }, ...errors } }
    },
    [`${base}/{id}/restore`]: {
      post: { tags: [tag], summary: 'Restore from archived', operationId: `restore_${o.api_name}`, parameters: [idParam], responses: { 200: json(rec), ...errors } }
    },
    ...(o.associates_with.includes('lines') && o.api_name !== 'products' ? {
      [`${base}/{id}/lines/copy`]: {
        post: {
          tags: [tag], summary: 'Copy line items from another record', operationId: `copy_lines_${o.api_name}`,
          description: 'Copies the active line items of another record that has line items (for example a deal) onto this one. Each copy keeps its association with the product and every property except unique, read-only and calculated ones, which start blank.',
          parameters: [idParam],
          requestBody: body({ type: 'object', required: ['from_object', 'from_id'], properties: { from_object: { type: 'string' }, from_id: { type: 'string' } } }),
          responses: { 200: json({ type: 'object', properties: { copied: { type: 'integer' }, ids: { type: 'array', items: { type: 'string' } } } }), ...errors }
        }
      }
    } : {})
  };
}

// The general tags, then one collapsible "Objects" parent in the docs sidebar
// holding a tag per object (nested tags: Scalar reads parent, as in OpenAPI
// 3.2). An object named like a general tag (the Files object and the Files
// upload routes) shares that tag and stays at the top level.
function withObjectTags(objects: { label_plural: string; object_type_id: string; description?: string | null }[], general: { name: string; description?: string }[]) {
  const taken = new Set(general.map((t) => t.name));
  return [
    ...general,
    { name: 'Objects', description: 'Records of each object: list, search, create, change, delete, associations and import. Objects and their properties come from the live schema.' },
    ...objects
      .filter((o) => !taken.has(o.label_plural))
      .map((o) => ({ name: o.label_plural, parent: 'Objects', description: `${o.object_type_id}${o.description ? ': ' + o.description : ''}` }))
  ];
}

export async function buildOpenApi(serverUrl: string): Promise<Schema> {
  const reg = await getRegistry();
  const objects = reg.objects.filter((o) => o.record_status === 'active');
  const schemas: Record<string, Schema> = {
    Error: { type: 'object', properties: { error: { type: 'string' }, message: { type: 'string' }, details: {} } },
    Filter: {
      type: 'object', required: ['property', 'operator'],
      properties: {
        property: { type: 'string', description: 'A property api_name, or "__list" for list membership: operator in (in any of the lists) or not_in (in none of them), values the ids of lists of the same object (lists, as of their last refresh). "__automation" for what automations did, values automation ids: operator enrolled_or_modified_by (ever enrolled, changed or created by any of them) or not_enrolled_or_modified_by (by none of them), in (ever enrolled by any of them) or not_in (by none of them), modified_by (ever changed or created by any of them, whatever object they run on) or not_modified_by (by none of them); the operators other than in and not_in apply to "__automation" only. On contacts also "__campaign_<event>" for email campaign activity (event: sent, delivered, opened, clicked, replied, unsubscribed, bounced, complained): in / not_in with values the campaign ids, has_property / not_has_property for any campaign, last_n_days with value n' },
        operator: { type: 'string', enum: [...OPERATORS] },
        value: { description: 'Single value (eq, neq, lt, lte, gt, gte, contains, not_contains, starts_with, ends_with; on dropdowns contains and not_contains search the option labels; a whole number of days for last_n_days, next_n_days, more_than_n_days_ago on dates)' },
        values: { type: 'array', items: {}, description: 'Several values (in, not_in, contains_all, between)' },
        case_sensitive: { type: 'boolean', description: 'Text only. false: eq, neq, in and not_in ignore case. true: contains, not_contains, starts_with and ends_with match case. Omitted: equality is exact, the others ignore case' },
        association: {
          type: 'object', required: ['object'],
          properties: { object: { type: 'string', example: 'companies' }, label_id: { type: 'string', description: 'Only associations under this association label' } },
          description: 'Filter on associated records: property is a property of this object, and the record matches when at least one active associated record of it, one the caller can read, meets the condition. property "__count" filters on how many associated records there are instead: has_property (any), not_has_property (none), or eq, neq, gt, gte, lt, lte, between with whole numbers. Search (and exports) only; sharing rules and webhook filters refuse it'
        }
      }
    },
    SearchRequest: {
      type: 'object',
      properties: {
        filter_groups: { type: 'array', maxItems: 5, description: 'Groups are ORed; filters inside a group are ANDed', items: { type: 'object', properties: { filters: { type: 'array', items: ref('Filter') } } } },
        query: { type: 'string', description: 'Matches name (case-insensitive substring)' },
        sorts: { type: 'array', items: { type: 'object', properties: { property: { type: 'string' }, direction: { type: 'string', enum: ['asc', 'desc'] } } } },
        properties: { type: 'array', items: { type: 'string' } },
        limit: { type: 'integer', maximum: 200 },
        after: { type: 'string' },
        status: { type: 'string', enum: ['active', 'archived'] },
        count: { type: 'string', enum: ['with', 'none', 'only', 'exact'], default: 'with', description: 'Counting every match can be slow: none returns total null, only returns the total and no records. A query of one or two characters stops counting at 10,000 (total_capped true: there are more than total); exact returns the full total and no records' }
      }
    },
    AssociationRequest: {
      type: 'object', required: ['object'],
      properties: {
        object: { type: 'string', description: 'Associated object api_name or code' },
        properties: { type: 'array', items: { type: 'string' }, description: 'Properties of the associated records to return; omit for ids and labels only' },
        limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Associated records per record (default 100, oldest associations first)' }
      }
    },
    AssociatedRecord: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        labels: { type: 'array', items: { type: 'object', properties: { label_id: { type: 'string' }, label: { type: 'string', nullable: true } } } },
        properties: { type: 'object', additionalProperties: true }
      }
    },
    AssociationInput: { type: 'object', required: ['object', 'id'], properties: { object: { type: 'string' }, id: { type: 'string' }, label_id: { type: 'string' } } },
    PropertyCreate: {
      type: 'object', required: ['api_name', 'label', 'type'],
      properties: {
        api_name: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9._]{0,62}$', description: 'Immutable' },
        label: { type: 'string', maxLength: 63 },
        type: { type: 'string', enum: ['text', 'number', 'dropdown', 'date', 'datetime', 'calculation', 'file', 'email', 'phone'] },
        description: { type: 'string' },
        options: { type: 'object', description: 'Type-specific options; see docs/property-types.md' },
        dropdown_options: { type: 'array', items: { type: 'object', properties: { api_value: { type: 'string' }, label: { type: 'string' } } } },
        calc_sql: { type: 'string', description: 'SQL expression evaluated per record; the record is aliased r' },
        calc_output_type: { type: 'string', enum: ['text', 'number', 'date', 'datetime'] }
      }
    }
  };
  for (const o of objects) Object.assign(schemas, objectSchemas(o));

  const publicKeyParam = { name: 'key', in: 'path', required: true, schema: { type: 'string' } };
  const paths: Record<string, Schema> = {
    '/v1/schema': {
      get: { tags: ['Schema'], summary: 'List objects', operationId: 'list_objects', responses: { 200: json({ type: 'object' }), ...errors } },
      post: {
        tags: ['Schema'], summary: 'Create an object', description: 'Creates a custom object; it gets the next free pc_2xxx code.', operationId: 'create_object',
        requestBody: body({ type: 'object', required: ['api_name', 'label_singular', 'label_plural'], properties: { api_name: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,62}$' }, label_singular: { type: 'string' }, label_plural: { type: 'string' }, description: { type: 'string' }, icon: { type: 'string', description: 'Lucide icon name for menus, like handshake' }, activity_types: { type: 'array', items: { type: 'string', enum: ['calls', 'emails', 'sms_messages', 'form_submissions'] }, description: 'The activities its records show besides notes and tasks (default none); sms_messages shows the texts of their contacts' } } }),
        responses: { 201: json({ type: 'object' }, 'Created'), ...errors }
      }
    },
    '/v1/schema/{object}': {
      get: { tags: ['Schema'], summary: 'Get an object with its properties', description: 'Includes `permissions` ({create, edit, delete}) for the caller, from their roles and the key\'s scopes; each property\'s `read_only` also covers properties the caller\'s roles make read-only. Record-level access can still refuse a single record; a single record read returns `can_edit` for that.', operationId: 'get_object', parameters: [objectParam], responses: { 200: json({ type: 'object' }), ...errors } },
      patch: { tags: ['Schema'], summary: 'Relabel an object or change its icon', operationId: 'update_object', parameters: [objectParam], requestBody: body({ type: 'object', properties: { label_singular: { type: 'string' }, label_plural: { type: 'string' }, description: { type: 'string' }, icon: { type: 'string', nullable: true, description: 'Lucide icon name for menus, like handshake; null goes back to the default; left out, it stays' }, activity_types: { type: 'array', items: { type: 'string', enum: ['calls', 'emails', 'sms_messages', 'form_submissions'] }, description: 'Custom objects only: the activities its records show besides notes and tasks. Replaces the list; left out, it stays' } } }), responses: { 200: json({ type: 'object' }), ...errors } }
    },
    '/v1/schema/{object}/properties': {
      get: { tags: ['Schema'], summary: 'List properties', operationId: 'list_properties', parameters: [objectParam], responses: { 200: json({ type: 'object' }), ...errors } },
      post: { tags: ['Schema'], summary: 'Create a property', operationId: 'create_property', parameters: [objectParam], requestBody: body(ref('PropertyCreate')), responses: { 201: json({ type: 'object' }, 'Created'), ...errors } }
    },
    '/v1/schema/{object}/properties/{property}': {
      patch: { tags: ['Schema'], summary: 'Update label, description, options or calculation', description: 'Send any of label, description, options (replaces them), calc_sql and calc_output_type. type changes only for name: {"type": "calculation", "calc_sql": "..."} makes it a text calculation (read-only; contacts start that way), {"type": "text"} makes it writable text again, keeping the last calculated names.', operationId: 'update_property', parameters: [objectParam, { name: 'property', in: 'path', required: true, schema: { type: 'string' } }], requestBody: body({ type: 'object' }), responses: { 200: json({ type: 'object' }), ...errors } },
      delete: { tags: ['Schema'], summary: 'Delete a property', description: 'Admin only, archived properties only. Send {"confirm": "<api_name>"}. Drops the column and its data.', operationId: 'delete_property', parameters: [objectParam, { name: 'property', in: 'path', required: true, schema: { type: 'string' } }], responses: { 204: { description: 'Deleted' }, ...errors } }
    },
    '/v1/schema/{object}/calculations/test': {
      post: { tags: ['Schema'], summary: 'Try a calculation on one record', description: 'Runs the same checks as saving a calculation, then evaluates it on record_id. Nothing is saved. Returns the value as text (null when empty), the properties it reads, and the time in milliseconds.', operationId: 'test_calculation', parameters: [objectParam], requestBody: body({ type: 'object', required: ['calc_sql', 'calc_output_type', 'record_id'], properties: { calc_sql: { type: 'string' }, calc_output_type: { type: 'string', enum: ['text', 'number', 'date', 'datetime'] }, record_id: { type: 'string', description: 'Record of this object to evaluate on' } } }), responses: { 200: json({ type: 'object', properties: { value: { type: 'string', nullable: true }, dependencies: { type: 'array', items: { type: 'object' } }, ms: { type: 'number' } } }), ...errors } }
    },
    '/v1/association-labels': {
      get: { tags: ['Schema'], summary: 'List association labels', description: 'Active labels; object narrows to labels touching that object. include_archived=true adds archived ones with record_status, and association_count for labelled ones.', operationId: 'list_association_labels', parameters: [{ name: 'object', in: 'query', schema: { type: 'string' } }, { name: 'include_archived', in: 'query', schema: { type: 'boolean' } }], responses: { 200: json({ type: 'object' }), ...errors } },
      post: { tags: ['Schema'], summary: 'Create an association label', description: 'from_object and to_object are object api_names. label names the association as seen from from_object (1 to 63 characters); inverse_label as seen from to_object. is_symmetric (same object on both sides) reads the same both ways and has no inverse. max_to_per_from and max_from_per_to cap how many associations with this label one record may have.', operationId: 'create_association_label', requestBody: body({ type: 'object', required: ['from_object', 'to_object', 'label'], properties: { from_object: { type: 'string' }, to_object: { type: 'string' }, label: { type: 'string' }, inverse_label: { type: 'string' }, is_symmetric: { type: 'boolean' }, max_to_per_from: { type: 'integer', minimum: 1 }, max_from_per_to: { type: 'integer', minimum: 1 } } }), responses: { 201: json({ type: 'object' }, 'Created'), ...errors } }
    },
    '/v1/association-labels/{id}': {
      patch: { tags: ['Schema'], summary: 'Change an association label', description: 'Custom labels only (not native ones or the unlabelled default association). Send any of label, inverse_label (null or "" clears it), max_to_per_from and max_from_per_to (null clears a limit; a limit below what a record already has is refused), record_status (archived labels keep their associations but take no new ones).', operationId: 'update_association_label', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: body({ type: 'object', properties: { label: { type: 'string' }, inverse_label: { type: 'string', nullable: true }, max_to_per_from: { type: 'integer', nullable: true }, max_from_per_to: { type: 'integer', nullable: true }, record_status: { type: 'string', enum: ['active', 'archived'] } } }), responses: { 200: json({ type: 'object' }), ...errors } }
    },
    '/v1/schema-changes': { get: { tags: ['Schema'], summary: 'Audit log of schema changes', operationId: 'schema_changes', responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/currencies': {
      get: { tags: ['Currencies'], summary: 'List currencies', description: 'Every currency with its current rate: rate_to_base is what 1 unit is worth in the base currency; rate_date and rate_source (manual or provider) say where it came from; rate_manual is true when an admin pinned it in automatic mode.', operationId: 'list_currencies', responses: { 200: json({ type: 'object' }), ...errors } },
      post: { tags: ['Currencies'], summary: 'Add a currency (admin)', description: 'rate_to_base is optional (1 unit in base units). In automatic mode a typed rate is pinned and a blank one is looked up right away. add_to_dropdowns (default true) adds it to every currency dropdown that money properties use.', operationId: 'add_currency', requestBody: body({ type: 'object', required: ['code', 'name'], properties: { code: { type: 'string', pattern: '^[A-Z]{3}$' }, name: { type: 'string' }, symbol: { type: 'string' }, decimals: { type: 'integer', minimum: 0, maximum: 6 }, rate_to_base: { type: 'number' }, add_to_dropdowns: { type: 'boolean', default: true } } }), responses: { 201: json({ type: 'object' }, 'Created'), ...errors } }
    },
    '/v1/currencies/{code}': { patch: { tags: ['Currencies'], summary: 'Change a currency or set its rate (admin)', description: 'rate_to_base sets the rate by hand for today (in automatic mode it pins it, and lookups leave it alone). rate_manual false unpins it and looks it up right away. record_status archives or restores it (not the base).', operationId: 'update_currency', parameters: [{ name: 'code', in: 'path', required: true, schema: { type: 'string' } }], requestBody: body({ type: 'object', properties: { name: { type: 'string' }, symbol: { type: 'string' }, decimals: { type: 'integer' }, rate_to_base: { type: 'number' }, rate_manual: { type: 'boolean' }, record_status: { type: 'string', enum: ['active', 'archived'] } } }), responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/currency-settings': {
      get: { tags: ['Currencies'], summary: 'Currency settings', description: 'Base currency, mode (manual or automatic), schedule, provider, the last lookup and the next one due, and the schedules and providers to choose from.', operationId: 'get_currency_settings', responses: { 200: json({ type: 'object' }), ...errors } },
      put: { tags: ['Currencies'], summary: 'Change currency settings (admin)', description: 'Changing base_currency converts every rate to the new base through today\'s rates. The new base can be any ISO 4217 code: one not in the list is added (base_name, base_decimals) and offered in the currency dropdowns. It needs a rate against the current base: base_rate (1 current base = base_rate of the new one) types it; without one, automatic mode looks it up and manual mode refuses. Turning on automatic mode, or changing the provider or base while it is on, looks up rates right away (result in fetch).', operationId: 'update_currency_settings', requestBody: body({ type: 'object', properties: { base_currency: { type: 'string' }, base_rate: { type: 'number' }, base_name: { type: 'string' }, base_decimals: { type: 'integer' }, mode: { type: 'string', enum: ['manual', 'automatic'] }, schedule: { type: 'string', enum: ['daily', 'every_2_days', 'weekly', 'every_14_days', 'monthly', 'quarterly'] }, provider: { type: 'string', enum: ['frankfurter', 'ecb'] } } }), responses: { 200: json({ type: 'object' }), ...errors } }
    },
    '/v1/calculation-settings': {
      get: { tags: ['Schema'], summary: 'Calculation settings', description: 'When the nightly full recompute of every calculation runs (nightly_hour, 0 to 23, in nightly_time_zone), when it last ran and the next run, and the work waiting: waiting_now (changed records and records one association away), waiting_later (two and three associations away, and the nightly run; done only when nothing waits now) and chains_waiting (changes not yet followed to two and three associations away). Needs the Properties permission.', operationId: 'get_calculation_settings', responses: { 200: json({ type: 'object' }), ...errors } },
      put: { tags: ['Schema'], summary: 'Change calculation settings', description: 'The nightly run starts within 5 minutes after the hour, once a day. A new time counts from the next day when it already ran today. Needs the Properties permission (or the schema scope).', operationId: 'update_calculation_settings', requestBody: body({ type: 'object', properties: { nightly_hour: { type: 'integer', minimum: 0, maximum: 23 }, nightly_time_zone: { type: 'string', description: 'An IANA time zone such as America/New_York' } } }), responses: { 200: json({ type: 'object' }), ...errors } }
    },
    '/v1/currency-rates/fetch': { post: { tags: ['Currencies'], summary: 'Look up rates now (admin)', description: 'Automatic mode only. With {"if_due": true} it looks up only when the schedule says so, for an outside scheduler such as n8n; the API also checks every hour on its own.', operationId: 'fetch_currency_rates', requestBody: body({ type: 'object', properties: { if_due: { type: 'boolean' } } }), responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/currency-rates': { get: { tags: ['Currencies'], summary: 'Rate history', description: 'The rate used each day, newest first: 1 from_code = rate to_code (the base that day), source manual or provider.', operationId: 'list_currency_rates', parameters: [{ name: 'code', in: 'query', required: false, schema: { type: 'string' }, description: 'A currency, either side' }, { name: 'date_from', in: 'query', required: false, schema: { type: 'string' }, description: 'YYYY-MM-DD' }, { name: 'date_to', in: 'query', required: false, schema: { type: 'string' }, description: 'YYYY-MM-DD' }, { name: 'limit', in: 'query', required: false, schema: { type: 'integer' }, description: '1 to 1000, default 200' }], responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/currency-rates/convert': { get: { tags: ['Currencies'], summary: 'Convert an amount', description: 'At the current rates, or at the rate in effect on date. converted is null when a rate is unknown. Views and reports use convert_currency in SQL instead.', operationId: 'convert_currency', parameters: [{ name: 'amount', in: 'query', required: false, schema: { type: 'number' }, description: 'Default 1' }, { name: 'from', in: 'query', required: true, schema: { type: 'string' }, description: 'Currency code' }, { name: 'to', in: 'query', required: false, schema: { type: 'string' }, description: 'Default the base currency' }, { name: 'date', in: 'query', required: false, schema: { type: 'string' }, description: 'YYYY-MM-DD; default the current rates' }], responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/api-keys': { get: { tags: ['Admin'], summary: 'List API keys', operationId: 'list_api_keys', parameters: [{ name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['active', 'inactive', 'all'] }, description: 'Filter by key status. active (default) = not revoked and not expired; inactive = revoked or expired; all = everything.' }], responses: { 200: json({ type: 'object' }), ...errors } }, post: { tags: ['Admin'], summary: 'Create an API key', description: 'The key is returned once and never shown again. Every key belongs to a user and acts as that user (never more: the admin scope needs a user with an admin role). Keys expire after 90 days unless expires_in_days or expires_at says otherwise (at most a year). From a browser session this needs a sign-in within the last 4 hours (error reauth_required).', operationId: 'create_api_key', requestBody: body({ type: 'object', required: ['name', 'scopes', 'user_id'], properties: { name: { type: 'string', description: 'Display name for the key' }, scopes: { type: 'array', items: { type: 'string', enum: ['read', 'write', 'schema', 'admin'] }, minItems: 1, description: 'Permissions granted to the key' }, user_id: { type: 'string', description: 'The user the key acts as (active, not deactivated)', pattern: '^[0-9a-f]{10}$' }, expires_in_days: { type: 'integer', enum: [90, 180, 365], default: 90, description: 'How long the key lasts' }, expires_at: { type: 'string', format: 'date-time', description: 'Exact expiry instead of expires_in_days, at most a year away' } } }), responses: { 201: json({ type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, key_prefix: { type: 'string' }, key: { type: 'string', description: 'The full API key — store it now, it is never shown again' }, user_id: { type: 'string', nullable: true }, scopes: { type: 'array', items: { type: 'string' } }, expires_at: { type: 'string', format: 'date-time', nullable: true }, note: { type: 'string' } } }, 'Created'), ...errors } } },
    '/v1/api-keys/{id}': { delete: { tags: ['Admin'], summary: 'Revoke an API key', description: 'Sets revoked_at on the key. Revoked keys stop working immediately.', operationId: 'revoke_api_key', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 204: { description: 'Revoked' }, ...errors } } },
    '/v1/api-keys/{id}/rotate': { post: { tags: ['Admin'], summary: 'Rotate an API key', description: 'Creates a replacement with the same name, user and scopes (returned once) and ends the old key after grace_hours. A key without a user needs user_id.', operationId: 'rotate_api_key', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: body({ type: 'object', properties: { grace_hours: { type: 'integer', minimum: 0, maximum: 168, default: 24, description: 'How long the old key keeps working' }, expires_in_days: { type: 'integer', enum: [90, 180, 365], default: 90 }, expires_at: { type: 'string', format: 'date-time' }, user_id: { type: 'string', pattern: '^[0-9a-f]{10}$' } } }), responses: { 201: json({ type: 'object' }, 'Created'), ...errors } } },
    '/v1/imports': { get: { tags: ['Admin'], summary: 'Import history', description: 'One entry per import (calls sharing a batch_id are added up), newest first. Your own imports; Super Admins see everyone\'s.', operationId: 'list_imports', parameters: [{ name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } }, { name: 'before', in: 'query', required: false, schema: { type: 'string' }, description: 'The next value of the previous page' }, { name: 'object', in: 'query', required: false, schema: { type: 'string' } }], responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/imports/history/{key}/errors': { get: { tags: ['Admin'], summary: 'An import\'s problem rows', description: 'key is an entry\'s key from the import history.', operationId: 'list_import_errors', parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/imports/{id}': { get: { tags: ['Admin'], summary: 'One import call', description: 'Your own; Super Admins see everyone\'s.', operationId: 'get_import', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/exports': { get: { tags: ['Admin'], summary: 'Export history', description: 'Newest first. Your own exports; Super Admins see everyone\'s.', operationId: 'list_exports', parameters: [{ name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } }, { name: 'before', in: 'query', required: false, schema: { type: 'string' }, description: 'The next value of the previous page' }, { name: 'object', in: 'query', required: false, schema: { type: 'string' } }], responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/security-events': { get: { tags: ['Admin'], summary: 'Security log', description: 'Sign-ins (and refused ones), sign-outs, ended sessions, API keys, role, permission and sharing rule changes, settings changes and exports, newest first.', operationId: 'list_security_events', parameters: [{ name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } }, { name: 'before', in: 'query', required: false, schema: { type: 'string' }, description: 'The next value of the previous page' }, { name: 'user_id', in: 'query', required: false, schema: { type: 'string' } }, { name: 'event', in: 'query', required: false, schema: { type: 'string' }, description: 'An event (sign_in.failed) or a group (api_key)' }], responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/roles': { get: { tags: ['Admin'], summary: 'List roles with permissions', operationId: 'list_roles', responses: { 200: json({ type: 'object' }), ...errors } }, post: { tags: ['Admin'], summary: 'Create a role', description: 'Needs the Roles permission (only Super Admins create Super Admin roles). Body: name, description, is_admin, record_access (own or team: what "records they own" means), knowledge_access (none, read, edit), permissions (any of api_keys, integrations, users, roles, import, export, properties, security_log, owner_rotations, views). Object access is set per object with PUT /v1/roles/{id}/object-permissions/{object}: can_read, can_edit and can_delete reach the records the users own; can_read_all, can_edit_all and can_delete_all reach every record. can_create and can_edit are one permission: sending either one as true turns on both.', operationId: 'create_role', requestBody: body({ type: 'object' }), responses: { 201: json({ type: 'object' }), ...errors } } },
    '/v1/roles/{id}/sharing-rules': {
      get: { tags: ['Admin'], summary: 'List a role\'s sharing rules', description: 'Each rule shares records of one object that match filter_groups (same format as search), optionally with records associated with them. `problem` says why a rule currently grants nothing.', operationId: 'list_sharing_rules', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: json({ type: 'object' }), ...errors } },
      post: { tags: ['Admin'], summary: 'Create a sharing rule', description: 'Body: {name, object, filter_groups, access: read|edit, associations: [{object, label_id?, access}]}. Rules only widen which records are visible or editable; object permissions still apply and rules never allow delete.', operationId: 'create_sharing_rule', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: body({ type: 'object' }), responses: { 201: json({ type: 'object' }), ...errors } }
    },
    '/v1/roles/{id}/sharing-rules/{ruleId}': {
      put: { tags: ['Admin'], summary: 'Replace a sharing rule', operationId: 'update_sharing_rule', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'ruleId', in: 'path', required: true, schema: { type: 'string' } }], requestBody: body({ type: 'object' }), responses: { 200: json({ type: 'object' }), ...errors } },
      delete: { tags: ['Admin'], summary: 'Delete a sharing rule', operationId: 'delete_sharing_rule', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'ruleId', in: 'path', required: true, schema: { type: 'string' } }], responses: { 204: { description: 'Deleted' }, ...errors } }
    },
    '/v1/roles/{id}/sharing-rules/preview': { post: { tags: ['Admin'], summary: 'Count the records a sharing rule would share now', operationId: 'preview_sharing_rule', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: body({ type: 'object' }), responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/users/{id}/roles': { get: { tags: ['Admin'], summary: 'Roles of a user (direct and through teams)', operationId: 'user_roles', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/users/{id}/sessions/{sessionId}': { delete: { tags: ['Admin'], summary: 'End one session of a user', description: 'The user themself, or someone with the Users permission and a sign-in within the last 4 hours (a Super Admin\'s sessions: Super Admins only).', operationId: 'revoke_user_session', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'sessionId', in: 'path', required: true, schema: { type: 'string' } }], responses: { 204: { description: 'Ended' }, ...errors } } },
    '/v1/users/{id}/sessions/revoke': { post: { tags: ['Admin'], summary: 'End all sessions of a user', description: 'Signs the user out everywhere; keep_current keeps the caller\'s own session.', operationId: 'revoke_user_sessions', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: body({ type: 'object', properties: { keep_current: { type: 'boolean', default: false } } }), responses: { 200: json({ type: 'object', properties: { revoked: { type: 'integer' } } }), ...errors } } },
    '/v1/users/{id}/sign-ins': { get: { tags: ['Admin'], summary: 'Sign-in history of a user (the Users permission, or the user themself)', operationId: 'user_sign_ins', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/objects/quotes/{id}/public-link': { post: { tags: ['Public pages'], summary: 'Create or regenerate a quote\'s customer link', description: 'Sets a new random public_key; the customer page is <UI>/p/quote/#<public_key>. Regenerating revokes the old link. Needs edit access to the quote.', operationId: 'quote_public_link', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: json({ type: 'object', properties: { public_key: { type: 'string' } } }), ...errors } } },
    '/v1/objects/forms/{id}/survey-results': { get: { tags: ['Public pages'], summary: 'A survey\'s results', description: 'For a CSAT or NPS form: responses, score (NPS: promoters % minus detractors %; CSAT: satisfied %), average, score groups, distribution, a 12 month trend and the latest comments. period: 30d, 90d (default), 12m or all. Needs read access to the form and to form submissions.', operationId: 'survey_results', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'period', in: 'query', required: false, schema: { type: 'string', enum: ['30d', '90d', '12m', 'all'] } }], responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/surveys': { get: { tags: ['Public pages'], summary: 'Published surveys', description: 'The published CSAT and NPS forms the caller may read: {results: [{id, name, type}]}.', operationId: 'list_surveys', responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/objects/forms/{id}/survey-link': { post: { tags: ['Public pages'], summary: 'A contact\'s personal survey link', description: 'For a CSAT or NPS form (id, page address or key). Body {contact_id, about?: {object, id}}: about is the record the survey is about; the answer is associated with it. Returns {url, buttons_html, due, answered_at}: buttons_html is a row of one-click score links for an email; due is false when the contact answered a survey of that type inside the form\'s re-survey window. Needs MASTER_ENCRYPTION_KEY and UI_URL on the server.', operationId: 'survey_link', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: body({ type: 'object', required: ['contact_id'], properties: { contact_id: { type: 'string' }, about: { type: 'object', properties: { object: { type: 'string' }, id: { type: 'string' } } } } }), responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/public/forms/{key}/submissions/{edit}': { patch: { tags: ['Public pages'], security: [], summary: 'Finish a one-click survey answer', description: 'After a survey score sent from a personal link, the page sends the comment and other answers here with the edit token from the submission response (valid 24 hours). Body {values}. Same Origin rule and limits as submissions.', operationId: 'public_finish_survey', parameters: [publicKeyParam, { name: 'edit', in: 'path', required: true, schema: { type: 'string' } }], requestBody: body({ type: 'object', properties: { values: { type: 'object' } } }), responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/objects/forms/{id}/definition': { put: { tags: ['Public pages'], summary: 'Save a form definition', description: 'Body {fields, submit_label, success_message}. A field is a question of its own ({name, label, type, required, options?}) or a contact/ticket property ({property: {object: contacts|tickets, name}}); any field may have conditions ([{field, operator, value}] on earlier dropdown, checkbox or date fields), and property fields may be hidden with a fixed value. Contact fields need the contact email field (required, always shown): submissions upsert the contact by email. Ticket fields create a new ticket per submission. Returns the normalized definition.', operationId: 'save_form_definition', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: body({ type: 'object' }), responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/files/uploads': { post: { tags: ['Files'], summary: 'Start an upload', description: 'Creates a file record with status uploading and returns its id and chunk_bytes (8 MB). Send the bytes with PUT /v1/files/{id}/content. With object, record_id and property (a file property) the caller needs edit access to that record and the property must have room (max_files); without them, Create on files. The file is not attached to the record: once it is ready, add its id to the property with a normal record update. Files up to 5 GB by default.', operationId: 'start_upload', requestBody: body({ type: 'object', required: ['name', 'size'], properties: { name: { type: 'string', description: 'File name, 1 to 255 characters' }, size: { type: 'integer', minimum: 0, description: 'Size in bytes' }, content_type: { type: 'string', example: 'video/mp4' }, object: { type: 'string' }, record_id: { type: 'string' }, property: { type: 'string' } } }), responses: { 201: json({ type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, mime_type: { type: 'string' }, size_bytes: { type: 'integer' }, status: { type: 'string', enum: ['uploading', 'ready'] }, checksum: { type: 'string', nullable: true, example: 'sha256:...' }, public_url: { type: 'string', nullable: true }, record_status: { type: 'string' }, created_at: { type: 'string', format: 'date-time' } } }, 'Created'), ...errors } } },
    '/v1/files/{id}/content': { get: { tags: ['Files'], summary: 'Read a file', description: 'The bytes of a file the caller can open (up to 25 MB), sent by the API itself with the usual CORS headers, always as a download. For scripts that need the bytes (the CRM hands them to custom views); people open files with GET /v1/files/{id}/url.', operationId: 'read_file', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', pattern: '^[0-9a-f]{10}$' } }], responses: { 200: { description: 'The bytes', content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } }, ...errors } }, put: { tags: ['Files'], summary: 'Send a chunk', description: 'Body: application/octet-stream, at most chunk_bytes. offset must be where the upload stands (409 with details.received otherwise). Only the uploader may send chunks. The last chunk completes the file (status ready, checksum sha256).', operationId: 'upload_chunk', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', pattern: '^[0-9a-f]{10}$' } }, { name: 'offset', in: 'query', required: true, schema: { type: 'integer', minimum: 0 } }], requestBody: { required: true, content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } }, responses: { 200: json({ type: 'object', properties: { id: { type: 'string' }, size_bytes: { type: 'integer' }, received: { type: 'integer' }, status: { type: 'string' } } }), ...errors } } },
    '/v1/files/{id}/upload': { get: { tags: ['Files'], summary: 'Upload progress', description: 'How many bytes have arrived, to resume after a dropped connection. Uploader only. Uploads not finished within a day are deleted.', operationId: 'upload_progress', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', pattern: '^[0-9a-f]{10}$' } }], responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/files': { get: { tags: ['Files'], summary: 'File details', description: 'Name, type, size, status and public link of up to 100 files (ids=a,b). Files the caller cannot open are left out. A caller can open a file through the files object (record access as usual) or through any record they can see whose file property holds it.', operationId: 'file_details', parameters: [{ name: 'ids', in: 'query', required: true, schema: { type: 'string' } }], responses: { 200: json({ type: 'object', properties: { results: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, mime_type: { type: 'string' }, size_bytes: { type: 'integer' }, status: { type: 'string', enum: ['uploading', 'ready'] }, checksum: { type: 'string', nullable: true, example: 'sha256:...' }, public_url: { type: 'string', nullable: true }, record_status: { type: 'string' }, created_at: { type: 'string', format: 'date-time' } } } } } }), ...errors } } },
    '/v1/files/{id}/url': { get: { tags: ['Files'], summary: 'Link to open a file', description: 'A signed link to the bytes that works without sign-in for one to two hours (the same link is returned for the whole hour, so browsers reuse cached copies). download=1 makes it download instead of opening. Only images, video, audio, PDF and plain text open in the browser; everything else downloads.', operationId: 'file_url', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', pattern: '^[0-9a-f]{10}$' } }, { name: 'download', in: 'query', required: false, schema: { type: 'boolean' } }], responses: { 200: json({ type: 'object', properties: { url: { type: 'string' }, expires_at: { type: 'string', format: 'date-time' }, public_url: { type: 'string', nullable: true } } }), ...errors } } },
    '/v1/files/{id}/public': { post: { tags: ['Files'], summary: 'Turn on the public link', description: 'Anyone with the link (/files/<key>/<name>) can open the file. Calling again keeps the same link. Needs edit access to the file, or to be its uploader.', operationId: 'publish_file', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', pattern: '^[0-9a-f]{10}$' } }], responses: { 200: json({ type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, mime_type: { type: 'string' }, size_bytes: { type: 'integer' }, status: { type: 'string', enum: ['uploading', 'ready'] }, checksum: { type: 'string', nullable: true, example: 'sha256:...' }, public_url: { type: 'string', nullable: true }, record_status: { type: 'string' }, created_at: { type: 'string', format: 'date-time' } } }), ...errors } }, delete: { tags: ['Files'], summary: 'Turn off the public link', description: 'The link stops working at once. Turning it on again makes a new link.', operationId: 'unpublish_file', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', pattern: '^[0-9a-f]{10}$' } }], responses: { 200: json({ type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, mime_type: { type: 'string' }, size_bytes: { type: 'integer' }, status: { type: 'string', enum: ['uploading', 'ready'] }, checksum: { type: 'string', nullable: true, example: 'sha256:...' }, public_url: { type: 'string', nullable: true }, record_status: { type: 'string' }, created_at: { type: 'string', format: 'date-time' } } }), ...errors } } },
    '/v1/phone/validate': { post: { tags: ['Utilities'], summary: 'Validate and format a phone number', description: 'Checks a number with Google\'s libphonenumber, the same check applied to every phone property (each number of a phone list) and to form fields with the phone format. Any format is accepted: "888-234-5678 ext9", "+1 (888) 234-5678 x9", "888-234-5678 e9", "+44 20 7946 0958". Numbers without a country code are read in `region` (default CA). `value` is the stored form (E.164 plus "ext" and the extension, e.g. "+18882345678ext9"), `display` the shown form ("+1 888-234-5678 ext9"). Invalid numbers return valid: false with a reason, not an error.', operationId: 'validate_phone', requestBody: body({ type: 'object', required: ['number'], properties: { number: { type: 'string', example: '888-234-5678 ext9' }, region: { type: 'string', description: 'Two-letter country code for numbers without a +country code', example: 'CA' } } }), responses: { 200: json({ type: 'object', properties: { input: { type: 'string' }, valid: { type: 'boolean' }, value: { type: 'string', nullable: true, example: '+18882345678ext9' }, display: { type: 'string', nullable: true, example: '+1 888-234-5678 ext9' }, e164: { type: 'string', nullable: true, example: '+18882345678' }, extension: { type: 'string', nullable: true, example: '9' }, region: { type: 'string', nullable: true, example: 'US' }, type: { type: 'string', nullable: true, example: 'toll_free' }, reason: { type: 'string', nullable: true } } }), ...errors } } },
    '/v1/public/phone/regions': { get: { tags: ['Utilities'], security: [], summary: 'Countries and calling codes for phone numbers', description: 'Every region Google\'s libphonenumber knows, with its calling code, and the default region used for numbers without a country code. No authentication; cacheable for a day.', operationId: 'phone_regions', responses: { 200: json({ type: 'object', properties: { default: { type: 'string', example: 'CA' }, regions: { type: 'array', items: { type: 'object', properties: { region: { type: 'string', example: 'GB' }, code: { type: 'integer', example: 44 }, main: { type: 'boolean', description: 'The region a number with this calling code is read as by default' } } } } } }), ...errors } } },
    '/v1/public/forms/{key}/phone': { post: { tags: ['Public pages'], security: [], summary: 'Check a phone answer on a form', description: 'Used by the form page when a visitor leaves a phone field. Same Origin rule as submissions. Body {number}; returns {valid, display, region, reason}.', operationId: 'public_form_phone', parameters: [publicKeyParam], requestBody: body({ type: 'object', required: ['number'], properties: { number: { type: 'string' } } }), responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/public/quotes/{key}': { get: { tags: ['Public pages'], security: [], summary: 'Quote as the customer sees it', description: 'No authentication. Only sent, accepted, rejected and expired quotes; a sent quote past its expiration date shows as expired.', operationId: 'public_get_quote', parameters: [publicKeyParam], responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/public/quotes/{key}/pdf': { get: { tags: ['Public pages'], security: [], summary: 'Quote as a PDF', operationId: 'public_quote_pdf', parameters: [publicKeyParam], responses: { 200: { description: 'PDF', content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } } }, ...errors } } },
    '/v1/public/quotes/{key}/accept': { post: { tags: ['Public pages'], security: [], summary: 'Accept a quote', description: 'Body {name, email}. Only while the quote is sent and not expired (409 otherwise).', operationId: 'public_accept_quote', parameters: [publicKeyParam], requestBody: body({ type: 'object', required: ['name', 'email'], properties: { name: { type: 'string' }, email: { type: 'string' } } }), responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/public/quotes/{key}/decline': { post: { tags: ['Public pages'], security: [], summary: 'Decline a quote', description: 'Body {name, email, reason?}. Only while the quote is sent and not expired (409 otherwise).', operationId: 'public_decline_quote', parameters: [publicKeyParam], requestBody: body({ type: 'object', required: ['name', 'email'], properties: { name: { type: 'string' }, email: { type: 'string' }, reason: { type: 'string' } } }), responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/public/forms/{key}': { get: { tags: ['Public pages'], security: [], summary: 'Published form definition', operationId: 'public_get_form', parameters: [publicKeyParam], responses: { 200: json({ type: 'object' }), ...errors } } },
    '/v1/public/forms/{key}/submissions': { post: { tags: ['Public pages'], security: [], summary: 'Submit a form', description: 'No authentication. The browser\'s Origin must be the UI or a website in Settings > Embed domains (403 otherwise). Body {values, page_url?, token?, one_click?, _hp, _elapsed}: values are checked against the form definition; token is a survey\'s personal link token (the contact is known, so the Email field is skipped; the response then has edit_token), one_click marks a score sent as the page opened; _hp is a hidden field that must stay empty and _elapsed the milliseconds since the form was shown. Limited to 10 per minute per IP and 32 KB.', operationId: 'public_submit_form', parameters: [publicKeyParam], requestBody: body({ type: 'object', required: ['values'], properties: { values: { type: 'object' }, page_url: { type: 'string' }, _hp: { type: 'string' }, _elapsed: { type: 'number' } } }), responses: { 201: json({ type: 'object' }), ...errors } } },
    ...oauthPaths(),
    ...viewPaths(),
    ...landingPagePaths(),
    ...listPaths(),
    ...webhookPaths(),
    ...notificationPaths(),
    ...livePaths(),
  };
  for (const o of objects) Object.assign(paths, recordPaths(o));

  return {
    openapi: '3.0.3',
    info: {
      title: 'ProfitPad CRM API',
      version: reg.version,
      description:
        'Object-based CRM API. Objects, properties and options come from the live registry, so this document changes as the schema does. ' +
        'Record IDs are 10-character lowercase hex strings, unique within an object.\n\n' +
        AUTH_GUIDE + '\n\n' + SEARCH_GUIDE
    },
    servers: [{ url: serverUrl }],
    // either credential works: an API key or an OAuth access token (alternatives)
    security: [{ bearer: [] }, { oauth2: [] }],
    tags: withObjectTags(objects, [
      { name: 'Schema' }, { name: 'Admin' }, { name: 'Currencies', description: 'Currencies, exchange rates (typed or looked up on a schedule), rate history and conversion.' }, { name: 'Integrations' }, { name: 'Files', description: 'Uploading files and links to open them. Files are attached to records through file properties.' }, { name: 'Utilities', description: 'Helpers such as phone number validation.' }, { name: 'Public pages', description: 'Customer-facing quote and form pages. The /v1/public routes need no API key.' },
      { name: 'OAuth and MCP', description: 'Connecting apps as a user (OAuth 2.1) and the MCP server for AI clients. See Authentication above.' },
      { name: 'Custom views', description: 'Pages built from React and read-only SQL over the view_data schema, stored as views records (/view/#slug in the UI). Queries run with row-level security as the caller. Usually built by an admin\'s AI through the MCP server.' },
      { name: 'Notification emails', description: 'Emails to CRM users from one system address (such as noreply@), sent through the Google or Microsoft service account of Settings > Mailboxes: @mentions, tasks assigned, invites, and emails from automations. Each user turns mentions and tasks on or off.' },
    ]),
    paths,
    components: {
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer', description: 'An API key (`pcrm_<prefix>_<secret>`), made by an admin in Settings > API keys.' },
        oauth2: {
          type: 'oauth2',
          description: 'An OAuth access token (`pcrm_at_...`) issued for this API (resource = the API URL). Public clients with PKCE (S256); no client secrets.',
          flows: {
            authorizationCode: {
              authorizationUrl: `${serverUrl}/oauth/authorize`,
              tokenUrl: `${serverUrl}/oauth/token`,
              refreshUrl: `${serverUrl}/oauth/token`,
              scopes: { read: 'See the records the user can see', write: 'Create and change records as the user', schema: 'Admins only: build custom views, and add, change and archive properties and dropdown options' }
            }
          }
        }
      },
      responses: { Error: json(ref('Error'), 'Error') },
      schemas
    }
  };
}
