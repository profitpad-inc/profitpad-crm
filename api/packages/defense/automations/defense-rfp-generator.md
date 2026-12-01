# Defense: RFP generator

## Why
Writing a first draft of an RFP, RFQ or RFI response takes hours. The RFP Generator view's "Generate Proposal with AI" has Claude write one from the proposal's details, the seller's notes and an earlier proposal to follow. This replaced the n8n workflow "Defense CRM: RFP generator (Claude)" on 2026-11-30, so the defense CRM no longer needs an n8n instance.

## Triggers
No record, schedule or webhook trigger. It runs only when called from the RFP Generator view with runAutomation('defense-rfp-generator', input). callable.from_views is on for everyone; each run acts as the viewer, limited to the scopes below.

## What it does
1. Reads the input: proposal (title, solicitation_number, customer_organization, contract_type, due_date, estimated_value), context (notes for the AI, first 20,000 characters) and template (a previous proposal, a PDF as base64 or text, first 120,000 characters).
2. No title: returns ok false, "Add a proposal title first." Claude is not called.
3. Step "Ask Claude": posts to the Anthropic Messages API through the anthropic connection (claude-sonnet-5-5 at effort low, max 6,000 tokens, server-side refusal fallback with the beta header server-side-fallback-2026-07-01).
4. A dry run does not call Claude and returns ok false, "Dry run: Claude was not called."
5. An HTTP error or an error body from Anthropic: returns ok false with Anthropic's message.
6. A refusal (stop_reason refusal): returns ok false, "Claude declined to draft this proposal", with the category when given.
7. Otherwise joins the text, strips a wrapping code fence, and returns ok true with content (Markdown), truncated (true when it hit the token cap) and model. An empty answer returns ok false, "Claude gave no draft".

## Reads and writes
- Reads: nothing in the CRM; only the input the view sends (the view reads the template file itself).
- Writes: nothing. The view puts the draft in the proposal's content when the person saves.
- Scopes: connection:anthropic
- Connections and outside services: the "anthropic" connection (Settings > Connections, type anthropic), api.anthropic.com.

## Edge cases
- The prompt asks for 1,100 to 1,500 words so a draft finishes in time: the connection's outside call stops after 30 seconds, and a full draft took about 17 seconds through n8n.
- The view does not show truncated.
- Not priced in the run's cost or counted in the monthly AI cap (ai() is not used because it takes text only).
- No retries (retries 0).

## Change log
- 2026-11-30: built from the n8n workflow (same prompt, model and answer shape) and added to the defense package.
