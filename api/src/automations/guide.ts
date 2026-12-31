// The automations guide for the MCP (automations_guide). Written for the AI
// that builds automations: what they are, the workflow, the code kit, the
// settings format, scopes, testing and examples.

import { SANDBOX_MODE } from '../sandbox-mode.js';
import { recordUrl } from '../record-url.js';
import { HANDOFF_TEMPLATE } from './compile.js';

export const AUTOMATION_GUIDE_TOPICS = ['overview', 'code', 'settings', 'scopes', 'testing', 'credentials', 'examples'] as const;
export type AutomationGuideTopic = (typeof AUTOMATION_GUIDE_TOPICS)[number];

const OVERVIEW = `# Automations

Automations are JavaScript (or TypeScript) modules the CRM runs on record changes, criteria, schedules, inbound webhooks, or on request (Run now, the MCP, custom views, other automations). There is no builder UI: you write them. Each is a record of the object "automations" (Data in the More menu) with a draft and a published version, version history, read-only SQL queries (like custom views), its own HANDOFF.md, and execution history.

## Workflow (follow it)
1. Do not interview the user. Work out the request with sensible defaults (section "What people expect without asking" below) and build the draft; your reply lists what you assumed, and one line changes any of it. Ask first only for something you can neither look up nor safely assume, at most two short questions, each with the default you will use if they do not mind ("I'll check open deals only and remind you with a task each weekday at 9: OK, or something else?"). "Me" is the signed-in user you act for: never ask who they are. Then call list_automations and compare triggers and scopes with what is asked. If one already does this, say so ("We already have X that does this"). If one has the same trigger, ask whether to add this to it instead of making a new one.
2. Read automations_guide topics code and settings (and scopes, credentials when outside services are involved). Use describe_object for property api_names and dropdown values; never guess them.
3. create_automation with name, description, folder, config (triggers, scopes, ...), queries, source and handoff. Put every unit of work, and every write, in step('Name', ...): steps are what the flowchart and history show, and what is not repeated after a delay or retry.
4. test_automation (dry run by default: writes, emails, texts and outside calls that change things are reported, not made). Fix and test again. Test on a real record with record: {object, id}. Use as: "automation" to test exactly as the trigger would run it.
4b. A test only counts when it went down the path that does the work, on a real record, and you read what it produced. Zero records found, or a step that failed, is not a pass: find or describe a record that fits, or tell the user plainly that it is untested and why (a connection has no key yet). Open the run (get_automation_run) and read the message, task, email or text it would send, word for word: no "[object Object]", raw ids, unformatted money or ISO dates. Fix and run again before you say it works; never report a fix you did not re-run.
4c. One test goes down one path. Name in your reply each path it did not reach, in plain words ("I could not check how it handles a deal that has had a call, because none here has one").
5. In the same reply as the build (not only when asked), show the user what it does: show_automation (the flowchart), and the exact message or record the test would have produced. Say it in plain words: what starts it, what happens, who gets it. Leave out scope names, permission names and the handoff unless they ask. Then ask whether to publish and turn it on. Never publish or turn on unless the user asked.
6. publish_automation, then set_automation_enabled true. Publishing lists scopes the version adds; tell the user.
7. Keep the handoff current on every change (below), with a change log line each time.
8. Deleting: "delete that automation", or cleaning up a draft you made and no longer need, is archive_automation. It turns the automation off, stops its triggers and takes it out of list_automations; runs waiting on a delay never wake while it is archived. Ask the user first, naming it. It can be undone in the CRM (the Automations list with "Archived only" on, open it, Restore; it comes back off). A connection made by mistake: delete_connection (only one with no key yet, or that nothing uses).

## What people expect without asking
- Who gets it: "let me know", "remind me", "send me" go to the signed-in user, by their user id, not to each record's owner and not to "the team". "Remind the owner", "tell the rep" go to the record's owner; when a record has no owner, send it to the user instead of skipping it silently.
- How they hear: "let me know", "notify me", "send me a summary" is notify() (an email from the CRM to a CRM user). "Remind me to do something" is a task for them. An email to a customer or lead is sendEmail() from a connected mailbox, set off by a trigger; that is an automation, not an email campaign (campaigns are one email to a list, sent by hand). "Text them" is sendText(), one contact at a time, and only for messages about something that contact is already doing with the company (a reminder, a confirmation, an answer). It is not for marketing and not for going through a list; say so if the user asks for that.
- Slack, Teams and other chat tools: post through the tool's own incoming webhook, with a webhook_url connection (topic credentials). Never send the user off to create an app, a bot or a token for this. For Slack, tell them exactly: "In Slack, add an Incoming Webhook to the channel and copy its URL. Then open this link and paste the URL there." with set_secret_url from request_connection (type webhook_url). Teams, Discord, Zapier and Make work the same way, with that tool's webhook URL. Say it in one or two plain sentences, before the link, and never ask for the URL in the chat: it is a secret.
- Record triggers, think of every way the record gets there: a deal can be created already won (trigger on created and on updated, same filter); records arrive by import and by bulk edit, dozens at once. Anything that emails people outside the company or posts to a channel must be guarded, not only noted under Edge cases: filter the trigger on how the record came in (the source property, see describe_object), and never send a "thanks for getting in touch" to someone who did not get in touch.
- Time: schedules and all date math (which day is "today", weekdays, "last week") in one time zone, the one the CRM's other schedules use (list_automations) unless the user names one. Say which you used. A schedule with no timezone is UTC, which is rarely what they mean.
- "Last week" is the last full Monday to Sunday; "this month" the calendar month; "2 weeks" 14 days. "Untouched" means no call, email, note, task or meeting on the record, not updated_at alone (imports and recalculations change that).
- Values in messages, as a person would write them: money with new Intl.NumberFormat('en-US', {style: 'currency', currency}).format(amount) ("$4,692.66"), dates with toLocaleDateString('en-US', {month: 'short', day: 'numeric', timeZone}) ("Nov 25"), names instead of ids ("Unknown owner" when a lookup fails, never the id). email and phone properties are lists: [{value, label}], the first is the primary, so write contact.email?.[0]?.value. Text shown in a Markdown property (a task or note body) needs a blank line between lines, or a list.
- Once per record unless they asked otherwise, and no pile-up: the first run of a schedule must not create hundreds of tasks or emails; cap it and say so, or send one summary.
- A reminder that repeats (a schedule over records that stay the way they are) must not bring back what the user already dealt with. Leave out records an earlier reminder covered, until something changed on them or a set time has passed (a week, say): keep one open task and update it, and before making a new one read the last completed one, whose body lists what was in it. When nothing is left to report, complete the open task or update it to say so, so no old list stays behind. Say in the reply when a record can come back.
- How many: count how often it would have run over the last 30 days (a query on the same filter) and say it in the reply ("about 60 emails a day"). More than about 10 a day to one person: suggest one daily summary instead.
- Links to records in a task, a note, an email or a message need the full address: ${recordUrl('<object>', '')}<id>, in a Markdown property as [name](address). A path alone (/objects/deals/...) is not a link anywhere.
- "When someone fills out the contact form": filter the trigger on form_id, the form they mean (list_forms), not on every form. Forms also save a submission when someone books a meeting through a booking page that asks questions: if the form is used there, leave those out (api.get the submission with associations "booking_pages", scope booking_pages:read; one with a booking page came from a booking), or say that bookings count too. Put what the person wrote in the task: the submission's summary is a JSON list of {label, value, hidden?}, the questions and answers (JSON.parse it, leave out the hidden ones). No such form yet: say so first, build the draft for the form they will have, and offer to draft that form.
- "Use our existing X" (a template, a form): use that record. When the kit cannot refer to it and you have to copy its text, say so and ask before copying.

## The handoff (HANDOFF.md)
Every automation has one, and publishing refuses until it has all six sections with real content. It is for the next person or AI who has to understand, trust or change the automation without reading the code, so write it from what the code actually does, not from the request:
- Why: the problem it solves and why the team wants it, in the user's terms. Ask the user if you do not know why.
- Triggers: what starts it in plain words, with the exact filters (property values as the CRM stores them) and the enrollment rule (when the same record runs through again, and when it leaves).
- What it does: every step in order, and for every branch, what each path does, including a path that does nothing ("deals without an owner: no task, the run ends").
- Reads and writes: objects and properties read, records created or changed with the values set, the scopes, connections and outside services.
- Edge cases: what it skips or cannot handle and what happens then (a missing value, a failed outside call, a record changed again while a run waits).
- Change log: dated lines saying what changed and why.

${HANDOFF_TEMPLATE}

## Who it acts as
- Runs started by triggers act as the automation user ("Automations" in the users table), which has no power of its own: only the scopes the automation declares. An object scope covers every record of that object.
- Runs started by a person (test_automation, run_automation, a view) act as that person, limited to the scopes. Nobody does more than they could alone.
- Record and criteria triggers need the scope <object>:read for the trigger's object. Their filters, and the unenrollment filters, use properties of that object, lists, automations or email campaign activity, not associated records.
- Publishing and turning on need access that covers every scope. Sending email as other people needs a Super Admin.

## Not available yet
- Email triggers (shared mailboxes are not read). Use a schedule trigger that polls a mailbox API through a connection, or an inbound webhook.`;

