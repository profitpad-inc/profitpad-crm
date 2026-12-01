# Defense: BOM reader

## Why
Typing a bill of materials into the CRM by hand is slow. The Operations view's "Read with AI" sends the file to Claude, which fills the COGS and the parts list. This replaced the n8n workflow "Defense CRM: BOM reader (Claude)" on 2026-11-30, so the defense CRM no longer needs an n8n instance.

## Triggers
No record, schedule or webhook trigger. It runs only when called from the Operations view (Read with AI on a BOM) with runAutomation('defense-bom-reader', input). callable.from_views is on for everyone; each run acts as the viewer, limited to the scopes below.

## What it does
1. Reads the input: product_name and document (a PDF as base64, or CSV or other text, first 150,000 characters).
2. No document: returns ok false, "Choose a BOM file (PDF or CSV) first." Claude is not called.
3. Step "Ask Claude": posts to the Anthropic Messages API through the anthropic connection (claude-sonnet-5-5, max 4,000 tokens), with the PDF as a document block or the text inline.
4. A dry run does not call Claude and returns ok false, "Dry run: Claude was not called."
5. An HTTP error or an error body from Anthropic: returns ok false with Anthropic's message.
6. Otherwise parses the JSON in Claude's answer. Unreadable: ok false, "Could not read the BOM", with the first 2,000 characters as raw.
7. Returns ok true and bom: currency, items (part, description, quantity, unit_cost, extended_cost; extended cost worked out from quantity times unit cost when missing; at most 500), total_cogs (Claude's total, else the sum of extended costs) and notes.

## Reads and writes
- Reads: nothing in the CRM; only the input the view sends.
- Writes: nothing. The view sets the BOM's COGS and saves the parts as line items itself.
- Scopes: connection:anthropic
- Connections and outside services: the "anthropic" connection (Settings > Connections, type anthropic), api.anthropic.com.

## Edge cases
- Excel files are refused by the view before the call (save as CSV first).
- The connection's outside call stops after 30 seconds; a long BOM PDF may hit it and the run fails with a timeout. A 5-part CSV took about 4 seconds through n8n.
- Not priced in the run's cost or counted in the monthly AI cap (ai() is not used because it takes text only).
- The request body, PDF included, is kept in the run's full history tier.
- No retries (retries 0).

## Change log
- 2026-11-30: built from the n8n workflow (same prompt, model and answer shape) and added to the defense package.
