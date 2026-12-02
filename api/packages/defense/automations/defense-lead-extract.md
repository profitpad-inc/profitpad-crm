# Defense: Lead from email

## Why
Base44's My Dashboard had "Ingest from Email": turn a bid alert or a forwarded notice into a lead without typing it in. The CRM cannot trigger automations on received email yet (shared mailboxes are not read), so the rep pastes the email or picks one logged in the CRM. Built 2026-12-01.

## Triggers
No record, schedule or webhook trigger. It runs when called from Opportunity discovery's Lead inbox (Ingest from email) with runAutomation('defense-lead-extract', input). callable.from_views is on for everyone; each run acts as the viewer.

## What it does
1. Reads the input: text (the email body, first 60,000 characters), subject and from (optional).
2. Under 20 characters of text: returns ok false, "Paste the email (or pick a logged one) first."
3. Step "Ask Claude": ai() with a JSON schema (is_opportunity, name, agency, solicitation_number, due_date, summary, url, contact_name, contact_email), claude-sonnet-5-5 at effort low, max 1,500 tokens.
4. No answer: ok false, "Claude gave no answer". An AI error fails the run.
5. Cleans the answer (due date only as YYYY-MM-DD, url only http or https, lengths capped) and returns ok true with lead.

## Reads and writes
- Reads: nothing in the CRM; only the input (the view reads a logged email under the viewer's own access).
- Writes: nothing. The view shows the fields for the rep to check, then creates the lead (source Email, the email text as Original text).
- Scopes: ai
- Connections and outside services: the default AI connection, api.anthropic.com.

## Edge cases
- is_opportunity false (a newsletter, a meeting note): the view says so and still lets the rep create the lead.
- An email with several notices gives the main one only.
- A dry run still calls Claude.
- No retries (retries 0).

## Change log
- 2026-12-01: built for Ingest from email and added to the defense package (0.4.0).