const CODE = `# Code

One module, default export async function run(ctx). Import only from '@pcrm/automation'. No npm packages, no Node APIs, no network except through the kit.

\`\`\`ts
import { step, delay, branch, query, api, ai, connection, fetch, notify, sendEmail, sendText, runAutomation, scheduleRun, sleep, log } from '@pcrm/automation';

export default async function run(ctx) {
  // ctx.record: the record that triggered it (as the API returns it: {id, properties, ...}) or null
  // ctx.input: the payload (webhook {body, headers, query}, a view's or run_automation's input)
  // ctx.trigger: {type: record|criteria|schedule|webhook|view|automation|mcp|manual|test, events, changed, ...}
  // ctx.run: {id, attempt, dry_run, draft}; ctx.automation: {key, name}; ctx.acts_as
  const deal = ctx.record;
  const owner = deal.properties.owner;
  await step('Create proposal task', () =>
    api.post('/v1/objects/tasks', {
      properties: { name: 'Write the proposal for ' + deal.properties.name, owner },
      associations: [{ object: 'deals', id: deal.id }]
    }), { keep: (task) => ({ id: task.id }) });
}
\`\`\`

## The kit
- step(name, fn, {keep, retry}): one unit of work. Its result is saved; after a delay or a retry, finished steps return their saved result without running again. keep(result) picks what history keeps after the full detail expires (e.g. ids). retry: {attempts: 1-5, wait_ms}. Every write (api POST/PATCH/DELETE, notify, sendEmail, sendText, fetch other than GET, runAutomation, scheduleRun) must be inside a step, or it is refused.
- delay(name, wait): waits ("3 days", "2 hours", {days: 1, hours: 2}, milliseconds, or a date "2026-12-01T09:00:00Z"). The run sleeps in the database; when it wakes, unenrollment rules are checked, then the code runs again from the top, replaying finished steps. So code between steps must give the same result on each pass (no Math.random or Date.now deciding what happens; put those inside a step).
- branch(name, condition, {yes, no}): a named decision, drawn as a diamond in the flowchart; its outcome is saved like a step.
- query(name, params): runs one of the automation's queries (read-only SQL over view_data, same rules as custom views; view_guide topics sql and data). Returns rows.
- api.get(path, query) / api.post(path, body) / api.patch / api.put / api.delete: the CRM's own REST API (the same as /v1/... over HTTP), called in-process with every normal check. Errors throw (e.status, e.message). Records: POST /v1/objects/<object> {properties, associations}, PATCH /v1/objects/<object>/<id> {properties}, GET /v1/objects/<object>/<id>, POST /v1/objects/<object>/search {filter_groups, properties, limit}. Notes are records of notes associated with the record.
- ai(prompt, {system, schema, model, effort, web_search, max_tokens, connection}): an AI model with the CRM's own key. connection names an AI connection (types anthropic, openai, gemini; list_connections); without it, the default from Settings > Automations. schema: a JSON schema (objects need "additionalProperties": false and "required"); the answer is then .data. Without schema, .text. With an Anthropic connection: model claude-opus-5-5 (default), claude-sonnet-5-5 or claude-haiku-5-5 (cheapest, for simple extraction); effort low|medium (default)|high|xhigh|max; web_search true or {max_uses, allowed_domains} (.sources lists what it read). With OpenAI or Gemini: model is required (the provider's model name; ask the user which), and effort and web_search are not available; their calls are not priced in the run's cost. Needs scope "ai". Costs money: keep prompts short, call it inside a step so it is not repeated.
- connection(name).fetch(url, {method, headers, json, body}): an outside API with the connection's stored credentials added; only to the connection's allowed hosts. Returns {status, ok, headers, body} (body parsed when JSON). Needs scope connection:<name>.
- connection(name).post(data, {headers}): for a webhook_url connection (Slack, Teams, Discord, Zapier, Make): POSTs data as JSON (or a string as it is) to the connection's stored webhook URL. There is no address to give: the URL is the secret and the code never sees it; history shows only its host. Same return value and scope as fetch, and like every write it goes inside a step. Slack: connection('slack').post({ text: 'A new deal: ...' }). fetch() on a webhook_url connection, or post() on any other type, is refused.
- fetch(url, options): an outside https API without credentials. Needs scope fetch:<host>, also for each host it redirects to (example.com to www.example.com is another host). In Strict mode, fetch and connection fetch only reach domains an admin allowed in Settings > Security, redirects included, and ai() needs an Anthropic agreement there (OpenAI and Gemini: their API host allowed).
- notify({to: [user ids or emails of CRM users], subject, text or html, link}): a notification email to CRM users. Needs scope notify_users. Goes out once, also when the step or run is retried (see sendEmail).
- sendEmail({as, to, cc, bcc, subject, html, record: {object, id}}): an email from someone's Gmail or Outlook mailbox, logged on the record. as: "self" (the person running it), "record_owner", or a user id. Needs scope mailbox:send:self|record_owner|any_user|<user id>; anything but self needs a Super Admin to publish. Automations never send through Postmark: to email many contacts, create an email campaign (api.post on email campaigns) and notify an admin to send it.
  - Within one step, the same recipients on the same record get each sendEmail (and notify) once, also when the step or the run is retried within 24 hours: the retry gets the first answer back. So do not put a delay longer than that inside a step after sending; end the step first. A new run, or replaying a run with dry_run false, sends again.
  - When a send breaks off with no clear answer, it is not repeated: it throws, and the run says to check the Sent folder (for notify, the log in Settings > Notification emails). When the provider clearly refuses, nothing went out and sendEmail returns {status: 'failed', error}: check status, and throw to have the step tried again.
- sendText({contact, body, to, channel, template}): a text message to one contact from the CRM's Twilio number, saved on the contact's text messages. contact: one contact id (never a list). body: up to 1600 characters. to: one of the contact's phone numbers; leave it out for the usual one. Canada and US numbers only, no attachments. channel: 'whatsapp' sends it on WhatsApp instead, when that is set up (any country): your own body only within 24 hours of the contact's last WhatsApp message (else it throws with code whatsapp_window), and at any time an approved template without body, template: {sid: 'HX...', variables: {"1": 'Ana'}} (GET /v1/sms/whatsapp-templates lists them). Signal cannot be automated. Returns {id, status, from_number, to_number, sent_at}. Throws with code sms_opted_out when they opted out, and sms_paused when a reply seems to ask for no more texts and nobody has decided yet: catch both and skip. Needs scopes contacts:read and sms_messages:create.
  - For one contact at a time and transactional messages only: a reminder, a confirmation, an answer. Not for marketing, and never in a loop over a list, a query or search results. Say who is writing.
  - It throws, with the reason in e.message, when the contact opted out of text messages, has no number that can get texts, texting is not set up, or Twilio refused it. Do not work around an opt-out. Refusals are not retried by themselves.
  - Within a run the same words to the same contact go out once, even when the step or the run is retried. So make the body from saved data: not from the current time, and ai() text from an earlier step. When a send breaks off with no answer, it is not repeated and the run says to check the contact. A new run, or replaying a run with dry_run false, sends again.
  - A dry run shows the text and sends nothing. It does not check the opt-out, the number or the Twilio settings.
- Surveys (CSAT and NPS forms): api.post('/v1/objects/forms/<form id or slug>/survey-link', {contact_id, about: {object, id}}) returns {url, buttons_html, due} for that contact: a personal link and one-click score buttons to put in a sendEmail html. about is the record the survey is about (the ticket for a CSAT after it closes): the answer is associated with it and its csat_score shows the result. due is false when the contact answered a survey of that type inside the form's re-survey window: skip the email then. To text a survey, put url in a sendText body, or write {{ survey.<form page address>.url }} in it, which is filled in with the contact's own link (buttons_html is for emails only). Answers are form_submissions with survey_type, score, score_group (promoter, passive, detractor, satisfied, neutral, dissatisfied) and comment, so following up on low scores is an automation with a record trigger on form_submissions (event created, filter score_group in detractor, dissatisfied) that creates a task for the contact owner.
- runAutomation(key, input, {wait}): runs another (published) automation; wait (default true) returns its return value. Needs scope automation:<key>.
- scheduleRun(at, payload): runs this automation again later with ctx.input = payload. It can schedule itself again each time; for a job at fixed times, a schedule trigger is simpler. The runs that one run leads to through scheduleRun and runAutomation are at most 2,000 in 24 hours.
- sleep(ms): up to 30 seconds. log(...) and console.log go to the run's history.
- return value: the run's output (shown in history; returned to views and run_automation).

## Limits
5 minutes per run by default (timeout_seconds, up to 900), 128 MB of memory, 30 s of CPU, 2000 calls per run. Delays do not count: a waiting run uses nothing.`;

