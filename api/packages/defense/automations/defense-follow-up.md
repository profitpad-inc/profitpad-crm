# Defense: Follow-up drafter

## Why
Matt's Base44 Pipeline had "Draft Follow-up": an AI email to the point of contact written from the deal's outcomes and notes, so reps follow up quickly after a meeting or a stage change. Built 2026-12-01.

## Triggers
No record, schedule or webhook trigger. It runs only when called from the Pipeline view's deal panel (Draft follow-up) with runAutomation('defense-follow-up', input). callable.from_views is on for everyone; each run acts as the viewer, limited to the scopes below.

## What it does
1. Reads the input: deal (the panel's fields: name, stage, amount, PWIN, expected award, next step and date, customer type, product category, description), contact (the point of contact's name, rank, title and email, or null), notes (up to 10 recent note bodies, 3,000 characters each) and purpose (what the rep wants, optional).
2. No deal name: returns ok false, "Open a deal first."
3. Step "Ask Claude": ai() with a JSON schema (subject, body), claude-sonnet-5-5 at effort low, max 1,500 tokens, through the CRM's default AI connection.
4. No body in the answer: returns ok false, "Claude gave no draft". An AI error or refusal fails the run, and the view shows the run's error.
5. Returns ok true, email (subject up to 200 characters, body up to 6,000) and model.

## Reads and writes
- Reads: nothing in the CRM; only the input the view sends (the view reads the deal and notes under the viewer's own access).
- Writes: nothing. The view opens the CRM's email composer on the deal with the draft; the rep edits and sends it from their own mailbox.
- Scopes: ai
- Connections and outside services: the default AI connection from Settings > Automations (else the first Anthropic connection), api.anthropic.com.

## Edge cases
- No point of contact: the draft is written without a name; the composer starts with no recipient.
- The prompt tells Claude to use only the facts given, but a draft must still be read before sending.
- A dry run still calls Claude (AI calls run in dry runs).
- No retries (retries 0).

## Change log
- 2026-12-01: built for the Pipeline view's Draft follow-up and added to the defense package (0.4.0).
