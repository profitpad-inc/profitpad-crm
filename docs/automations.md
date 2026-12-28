# Automations (design spec)

Status: built 2026-11-30 in the `automations` worktree (not committed, not released, migration 0179 applied only to throwaway clusters). See "As built" at the end for what differs from this spec and what is not built yet. Written 2026-11-30 from a design discussion with the user. Decisions the user made are marked **(decided)**; the rest are Claude's recommendations, which the user asked Claude to settle ("do what you think makes sense"), marked **(recommended)**. Items still to check against the code are under "To verify".

## Why

People should not need an n8n instance to automate their CRM. With AI writing the code, a visual builder is not needed, for the same reason views and landing pages have none: AI writes them faster and better. The MCP creates and manages automations, and can say "we already have an automation that does this" or "add this to automation X, which has the same trigger".

Examples this must handle (also shipped as built-in examples, turned off):

1. When a deal moves to stage Qualified, create a task for the deal owner to write a proposal.
2. Watch the rfp@profitpad.com mailbox; for each new email, parse it, create a contact for the sender, and add a note with the RFP details.
3. When a company is created, research it and fill in annual revenue, number of employees and a short description.

## The object **(decided)**

- A native object, `automations` (next free table code), on the Data tab of the More menu, like views and landing pages.
- Draft and published versions, and version history, as for views: `draft_source`, `source`, `status`, `published_at`, plus a versions table. Each run records the version it ran.
- Anyone with access can see the code, the queries, the trigger and enrollment settings, the scopes, the flowchart and the execution history (subject to "Permissions" below).
- Each automation has its own **HANDOFF.md** **(decided)**: a markdown field, versioned with the code (the draft has a draft handoff). Purpose, triggers, what it reads and writes, connections used, edge cases, short change log. The MCP gets it first from `get_automation` and must update it when it changes code: a save that changes code but not the handoff answers with a warning. Shown in its own tab on the record page.
- Structured metadata, separate from the handoff, so comparisons are reliable: triggers, enrollment criteria, scopes (which give objects read and written), connections, webhook sources, mailboxes, a one-line summary.
- **Folders (decided):** one flat folder field shared by views, landing pages and automations (none of them has folders today). The MCP files new items into folders.

## Code model

JavaScript only, no Python **(decided)**. One module per automation, compiled with sucrase like views, plus the same parse check. It imports only `@pcrm/automation`.

The code is a list of named steps **(decided)**. The steps are what the flowchart, the execution trace, retries and resuming after a delay are built from.

```js
import { step, delay, branch, query, api, ai, connection, notify, sendEmail } from '@pcrm/automation';

export default async function run({ record }) {
  const owner = await step('Find deal owner', () =>
    query('owner', { deal: record.id }), { keep: (r) => ({ id: r[0]?.id }) });

  await step('Create proposal task', () =>
    api.post('/v1/objects/tasks/records', {
      properties: { name: `Write proposal: ${record.properties.name}`, owner: owner[0].id },
      associations: [{ object: 'deals', id: record.id }],
    }), { keep: (r) => ({ id: r.id }) });
}
```

- `step(name, fn, { keep, retry })`: one unit of work. Its result is saved, so after a delay or a crash the run resumes at the next step and finished steps are not repeated. `keep` picks what the partial history tier stores (see "Execution history").
- `delay(name, duration | until)`: the run is saved and woken later (durable, no sleeping process). Unenrollment criteria are checked when it wakes.
- `branch(name, condition, { yes, no })`: a named decision, drawn as a diamond in the flowchart. Plain `if` still works but is not drawn.
- `query(name, params)`: read-only SQL declared in the automation's queries, same format and checks as view queries (`meta.analyze_view_query`, `:name` binds), run as `pc_view_reader` under row-level security.
- `api.get/post/patch/delete(path, body)`: the CRM API, with the run's token (see "Permissions"). Never over the internet.
- `connection(name).post(data)`: for a `webhook_url` connection (see "Credentials"), posts JSON to the stored webhook URL, which the code never sees.
- `connection(name).fetch(url, options)`: outside APIs, with the connection's credentials added server side. Plain `fetch` to hosts without a connection is allowed for public, keyless calls, with the existing `isBlockedAddress` check.
- The `Host` header always comes from the URL: another one is refused, also as a connection's secret header, since Node would take the TLS server name from it.
- `ai(prompt, { schema, model, tools: ['web_search'], maxTokens })`: the general AI action (see below).
- `scheduleRun(at, payload)`: start another run of this automation later (for "remind me in 3 days" without a long-running run).
- `notify(...)` and `sendEmail(...)`: see "Email".