const SETTINGS = `# Settings (config)

\`\`\`json
{
  "triggers": [
    {"type": "record", "object": "deals", "events": ["updated"], "properties": ["stage"],
     "filter_groups": [{"filters": [{"property": "stage", "operator": "eq", "value": "qualified"}]}]},
    {"type": "criteria", "object": "contacts", "filter_groups": [...], "check_every_minutes": 15},
    {"type": "schedule", "every_minutes": 60},
    {"type": "schedule", "at": "09:00", "days": ["mon","tue","wed","thu","fri"], "timezone": "America/Toronto"},
    {"type": "webhook", "source": "typeform"}
  ],
  "enrollment": {"reenroll": "rematch", "reenroll_properties": [], "unenroll_filter_groups": [...], "unenroll_when_not_matching": true},
  "callable": {"from_views": false, "audience": "admins", "read_only": false, "interactive": false},
  "scopes": ["deals:read", "tasks:create"],
  "history": {"full_days": 3},
  "concurrency": 5, "timeout_seconds": 300, "retries": 2
}
\`\`\`

- record triggers: events created, updated (optionally only when one of properties changed), archived, restored, association_added, association_removed, property_changed (needs properties). filter_groups (search_records format) must match the record as it is after the change. Changes the automation itself makes do not trigger it again (include_own_changes: true to allow).
- criteria triggers: run once when a record starts matching (checked on every change and every check_every_minutes).
- schedule: every_minutes, or at HH:MM (24 h) with optional days and timezone (UTC by default).
- webhook: an inbound webhook source from Settings > Inbound webhooks; needs scope webhook_source:<key>. ctx.input = {body, headers, query}.
- No trigger is needed for runs from views, other automations or the MCP.
- enrollment (record and criteria triggers): a record enrolls when it meets the trigger; while its run is going (or waiting on a delay) it does not enroll again. reenroll: never (once ever), rematch (again after it stopped matching and matches again), changed (again only when one of reenroll_properties changed since it last enrolled). unenroll_filter_groups: checked whenever a waiting run wakes; matching records leave. unenroll_when_not_matching: leave as soon as it stops meeting the trigger's filters. Without enrollment every matching event runs.
- callable.from_views: custom views may call it with runAutomation(key, input) from @pcrm/view; it runs as the viewer. audience admins or everyone.
- callable.read_only: it changes nothing in the CRM (no record writes, notify, sendEmail, sendText, runAutomation or scheduleRun; scopes may only read objects; fetch, connections and ai() are fine). Views then call it without asking the viewer first, document templates may use it as a data source ({"name": {"automation": "key", "input": {...}}}, run as the automation user), and render_view may run it (call_automations). A write in a read-only run fails.
- callable.interactive: for calls made while the viewer types (address autocomplete, lookups): 120 view calls a minute per viewer instead of 30. Needs read_only. Keep it fast (no delays, one quick fetch or query), and have the view debounce its input (about 300 ms).
- history: shorter history tiers than the global ones (Settings > Automations: full 7 days, partial 90 days, summary long-term by default).
- retries: after a passing failure (a 5xx, rate limit, crash or timeout) a run is tried again later from the failed step (1, 5, 30 minutes...). 5 failed runs in a row pause the automation and email its creator.`;

