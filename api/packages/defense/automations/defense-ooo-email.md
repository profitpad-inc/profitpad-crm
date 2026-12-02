# Defense: Out-of-office email

## Why
Base44's Travel Ops wrote the traveller's out-of-office reply from the trip. The trips object already had an Out-of-office email field filled by hand. Built 2026-12-01.

## Triggers
No record, schedule or webhook trigger. It runs when called from Travel ops' trip panel (Write with AI) with runAutomation('defense-ooo-email', input). callable.from_views is on for everyone; each run acts as the viewer.

## What it does
1. Reads the input: trip (start_date, end_date, destination, purpose), traveller (name), poc (the point of contact while away: name, email, phone), share_destination (whether the destination may be named) and notes (optional).
2. No start or end date: returns ok false, "Set the trip's start and end dates first."
3. Step "Ask Claude": ai() with a JSON schema (subject, body), claude-haiku-5-5, max 800 tokens. The system prompt keeps the destination and purpose out unless share_destination is true.
4. No body: ok false, "Claude gave no reply text". An AI error fails the run.
5. Returns ok true and email (subject, body).

## Reads and writes
- Reads: nothing in the CRM; only the input the view sends.
- Writes: nothing. The view puts the text in the trip's Out-of-office email field (saved with the panel's Save) and offers Copy; nothing is set in Gmail or Outlook.
- Scopes: ai
- Connections and outside services: the default AI connection, api.anthropic.com.

## Edge cases
- Without a point of contact, the reply says email will be answered on return.
- Travel to sensitive places: leaving share_destination off keeps the place out of the reply.
- A dry run still calls Claude.
- No retries (retries 0).

## Change log
- 2026-12-01: built for Travel ops and added to the defense package (0.4.0).