## Triggers

Each automation has one or more triggers, stored as structured fields, not code.

| Trigger | How it works |
| --- | --- |
| Record event | Created, updated (optionally only when given properties change), deleted, association added or removed. Reuses the record history capture behind outbound webhooks (`meta.tg_webhook_capture`, an outbox with NOTIFY), as an internal consumer, with the same filter groups and summary sentence. No HTTP. |
| Criteria | Filter groups checked on change and on a schedule, with enrollment rules (below). |
| Schedule | Cron-style: every N minutes, daily at a time, weekly, monthly. |
| Inbound webhook | An enabled source from Settings > Inbound webhooks (below). |
| Email received | A mailbox, including shared mailboxes, read by the mailbox sync (`src/mailbox/sync.ts`). Shared mailboxes are not read today, so sync must be extended. Code never polls Gmail itself. |
| Called | From a view (`runAutomation(key, data)` in `@pcrm/view`, with the existing "Allow sending this?" prompt), from another automation, from the MCP, or Run now on the record page. |

## Enrollment **(decided)**

For record triggers and criteria triggers:

- **Enrollment criteria:** filter groups, same format and compiler as lists and webhook subscriptions.
- **Re-enrollment:** never; whenever the record matches again after leaving; or only when it matches again and one of a chosen set of properties changed (for example re-enroll if the email changed, not if only the last name changed).
- **Unenrollment criteria:** separate filter groups, checked before every step that follows a delay. Plus a switch "unenroll when the record stops meeting the enrollment criteria". Plus manual unenroll.
- **Turning on:** an automation enrolls only records that start meeting a trigger after it is turned on; records that already meet it are not enrolled. Publishing alone runs nothing while it is off: Publish on an automation that is off asks whether to turn it on too, and says this.
- **Enroll records (built 2026-11-30):** on an automation that is published and on, Enroll records (`POST /v1/automations/{key}/enroll`, `api/src/automations/enroll.ts`, edit automations permission) enrolls by hand: `mode` `criteria` (every record meeting the trigger's filters now, never enrolled), `list_new` (a list's members never enrolled), `list_all` (all a list's members) or `records` (`ids`, up to 100, picked one at a time). `trigger` picks the record or criteria trigger (the first by default); `preview: true` only counts (`matched`, `already_enrolled`, `in_progress`, `to_enroll`, `too_many`). "Enrolled before" is an enrollment row or any real run (not a test or dry run) for the record; a record whose enrollment is still active is always skipped. More than 10,000 matches enrolls nothing. Each record gets an enrollment and a queued run with trigger `enroll` (migration 0180), acting as the automation user like the trigger's own runs, with retries and the pause after repeated failures. Logged as `automation.records_enrolled`.
- **Enrollments table:** one row per record per automation: enrolled at, current step, next wake time, status (active, finished, unenrolled, failed), and why. The UI and MCP use it to answer "why didn't this deal get a task?"

## Permissions

### The automation user and scopes **(decided)**

There is one automation user and it has no power of its own. Each automation declares the minimum scopes it needs, and a run as the automation user gets a short-lived token carrying exactly those.

Scopes:

- Objects: `<object>:read`, `<object>:create`, `<object>:update`, `<object>:delete`. An object scope covers **every record** of that object (the automation has no team or ownership to narrow it).
- Record and criteria triggers need the scope `<object>:read` for their object, since what fires says which records matched. Checked when an automation is published or turned on, and when enrolling everything that meets the trigger by hand (which also needs access to all records and properties of the object); lists named in the filters must be readable by that person. Automations published before this check keep running as they are until the next publish.
- Capabilities: `connection:<name>`, `mailbox:read:<address>`, `mailbox:send:<who>`, `notify_users`, `webhook_source:<key>`, `ai`. There is no scope for sending through Postmark (see "Email").

Writes the automation user makes show it as the author in record history and the security log, with the automation's id and run id as the source.

### The automation user in the users table **(decided)**

- One row in the users table, marked as an automation user (a badge, a filter), so it shows up wherever users do: owner pickers stay free of it, but "created by" and "changed by" show it.
- It cannot be deleted, archived, edited, given roles, invited or signed in as, and has no password, sign-in identity or API keys. Its user page lists the automations and links to them.

Keeping scopes minimal: runs and dry runs record the scopes they actually used; the MCP warns about declared scopes that were never used and suggests removing them. On publish, the UI and the MCP list any scopes this version adds.

### Who a run acts as **(decided)**

- Started by an event, criteria, schedule, inbound webhook or email: the automation user, limited to the declared scopes.
- Started by a person (a view, Run now, the MCP): that person, limited to the automation's scopes. Their permissions are intersected with the scopes object by object, so neither can do more than it could alone. A run never switches to the automation user partway through. Writable view calls require the write scope and confirmation; read-only view calls require the read scope. Person-started runs retain the initiating credential's effective read and write scopes on resumption and in child or scheduled runs, and use the person's current roles. A run stops when its person can no longer sign in.

### How reads are enforced **(recommended)**

View queries already run as `pc_view_reader` with per-transaction settings the API sets from the caller (`rlsSettings` in `api/src/views.ts`): `pcrm.access`, `pcrm.owner_ids`, `pcrm.rule_ids` and `pcrm.all_objects` (objects the caller reads entirely). Rather than a new mechanism, a run gets a synthetic principal built in the same shape:

- As the automation user: `restricted`, owner ids = the automation user, no sharing rules, `all_objects` = the objects in its read scopes.
- As a person: their own principal with each object's access reduced to what the scopes allow.

Then `rlsSettings` and the existing policies apply unchanged. Two gaps to close for this:

1. **Objects with no read access at all.** The policy lets a restricted caller see records they own or that a sharing rule grants, for every object, without first checking the role can read that object (see "To verify"). For automations, objects outside the read scopes must return no rows: add `pcrm.no_objects` (objects the principal cannot read at all) to the policy, which also fixes views if the gap is real there.
2. **`view_data.associations` is not filtered** (known gap in `docs/architecture.md`): a query can see the ids of associated records it cannot read. Filter it by both sides' objects being readable before automations ship.

### How writes are enforced **(recommended)**

Writes go through the API's own routes in process (Fastify `app.inject` or the equivalent internal call), with a token that carries the run's principal, so every normal check applies. The API's permission checks need to accept this principal (object access built from scopes, plus capability scopes for connections, mailboxes and AI).

### The Automations permission and editing **(decided, with recommended details)**

- `automations` is an object, so roles get view, edit and delete on it like any other object (`auth.role_object_permissions`), including own, team or all records and sharing rules: the automations API, the MCP, runs and their history, and Unenroll on a record page all follow it (`loadAccessibleAutomation`). Calls from views and runs already published do not.
- **Editing a draft and testing it:** needs edit on automations. Test runs and dry runs started by a person act as that person (intersected with the scopes), so the person's record and field restrictions still apply. Testing as the automation user requires coverage of the draft scopes, even in a dry run.
- **Publishing** (and turning on, and changing the scopes of a published automation): also needs the editor's access to **cover** every declared scope: for each object scope, the "all records" switch for that mode (`can_read_all`, `can_edit_all`, `can_delete_all`, `can_create`) and access to all active properties the scope grants. Every object scope includes some read access, so hidden properties prevent coverage of any scope on that object. Read-only properties also prevent coverage of create and update scopes; for each capability scope, the matching permission (for example `integrations` for connections and webhook sources). Someone without that coverage can still write a draft; a person who has it reviews and publishes.
- **Execution history:** when a run acts as a person, only that person and Super Admins see its details (full and partial tiers) or can replay it, since its input can hold data outside the automation's scopes. For a run as the automation user, details show to people whose access covers three things: the scopes of the version that ran, reading the trigger's object (runs started by a record), and the scopes of the child versions that ran while it waited for their answer (saved on the run, `child_history_scopes`, so republishing a child changes nothing). Runs from before migration 0232 whose version calls other automations show a summary only, except to Super Admins. The summary has no record, trigger details, step names or step content: status, times and the kind of each step only.
- Super Admins can do all of it.

## On record pages **(decided)**

- **Changes tab:** a change made by an automation says which one, as a link to the automation, plus a link to the run that made it. People without view on automations see the name without links.
- **Automations tab:** a new tab directly to the left of Changes, with a count like the others. One row per automation that has changed the record: name (linked), last change, number of runs that touched it, last run status. A second filter shows automations the record is currently enrolled in (current step, next wake time) with Unenroll, for people who can edit automations. Built from the run summaries' record ids (kept long-term) and the enrollments table, so it keeps working after the detail tiers expire.

## Email **(decided)**

- **Notification emails to CRM users:** `notify(userIds, { subject, body, record })` with the `notify_users` scope, through the existing notification emails (`api/src/notifications/emails.ts`). Recipients can only be active CRM users, never contacts or typed addresses.
- **Sending as a user through Gmail or Outlook:** `sendEmail({ from, to, subject, body, record })` through the mailbox integration, with the `mailbox:send:<who>` scope. Sending today is limited to signed-in sessions (`POST /v1/mailboxes/send`, not API keys or OAuth apps), because an email in someone's name is an act on their behalf.
  - `<who>` is a specific user, `record_owner`, `any_user`, or a shared mailbox address.
  - Users are not asked to agree **(decided)**. Instead, only a **Super Admin** can publish or turn on an automation whose scopes let it send as other users (a specific other user, `record_owner` or `any_user`) **(decided)**. Every later publish of it, including code-only changes, needs a Super Admin too, since the code decides what is sent.
  - **(recommended)** A non-admin with the other coverage can publish an automation that sends only as themselves, since they could send those emails anyway. Shared mailboxes need the `integrations` permission, as today.
  - A live test of a draft as yourself can send as a specific user or `record_owner` only when you are a Super Admin, since nobody has approved the draft. Others can send as `self`, or preview the send in a dry run. The published version sends for whoever runs it.
  - The email is logged on the record like any other, marked "sent by automation X as Y", with rate limits per mailbox.
- **No Postmark:** automations cannot send through Postmark. They can create an email campaign (and its emails and audience) through the API. **(recommended)** Sending or scheduling a campaign takes a person who may edit the campaign, in a browser session, so a campaign an automation makes waits as a draft, and the automation can notify the people who can send it.

## Sandbox **(decided: sandboxed; recommended: how)**

- AI-written code runs in a separate `automations` worker container, never in the API process: a crash, an endless loop or a memory spike there cannot slow the API, which also runs the calculation, webhook and email workers.
- Each run gets its own V8 isolate (`isolated-vm`), with memory and CPU time limits and a wall-clock limit per step. `node:vm` is not a security boundary and is not used.
- The worker container has no database credentials and no secrets. The isolate's only way out is the bridge (`query`, `api`, `connection`, `fetch`, `ai`, `delay`), whose calls go to the API over the internal Docker network with the run's token. The API runs the query, the write or the outside call.
- Limits per run and attempt (`sandbox.ts`, `runtime.ts`): 2,000 calls (queries, API, fetch and so on), at most 16 at once, and 128 for all runs together; more wait their turn. Calls, steps and log lines together: 20,000. The saved results of a run's steps: 20 MB together. A finished run waits up to 30 seconds for calls it did not await before its outcome is written.
- Database access stays read-only, exactly as for views **(decided)**.

## Credentials **(decided)**

- Settings > Connections: named credentials (API key, header, basic auth, OAuth2 with refresh for the few services that need it), sealed with the secret box like the other secrets, needing the `integrations` permission and a recent sign-in.
- No MCP tool has a field for a secret value. `request_connection(name, type)` creates an empty connection and answers with a link plus a sentence the AI must pass on: "Don't paste the key in this chat. Open this link, paste it there, then come back here."
- Saving code or a handoff scans for values that look like secrets (known prefixes such as `sk-`, `whsec_`, `xoxb-`, long high-entropy strings) and refuses with the same sentence.
- Code names connections; values never reach the isolate, the logs or the execution history.
- **Webhook URLs** (type `webhook_url`, migration 0188): for a Slack incoming webhook, a Teams or Discord webhook, a Zapier or Make catch hook, where the address itself is the secret. The person pastes the whole URL where a key would go; it must be https on a public host name and is sealed like any other secret. Its host is checked against the connection's allowed hosts, or becomes them when none were given. Code posts with `connection('slack').post({...})`, with no address: `fetch` on such a connection and `post` on any other type are refused. The URL never reaches the isolate, and history, errors and dry runs show only its host (`POST https://hooks.slack.com/…`); anything in the answer that repeats the URL or its path is replaced with `[webhook URL]`. Strict mode's allowed domains, the private address check and the no-redirect rule for connections apply as for `fetch`. The secret scanner refuses Slack, Discord, Teams, Power Automate, Zapier and Make webhook URLs in code, queries, settings, handoffs and connection descriptions.
- The MCP's `delete_connection` removes only a connection that has no key yet or that nothing uses (no automation's scopes, no published automation with the `ai` scope for an AI key, not the default AI connection, not the history export); any other is deleted by a person in Settings > Connections.