const SCOPES = `# Scopes

Declare the fewest scopes that work. Runs record which scopes they used; unused ones show in test results.
- <object>:read | create | update | delete, e.g. deals:read, tasks:create. Covers every record of the object (for the automation user). The automation user always reads records it created itself. automations cannot touch automations.
- connection:<name>: use that stored credential.
- fetch:<host>: plain https calls to that host (no credentials).
- ai: the general AI action.
- notify_users: notification emails to CRM users.
- mailbox:send:self | record_owner | any_user | <user id>: email from Gmail/Outlook mailboxes. Anything but self needs a Super Admin to publish.
- Text messages (sendText) have no scope of their own: contacts:read and sms_messages:create.
- webhook_source:<key>: needed by a webhook trigger on that source.
- automation:<key>: run another automation.

Publishing and turning on need the publisher's access to cover each scope: "all records" for the action on each object (read all, edit all, delete all, create), the Integrations permission for connections, fetch hosts and webhook sources, a Super Admin for sending as others.`;

const TESTING = `# Testing

- test_automation runs the draft. dry_run (default true): reads, queries and AI calls happen; writes, notifications, emails, texts, outside calls other than GET, runAutomation and scheduleRun are reported as "would ..." and not made. Delays do not wait in tests.
- record: {object, id} sets ctx.record; input sets ctx.input.
- as: "me" (default) runs as you, limited to the scopes; "automation" runs as the automation user exactly as a trigger would (needs access covering the scopes).
- The answer has the run id: get_automation_run shows every step and call with timings, results and errors. replay_automation_run runs a past run's input again on the draft.
- After publishing, list_automation_runs and get_automation_run show what really happened. A record's Automations tab shows which automations changed it and which it is enrolled in.`;

