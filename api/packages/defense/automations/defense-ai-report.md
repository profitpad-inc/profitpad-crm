# Defense: AI report

## Why
The Reports view's Quick Reports turn the live pipeline into a written report (forecast, pipeline summary, win and loss, segments, trade shows, BD activity) without someone building it by hand. This replaced the n8n workflow "Defense CRM: AI report (Claude)" on 2026-11-30, so the defense CRM no longer needs an n8n instance.

## Triggers
No record, schedule or webhook trigger. It runs only when called from the Reports view (Generate) with runAutomation('defense-ai-report', input). callable.from_views is on for everyone; each run acts as the viewer, limited to the scopes below.

## What it does
1. Reads the input: report_type (sales_projection, pipeline_summary, win_loss, customer_segment, trade_show or bd_activity; anything else is treated as pipeline_summary), filters, notes (first 4,000 characters) and data (the pipeline, contacts, events and activity the view gathered, first 150,000 characters as JSON).
2. Step "Ask Claude": ai() with a JSON schema, claude-sonnet-5-5 at effort low, max 6,000 tokens, through the CRM's default AI connection.
3. No data in the answer: returns ok false, "Claude gave no report". An AI error or refusal fails the run, and the view shows the run's error.
4. Returns ok true and report: title, summary, highlights (label, value; at most 8), sections (heading, body, bullets, table or null; at most 10), recommendations and model.

## Reads and writes
- Reads: nothing in the CRM; only the input the view sends (the view queries the pipeline under the viewer's own access).
- Writes: nothing. The view keeps the last report per person in its view settings.
- Scopes: ai
- Connections and outside services: the default AI connection from Settings > Automations (else the first Anthropic connection), api.anthropic.com.

## Edge cases
- Very large pipelines are cut at 150,000 characters of JSON, so the report may not see every deal.
- A dry run still calls Claude (AI calls run in dry runs).
- No retries (retries 0).

## Change log
- 2026-11-30: built from the n8n workflow (same prompt and answer shape; now ai() with a schema instead of parsing JSON from text) and added to the defense package.