## Inbound webhook sources **(decided)**

Settings > Inbound webhooks, laid out like embed domains:

- Each source: name and key, a generated URL, verification (a shared secret header, or an HMAC signature with a chosen header and algorithm, such as Stripe's or GitHub's), an on/off switch, last received, a rate limit.
- Turning a source off stops every automation using it.
- The MCP can ask for a source (a link to the page, as for connections); secrets are shown and set only there.
- Payloads are untrusted data. The response is a plain 202 by default; an automation can return data only if its trigger is set to answer synchronously.

## General AI action

The general AI action still to be built (HANDOFF "What's next", the defense package's list) is the bridge call `ai()`:

- Uses the CRM's Anthropic key (already stored, sealed).
- Structured output: a JSON schema in, parsed and checked JSON out.
- Optional web search tool (needed for company research).
- A monthly spending cap per automation and a global cap in Settings > Automations; tokens and cost logged on every call.
- Views reach it only through an automation (decided by the user), called with `runAutomation`.

## Reliability **(decided)**

- A durable queue in Postgres (`for update skip locked`, like the webhook outbox and the email worker).
- Retries with backoff per step; idempotency keys on CRM writes (`client_request_id`), made from the run id and step name, so a retried step does not create twice.
- Concurrency limits per automation and globally.
- Changes that cannot be handled are kept in `auth.automation_retries` (5 tries, then set aside for 30 days). `automation_runs.database_lost` counts returns to the queue after a lost database (at most 5). Run counts are written every 5 seconds and on stop.
- What can still happen twice: an outside call (a `fetch` that is not GET) in a step that was not finished when the API process itself was killed. The run is taken up again when its 20 minute lease ends.
- Loops: writes are tagged with `source = automation:<id>`; a chain of automations triggering each other stops at a set depth; runs per record per automation per minute are limited. The runs one run leads to through `runAutomation` and `scheduleRun` are at most 2,000 in 24 hours (`auth.admit_child_run`, migration 0233; it also sets `chain_depth`). A scheduled run keeps the depth of the run that scheduled it, so an automation can keep scheduling itself.
- After N failures in a row an automation pauses and its owner gets a notification.
- A global switch that stops all automations, and one per automation.
- Replay a failed run (from the failed step, on the version it ran or on the current one).

## Execution history **(decided)**

Three tiers, with the lengths set in Settings > Automations:

| Tier | Default | What |
| --- | --- | --- |
| Full | 7 days | Request and response bodies, query results, AI prompts and answers |
| Partial | 90 days | Only what each step's `keep` function returns |
| Summary | Long-term (no limit by default) | Per run and per step: status, timings, version, record ids touched, HTTP method, host and status, AI tokens and cost, error message |

- `keep` is a function on a step, `keep: (result) => ({ id: result.id })`, so it can reach into nested data or shorten text. Without one, the partial tier keeps nothing beyond the summary.
- A single automation can shorten the tiers, not lengthen them; strict mode can cap them all (for example summary only).
- Each stored body is capped in size and marked as trimmed beyond it.
- Record values are not copied into the summary; it links to record history by id.
- Tables partitioned by month, so dropping a tier's old data is cheap.

### Export **(decided)**

- Settings > Automations can export history to S3-compatible storage (AWS S3, Backblaze, MinIO), with the bucket's credentials on the Connections page.
- A Super Admin approves the current bucket and key in Settings > Automations. Changing the destination or credentials, or replacing the connection, pauses uploads until it is approved again. Migration 0231 approved the destination of exports that were on. Leave the export on while it is paused so retention still waits for a successful upload.
- API clients enabling export or selecting a different connection while export is on must send the reviewed S3 connection's `destination_revision` from `GET /v1/connections` as `export_destination_revision` in `PUT /v1/automation-settings`. To approve a paused export, send `export_destination_revision` alone.
- A daily job writes each day's runs as gzipped JSON lines, by automation and tier, before they leave a tier. If the export fails, the cleanup waits: nothing is dropped without being exported when export is on.
- A manual download for a date range.
- Under strict mode: the bucket must have encryption on, and each export goes in the security log.

## Testing **(decided)**

- `test_automation` (MCP) and Test on the record page: run the draft against a sample event, a chosen record or a past run's input.
- Dry run (default for tests): writes, emails and outside calls with side effects are reported ("would create task X for Y") and not made. Reads, queries and AI calls run for real.
- Replay past runs against the draft to check a change before publishing.

## Flowchart **(decided)**

- Drawn from the triggers, enrollment settings and the code's `step`, `delay` and `branch` calls (found by parsing at save time).
- Record page: the flowchart, with an option to highlight the path one run took and its step results.
- MCP: `show_automation`, a card in the CRM's own style like `show_record` and `show_chart`, so "how does this automation work?" answers with the drawn flowchart.

## MCP tools

`automations_guide`, `list_automations` (summaries and metadata, by folder), `get_automation` (handoff first, then metadata, code, queries), `save_automation_draft`, `publish_automation`, `revert_automation_draft`, `list_automation_versions`, `restore_automation_version`, `test_automation`, `run_automation`, `set_automation_enabled`, `archive_automation`, `list_automation_runs`, `get_automation_run`, `list_automation_enrollments`, `unenroll_records`, `show_automation`, `request_connection`, `delete_connection`, `request_webhook_source`.

`archive_automation` is how the MCP deletes one: it turns the automation off, then archives its record. Archiving the record in the CRM already stops it (only active records have live triggers, and the queue only picks up runs of active automations, so waiting runs do not wake), but leaves its state, so a restored automation that was on would run again at once; through the MCP it comes back off. Waiting and queued runs are kept either way.

Before creating, the guide tells the AI to call `list_automations` and compare triggers and scopes, and to suggest extending an automation with the same trigger instead of adding one.

## Packages and examples **(decided)**

- Package manifests get `automations` (code, queries, handoff, triggers, scopes, folder), installed off and awaiting approval, like package integrations.
- The defense package's AI features moved over on 2026-11-30 (package 0.3.0: `defense-opportunity-evaluator`, `defense-ai-report`, `defense-bom-reader`, `defense-rfp-generator`; see `api/packages/defense/DEFENSE_HANDOFF.md`).
- The three examples above ship with every CRM, turned off.

## Strict mode

The strict mode work (in the main checkout, not committed when this was written) should be able to: cap history tiers, block or allowlist outside hosts and the AI action, require encrypted export buckets, and redact values in logs (`log-redact.ts`).

## Build order **(recommended)**

1. Object, versions, folders, handoff field, Settings > Automations.
2. Automation user (and its users table row), scopes, synthetic principal, the two row-level security gaps, publish coverage check.
3. Worker container, isolates, bridge, durable queue, steps and resume.
4. Record event and called triggers, dry run, execution history (all three tiers), MCP tools, automation links in the Changes tab and the Automations tab, `notify`. Ship example 1 here.
5. Delays, enrollment and unenrollment, criteria and schedule triggers, loop limits, auto pause.
6. Connections page, general AI action. Ship example 3.
7. Shared mailbox sync and the email trigger, `sendEmail` (Super Admin publish rule). Ship example 2.
8. Inbound webhook sources, flowchart and `show_automation`, history export, packages.

## To verify before building

- Whether view queries already exclude objects a role cannot read at all. The policy built in `0123_role_permissions.sql` allows `access = 'all'`, objects in `pcrm.all_objects`, owned records and shared records, with no per-object "cannot read" check seen there. The exclusion may happen in the API instead; check before adding `pcrm.no_objects`.
- How record history and the security log record the author when the API acts for the automation user, and where to add the automation and run ids so the Changes tab can link them.
- Where users are listed and picked (owner pickers, mentions, rotations, user counts) so the automation user is shown or left out in each on purpose.
- Whether `isolated-vm` builds and runs on the image's Node version (24 per HANDOFF).
- Which table code is next free when the migration is written.

## As built (2026-11-30)

Code: `api/src/automations/` (model, access, user, compile, sandbox and sandbox-child, runtime, engine, schedule, history, connections, webhook-sources, ai, settings, store, routes, mcp-tools, guide, examples), migration `db/migrations/0179_automations.sql`, web `components/AutomationCard.tsx`, `components/RecordAutomations.tsx`, `pages/AutomationSettings.tsx`, `pages/ConnectionSettings.tsx`, `pages/InboundWebhookSettings.tsx`. Tested end to end against a throwaway database (scripts were in the session's scratchpad): record trigger, enrollment, dry runs, delays with step replay, unenrollment, view calls, inbound webhooks with a wrong and a right secret, secrets refused in code, the publish coverage check for a restricted user, the loop guard and the step rule. `api/src/automations/*.test.ts` cover the sandbox, schedules, delays, the flowchart parser and scopes.

Differences from the spec above:
- **Sandbox**: a pool of child processes (`sandbox.ts`, `AUTOMATION_SANDBOXES`, default 2, up to `AUTOMATION_SANDBOXES_MAX` 8 for nested runs), each running one run in an `isolated-vm` isolate (128 MB, 30 s CPU by default), not a separate container. The child has no database credentials or secrets; a crash or memory stop costs only the child. A memory stop can crash the child process itself (seen in testing), which is why it is a separate process. Moving it to its own container later changes only the transport.
- **Calling the CRM API**: in-process `app.inject` with a per-run token kept only in memory (`tokens.ts`, header `x-pcrm-automation-token`). Writes get a retry id (`write-ids.ts`, `request-ids.ts` `once`) made from the run, the step's key, method, path and the how manieth such write it is in one attempt of that step, so a retried run or step gets the first answer back instead of a duplicate. The sandbox works out the step from the call stack, so steps side by side keep their own writes. Within one step, writes to the same path must start in the same order each time. Ids are kept 24 hours.
- **Emails and notifications go out once** (`send-once.ts`): `sendEmail()` and `notify()` have a retry id made from the run, the step's key, the recipients (and the record, for an email) and the how manieth send to them it is in one attempt of that step. Errors before the hand-over (`handingOver` in `createSend` and `queueApiEmail`) and clear refusals by the provider keep no id, so a retry sends. A timeout, dropped connection or 5xx on the send itself (`MailSendError.maybeSent`), or a stop while sending, is kept as unconfirmed: the call throws a 409 (`email_unconfirmed`, `notification_unconfirmed`), now and on every retry. Runs from before this had no ids: what their unfinished step already sent is read from history (`PastSends`). `fetch`, `runAutomation` and `scheduleRun` have no retry id.
- **The automation user** is made by the API on first start (`user.ts`), not by the migration (the SQL tests need a database without users). It is excluded from owner dropdowns, sign-in, keys and mentions (`USER_CAN_SIGN_IN`), and role assignments to it are dropped by a trigger. Its "own" records also include those it created (`Permissions.ownCreated`), so it can read a task it made for a rep.
- **Reads**: no new row-level security setting was needed. `runQuery` already refuses queries over objects the principal cannot read (`checkQueryAccess`), and the automation principal is built in the same shape as a person's (`access.ts`), so `rlsSettings` works unchanged. The associations gap is being closed separately in the main checkout (its migration 0175).
- **Flowchart**: the record page draws it from the parsed steps (`flowOf`); the MCP's `show_automation` returns Mermaid text, not a card drawn by the CRM.
- **History tables** are not partitioned: the hourly sweep (`history.ts`) clears the tiers with plain updates and deletes. The export writes one gzipped JSON lines file per day (all tiers, since a day is exported the day after) to `<prefix>/YYYY/MM/YYYY-MM-DD.jsonl.gz`, and runs that finish after their day was exported go whole into `<upload day>-late-<timestamp>.jsonl.gz`; cleanup waits until a finished run was exported (migration 0234). Uploads are signed with SigV4 by hand (no AWS SDK).
- **In the public sandbox CRM** (`PCRM_SANDBOX_MODE`) automations send no texts and email only CRM users, with `notify()`: `sendText`, `sendEmail`, their scopes and sending signature requests are refused when a draft is saved, published or turned on (`demo-rules.ts`) and when the code runs.
- **Email triggers are not built**: the mailbox sync still does not read shared mailboxes, so the trigger is refused with a message pointing at schedules or inbound webhooks. `sendEmail` is built.
- **Connections**: a connection also lists the hosts its credentials may be sent to; widening them clears the secret. Plain `fetch` needs a `fetch:<host>` scope, also for every host it is redirected to.
- **AI**: `ai()` works with an Anthropic, OpenAI or Gemini connection (the user asked for all three): `ai(prompt, {connection})` names one, else Settings > Automations' default, else the first Anthropic one. With Anthropic it defaults to Claude Opus 5.5 at medium effort (Sonnet 5.5 and Haiku 5.5 allowed), with server-side refusal fallbacks except on Haiku, `web_search_20260209`, and structured output through `output_config.format`. With OpenAI (Chat Completions, `response_format` json_schema) or Gemini (`generateContent`, `responseJsonSchema`) the automation must name the model, there is no web search or effort, and calls are not priced (so the monthly cap counts only Claude). None of the three has been run against the real service: no keys were available while building, and the OpenAI and Gemini request shapes follow their public APIs as known when this was written.
- **Connections page**: the key is pasted in the same form that adds the connection, and the name is lowercased (spaces become dashes).
- **Handoff rule** (the user's request, after a one-line handoff): every handoff needs six `##` sections with real content: Why, Triggers, What it does, Reads and writes, Edge cases, Change log (`HANDOFF_SECTIONS`, `HANDOFF_TEMPLATE`, `handoffGaps` in `compile.ts`). Saving warns about missing ones; publishing refuses. The template's placeholders do not count as content. The guide tells the AI to write it from what the code does, every branch path included, and to ask the user why when it does not know.
- **Packages** install automations as drafts that are off (manifest `automations`, files `automations/<key>.ts`, `.json`, `.md`). A package automation's config can only name objects that exist before the install.
- **REST routes** are not in the OpenAPI document yet.

Not checked in a browser: the record page (Automation tab, Automations tab, Changes links), the three settings pages and the users list change were type-checked and built, not opened.