const CREDENTIALS = `# Credentials

Never ask the user for an API key, token, password or webhook URL in the chat, and never put one in the code, queries, settings or handoff (saving refuses them). Say exactly: "Don't paste API keys or passwords in the chat. Open this link, paste the key there, then come back here."
1. request_connection with a name, type (header, bearer, basic, query, anthropic, openai, gemini, s3, webhook_url), allowed_hosts (where the credentials may be sent) and settings. It starts without a key and answers with set_secret_url.
2. Give the user set_secret_url with the sentence above. Only a person in the CRM can paste the key.
3. The code uses connection('<name>').fetch(...) and the scope connection:<name>.

## Slack, Teams, Discord, Zapier, Make: a webhook URL (type webhook_url)
These tools give out an address that anyone holding it can post to, so the address itself is the secret. Use type webhook_url: it is the shortest setup there is, with no app, bot, token or scope to create.
1. request_connection with name (e.g. "slack") and type webhook_url. No settings; leave allowed_hosts out (the host is taken from the URL the user pastes, and only that host is ever posted to), or give it to pin the host beforehand (["hooks.slack.com"]).
2. Tell the user, for Slack: "In Slack, add an Incoming Webhook to the channel and copy its URL. Then open this link and paste the URL there, not in this chat." and give set_secret_url. One webhook posts to one channel; another channel is another connection. For Teams, Discord, Zapier or Make: the webhook URL that tool gives for the channel or the catch hook, pasted at the same kind of link.
3. The code posts with connection('<name>').post({...}) inside a step, with the scope connection:<name>. Slack takes {text: '...'}; each other tool has its own body format, so follow that tool's webhook documentation and check the answer's status. A dry run reports "would POST" and sends nothing.
The URL is stored encrypted, must be https, is never shown again and is never returned by any tool, in history or in errors (only its host). To change the channel, the user pastes a new URL at the same link.
Mistakes: delete_connection removes a connection that has no key yet or that nothing uses (an AI key counts as used while any published automation has the ai scope).
For ai(), Settings > Automations names the default AI connection (Anthropic, OpenAI or Gemini); without one, the first Anthropic connection is used. An automation can name another with ai(prompt, {connection: '<name>'}).
Inbound webhooks work the same way: request_inbound_webhook_source, then the user sets its secret and turns it on in the CRM.`;

