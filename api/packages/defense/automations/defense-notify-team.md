# Defense: Notify team

## Why
Two Base44 features send something to teammates: the Pipeline's Red Star alert (notify people that a deal is stuck) and "share to team" on the dashboard and on proposals. The CRM's notification emails reach CRM users only, which is what both need. Built 2026-12-01.

## Triggers
No record, schedule or webhook trigger. It runs only when called from a view with runAutomation('defense-notify-team', input): the Pipeline's Red Star alert, Command dashboard's Share, and RFP generator's Share. callable.from_views is on for everyone; each run acts as the viewer.

## What it does
1. Reads the input: users (CRM user ids, 10 characters 0-9 and a-f; anything else is dropped; at most 50), subject (up to 200 characters), message (up to 8,000 characters, the subject when empty), link (a CRM path starting with / or an https address, else none) and link_label (up to 60 characters, default "Open in the CRM").
2. No valid user: returns ok false, "Choose at least one person to notify." No subject: ok false, "The notification needs a subject."
3. Step "Notify team": notify() queues one notification email per user through the CRM's notification emails (the same as mentions and task emails), with the link as a button.
4. Dry run: nothing is queued, returns ok true, sent 0, dry_run true.
5. Returns ok true and sent (how many were queued).

## Reads and writes
- Reads: nothing in the CRM.
- Writes: notification emails (auth.notification_emails) to the chosen users. No records change; the view creates the escalation and tasks itself.
- Scopes: notify_users
- Connections and outside services: the CRM's own outgoing email (Settings > Email); nothing else.

## Edge cases
- Users who are deactivated, or have notification emails turned off, are skipped by notify() itself.
- The message is plain text; it is not checked for what it says, so the view writes it.
- Outside addresses can never be reached through this automation.
- No retries (retries 0).

## Change log
- 2026-12-01: built for Red Star alerts and Share, added to the defense package (0.4.0).
