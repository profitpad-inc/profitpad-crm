# GDPR: what the CRM does and what is left to the client

This is a working checklist, not legal advice. Have a privacy advisor confirm it fits the client's situation before relying on it. Where this page names a legal rule or a deadline, it is marked "(check with an advisor)": none of them were verified against the regulation's text or current guidance when this was written.

For health data, read [hipaa.md](hipaa.md) as well; Strict mode and the vendor list there apply here too.

## 1. What the CRM has

| Need | Where |
|---|---|
| Consent before tracking cookies | Settings > Embed domains > Tracking consent. The tracking code and landing pages set no cookie and record no page views until a visitor accepts. Default: the CRM's own banner. |
| Marketing email consent | Contacts' "Opted out of marketing email", opt-out reason and time, subscription types with a preference page, a required reason to opt someone back in, bounce suppression. |
| Right of access and portability | A contact's actions menu > Download personal data (Super Admins): a ZIP with `data.json` (the contact, records about them, page views, campaign sends, email events, lists, history) and their files. |
| Right to erasure | A contact's actions menu > Erase this person (Super Admins). Shows what goes and what stays first. See section 2. |
| Right to rectification | Edit the contact; every change is in its history. |
| Security and accountability | Roles and record access, the security log (erase and export are logged with counts only), Strict mode, the record access log. |
| Leaving ProfitPad | [offboarding.md](offboarding.md). |

## 2. Erasing a person

Erase this person wipes:

- the contact and every contact merged into it, with their change history (in Strict mode the history rows stay as the audit trail, with their values blanked);
- calls, emails, text messages, notes, tasks, form submissions, card scans, marketing event participations and object event occurrences about them, **unless another contact is on the same record** (an email to two people, a group call): those stay, only the association with the erased person goes;
- comments on what is erased, and files associated only with what is erased;
- page views (theirs and their browser's earlier anonymous ones), marketing campaign sends, email delivery, open and click events, bounce counts, automation runs and enrollments, webhook deliveries and list memberships.

It keeps companies, deals, quotes, invoices, payments and custom object records (only the association goes): they are the business's records, and invoices in particular may have to be kept for tax law (check with an advisor).

A SHA-256 hash of each of their email addresses is kept, never the address itself. If the address is imported or typed in again later, that contact is opted out of marketing email with the reason "Erased earlier". The same happens when the address comes in through a form or a booking, because anyone can type it there. Staff can opt the person back in with a reason. Whether keeping this hash is acceptable is the client's call (check with an advisor); without it, a later import could email the person again.

Not covered by the erase:

- **Backups.** Database dumps and the backup bucket keep the person until those backups expire. Set and write down how long backups are kept, and tell the person when asked.
- **Other systems.** Postmark (its own suppression list and message history), Twilio (its own copy of text messages and WhatsApp messages, call logs, call recordings and voicemails; delete recordings from the call before erasing the contact), Google or Microsoft mailboxes, calendars, n8n, and any webhook receiver keep their own copies. Remove the person there too where needed. With Signal on: the linked phone and signal-cli's volume keep their own copies.
- **Shared records** that the erase kept (see above): read them, and edit out what is only about the erased person if the request calls for it.

## 3. Tracking consent settings

Settings > Embed domains > Tracking consent:

- **Ask with the CRM's banner** (default): the tracking code and landing pages show an Accept or Decline banner. Banner text and a privacy policy link can be set.
- **My website's consent tool decides**: for a website that already has a consent tool. The website calls `window.pcrmConsent(true)` when the visitor agrees, `window.pcrmConsent(false)` when they take it back (this removes the cookie), or sets `window.pcrmConsentGranted = true` before the tracking code loads. The CRM's own landing pages still show the CRM's banner.
- **Don't ask**: only when no visitor is in the EU, the UK or anywhere with similar rules.

A "Cookie settings" link can call `window.pcrmShowConsent()` on a website, or `parent.postMessage({ pcrmConsent: 'show' }, '*')` inside a landing page.

Cookies: `pcrm_vid` (the visitor id, 13 months, only after consent) and `pcrm_consent` (the visitor's answer, 13 months). List both in the website's cookie policy.

## 4. What the client (or ProfitPad) has to do outside the CRM

- [ ] **Roles.** Decide who is the controller and who is the processor. Usually the client is the controller of their contacts' data and ProfitPad, when it hosts or manages the CRM, is a processor (check with an advisor).
- [ ] **Data processing agreement** between the client and ProfitPad when ProfitPad hosts or manages the CRM.
- [ ] **Sub-processors.** List each outside service the CRM sends data to and what it gets. [hipaa.md](hipaa.md) section 5 lists them with what each one receives: Postmark, Google Workspace, Microsoft 365, Zoom, Anthropic (card scanner and automation AI steps), Google Maps Platform (address autocomplete), Stripe, webhooks, automations calling outside services, and AI assistants connected through the MCP server. Add the server's hosting provider.
- [ ] **Where the data is.** Write down the server's region and each service's. If EU personal data leaves the EU, each transfer needs a legal basis such as Standard Contractual Clauses or the vendor's certification under the EU-US Data Privacy Framework (check with an advisor).
- [ ] **Privacy policy** on the client's website: what is collected (forms, page views, email opens and clicks), why, the lawful basis, how long it is kept, who it is shared with, and how to make a request.
- [ ] **Record of processing activities** (check with an advisor whether the client needs one).
- [ ] **Requests.** Who handles access, erasure and correction requests, how the person's identity is checked, and a log of each request and when it was answered. The usual deadline is one month (check with an advisor).
- [ ] **Breaches.** A plan for noticing, recording and reporting a breach. Reporting to the regulator is usually due within 72 hours of becoming aware (check with an advisor).
- [ ] **Retention.** How long contacts with no activity, page views and email events are kept. The CRM has no automatic retention rules for these yet.

## 5. Not built yet

- Automatic retention rules (deleting or anonymizing old page views, email events and inactive contacts).
- A log of data subject requests inside the CRM.
- A consent field type for forms that records the wording shown and when.
- Stopping public forms from overwriting existing contact data (also in HANDOFF "What's next").