const EXAMPLES = `# Examples

## A task when a deal reaches Qualified
config: {"triggers": [{"type": "record", "object": "deals", "events": ["updated"], "properties": ["stage"], "filter_groups": [{"filters": [{"property": "stage", "operator": "eq", "value": "qualified"}]}]}], "enrollment": {"reenroll": "rematch"}, "scopes": ["deals:read", "tasks:create"]}
\`\`\`ts
import { step, api } from '@pcrm/automation';
export default async function run(ctx) {
  const deal = ctx.record;
  const owner = deal.properties.owner;
  if (!owner) return { skipped: 'no owner' };
  return step('Create proposal task', () => api.post('/v1/objects/tasks', {
    properties: { name: 'Create a proposal for ' + deal.properties.name, owner, due_at: new Date(Date.now() + 2 * 864e5).toISOString() },
    associations: [{ object: 'deals', id: deal.id }]
  }), { keep: (t) => ({ task_id: t.id }) });
}
\`\`\`
("qualified" stands for the stage's api value: read it with describe_object on deals.)

## Research new companies
config: {"triggers": [{"type": "record", "object": "companies", "events": ["created"]}], "scopes": ["companies:read", "companies:update", "ai"]}
\`\`\`ts
import { step, ai, api } from '@pcrm/automation';
export default async function run(ctx) {
  const c = ctx.record.properties;
  const found = await step('Research the company', () => ai(
    'Find basic facts about the company ' + c.name + (c.domain ? ' (' + c.domain + ')' : '') + '. Use null when unsure.',
    { web_search: { max_uses: 5 }, model: 'claude-sonnet-5-5', schema: {
      type: 'object', additionalProperties: false, required: ['annual_revenue', 'employees', 'description'],
      properties: { annual_revenue: { type: ['number', 'null'] }, employees: { type: ['integer', 'null'] }, description: { type: 'string' } } } }
  ), { keep: (r) => ({ cost: r.cost_usd }) });
  await step('Fill in the properties', () => api.patch('/v1/objects/companies/' + ctx.record.id, { properties: {
    annual_revenue: found.data.annual_revenue, employee_count: found.data.employees, short_description: found.data.description } }));
}
\`\`\`
(short_description stands for a text property on companies; create it first, with the user's OK, if there is none.)

## Post new deals to Slack (a webhook_url connection)
First: request_connection {"name": "slack", "type": "webhook_url"}, and the user pastes the channel's Incoming Webhook URL at set_secret_url.
config: {"triggers": [{"type": "record", "object": "deals", "events": ["created"]}], "enrollment": {"reenroll": "never"}, "scopes": ["deals:read", "connection:slack"]}
queries: {"recent_deals": {"sql": "select count(*)::int as n from deals where created_at > now() - interval '5 minutes'"}}
\`\`\`ts
import { step, query, connection } from '@pcrm/automation';
export default async function run(ctx) {
  const deal = ctx.record.properties;
  // an import or a bulk create makes dozens of deals at once: stay quiet instead of flooding the channel
  const [{ n }] = await query('recent_deals');
  if (n > 5) return { skipped: 'more than 5 deals in 5 minutes: an import, not posted' };
  const amount = deal.amount == null ? 'no amount yet'
    : new Intl.NumberFormat('en-US', { style: 'currency', currency: deal.currency || 'USD' }).format(deal.amount);
  return step('Post to Slack', async () => {
    const res = await connection('slack').post({ text: 'New deal: ' + deal.name + ' (' + amount + ')' });
    if (!res.ok) throw new Error('Slack answered ' + res.status);
    return { status: res.status };
  });
}
\`\`\`
(amount and currency stand for the deal's money and currency properties: read their api_names with describe_object. When deals carry a source property that marks imports, filter the trigger on it as well.)

## A text the day before an appointment
config: {"triggers": [{"type": "record", "object": "calls", "events": ["created"], "filter_groups": [{"filters": [{"property": "call_type", "operator": "eq", "value": "meeting"}, {"property": "status", "operator": "eq", "value": "scheduled"}]}]}], "enrollment": {"reenroll": "never", "unenroll_filter_groups": [{"filters": [{"property": "status", "operator": "eq", "value": "cancelled"}]}]}, "scopes": ["calls:read", "contacts:read", "sms_messages:create"]}
\`\`\`ts
import { step, delay, api, sendText } from '@pcrm/automation';
const DAY = 864e5;
const timeZone = 'America/Toronto';
export default async function run(ctx) {
  // read again after each wait: the appointment may have moved
  let visit;
  for (let i = 1; i <= 5; i++) {
    visit = await step('Read the appointment ' + i, async () => {
      const r = await api.get('/v1/objects/calls/' + ctx.record.id, { associations: 'contacts', association_properties: 'contacts:first_name' });
      const start = Date.parse(r.properties.started_at);
      return { start, status: r.properties.status, contact: r.associations?.contacts?.[0] ?? null, early: start - Date.now() > DAY, past: !(start > Date.now()) };
    });
    if (!visit.early) break;
    await delay('Until the day before ' + i, new Date(visit.start - DAY).toISOString());
  }
  if (visit.status !== 'scheduled' || visit.past) return { skipped: 'not coming up any more' };
  if (!visit.contact) return { skipped: 'no contact on the appointment' };
  const when = new Date(visit.start).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone });
  const name = visit.contact.properties.first_name;
  return step('Text the reminder', async () => {
    try {
      return await sendText({ contact: visit.contact.id, body: 'Hi' + (name ? ' ' + name : '') + ', this is Acme. A reminder of your appointment on ' + when + '. Reply here if you need to change it.' });
    } catch (e) {
      // not a failure: they asked not to be texted, or may have (paused until someone decides)
      if (e.code === 'sms_opted_out' || e.code === 'sms_paused') return { skipped: e.message };
      throw e;
    }
  });
}
\`\`\`
(One run is one appointment and texts its first contact only. Acme stands for the company's name. Five failed runs in a row pause an automation, so an opt-out is returned as skipped, not thrown.)

## Tell the owner when a text arrives
config: {"triggers": [{"type": "record", "object": "sms_messages", "events": ["created"], "filter_groups": [{"filters": [{"property": "direction", "operator": "eq", "value": "inbound"}]}]}], "scopes": ["sms_messages:read", "contacts:read", "notify_users"]}
\`\`\`ts
import { step, api, notify } from '@pcrm/automation';
// who hears about it when the contact has no owner, or no contact has the number: a CRM user's id
const FALLBACK = '<user id>';
export default async function run(ctx) {
  const text = await step('Find the contact', () => api.get('/v1/objects/sms_messages/' + ctx.record.id, { associations: 'contacts', association_properties: 'contacts:name,contacts:owner' }));
  const contact = text.associations?.contacts?.[0];
  const from = contact?.properties.name || text.properties.from_number;
  return step('Notify the owner', () => notify({
    to: [contact?.properties.owner || FALLBACK],
    subject: 'Text message: ' + from,
    text: text.properties.body || 'They sent a picture or an attachment.',
    link: contact ? '/objects/contacts/' + contact.id : '/objects/sms_messages/' + text.id
  }));
}
\`\`\`
(A text from a number no contact has is saved without a contact. Do not answer every incoming text with sendText: two automatic systems could keep answering each other.)

## Parse RFP emails arriving at an inbound webhook (forwarded email)
config: {"triggers": [{"type": "webhook", "source": "rfp-inbox"}], "scopes": ["webhook_source:rfp-inbox", "contacts:read", "contacts:create", "notes:create", "ai"]}
Steps: ai() with a schema to pull sender, company and RFP details from ctx.input.body; search contacts by email (api.post search); create the contact if missing; create a note associated with it.

## Called from a custom view
config: {"callable": {"from_views": true, "audience": "everyone", "read_only": true}, "scopes": ["ai"]}
In the view: const r = await runAutomation('summarize', { text }); r.output is the return value. read_only: the viewer is not asked first.

## Address autocomplete while the viewer types
config: {"callable": {"from_views": true, "audience": "everyone", "read_only": true, "interactive": true}, "scopes": ["connection:google-maps"]}
Code: one fetch GET to the places API with the connection, returning a short list of {label, place_id}. In the view: debounce the input, then runAutomation('address-suggest', { q }) and show r.output.`;

// In front of every topic on the public sandbox (demo-rules.ts)
const SANDBOX_NOTE = `> This CRM is the public sandbox. Automations here cannot send text messages (sendText) or email anyone but CRM users: sendEmail, mailbox:send scopes, sms_messages:create and sending signature requests are refused when the draft is saved. Use notify() to email a CRM user, which arrives only at an address someone signed in to the sandbox with. If the user asks for a text or an email to a contact, tell them the sandbox does not allow it and offer a notification to them or a task instead.

`;

export function automationGuide(topic: AutomationGuideTopic = 'overview'): string {
  return (SANDBOX_MODE ? SANDBOX_NOTE : '') + topicText(topic);
}

function topicText(topic: AutomationGuideTopic): string {
  switch (topic) {
    case 'overview': return OVERVIEW;
    case 'code': return CODE;
    case 'settings': return SETTINGS;
    case 'scopes': return SCOPES;
    case 'testing': return TESTING;
    case 'credentials': return CREDENTIALS;
    case 'examples': return EXAMPLES;
  }
}
