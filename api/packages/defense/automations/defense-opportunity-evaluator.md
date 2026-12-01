# Defense: Opportunity evaluator

## Why
Sellers want a fast, consistent read on whether one of our products fits a solicitation before spending time on a bid. This replaced the n8n workflow "Defense CRM: Opportunity evaluator (Claude)" on 2026-11-30, so the defense CRM no longer needs an n8n instance.

## Triggers
No record, schedule or webhook trigger. It runs only when called: from the Opp. Evaluator view (Evaluate) and from the RFP Generator view (Product fit), with runAutomation('defense-opportunity-evaluator', input). callable.from_views is on for everyone; each run acts as the viewer, limited to the scopes below.

## What it does
1. Reads the input: product (name, category, description, specifications, key features, compliance standards), requirements_text (pasted text, first 60,000 characters) and document (a PDF as base64, or text, first 120,000 characters).
2. No product name: returns ok false, "Pick a product." No document and no text: returns ok false, "Upload the RFP or requirements, or paste them." Claude is not called on either path.
3. Step "Ask Claude": posts to the Anthropic Messages API through the anthropic connection (claude-sonnet-5-5, max 2,500 tokens), with the PDF as a document block when there is one.
4. A dry run (test_automation) does not call Claude and returns ok false, "Dry run: Claude was not called."
5. An HTTP error or an error body from Anthropic: returns ok false with Anthropic's message.
6. Otherwise parses the JSON in Claude's answer. Unreadable: ok false, "Could not read the evaluation", with the first 2,000 characters as raw.
7. Returns ok true and evaluation: fit_score (0 to 100), risk (low, medium, high; worked out from the score when Claude gives none), summary, strengths, gaps, risks, compliance (standard, status, note), recommendation (bid, bid_with_partner or no_bid; bid_with_partner when missing), next_steps and model.

## Reads and writes
- Reads: nothing in the CRM; only the input the view sends.
- Writes: nothing. The views store the result themselves (a leads record in Opp. Evaluator, fit_evaluation on the proposal in RFP Generator).
- Scopes: connection:anthropic
- Connections and outside services: the "anthropic" connection (Settings > Connections, type anthropic), api.anthropic.com.

## Edge cases
- The connection's outside call stops after 30 seconds. A sample Army RFP PDF took about 18 seconds through n8n; a very long PDF may hit the limit and the run fails with a timeout.
- ai() is not used because it takes text only; so this call is not priced in the run's cost or counted in the monthly AI cap.
- The request body, PDF included, is kept in the run's full history tier (7 days by default).
- No retries (retries 0): a failure shows in the view, and the person tries again.

## Change log
- 2026-11-30: built from the n8n workflow (same prompt, model and answer shape) and added to the defense package.
