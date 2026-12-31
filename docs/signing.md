# Document signing

Send any document made from a document template for signature, with an optional form first. Quotes keep their own signing (`QuoteSigningCard`); this is for everything else (agreements, credit applications, consent forms).

## The pieces

| Object | Code | What it is |
|---|---|---|
| Signing flows | `pc_0066` | The recipe: template, optional form, review, signers, where the PDF is saved, email wording. Settings > Signing flows (Super Admins). |
| Signing requests | `pc_0067` | One document sent for signature. Associated with its contacts, companies, deals and the signed PDF (files). Emails sent for it are associated with the contact, not with the request. |
| Signing recipients | `pc_0068` | One signer on one request: their link key, status and evidence. |

Code: `api/src/signing.ts` (engine), `api/src/routes/signing.ts` (routes), `api/src/signing-mcp.ts` (MCP tools), `web/src/public/sign.ts` (the signer's page `/p/sign/#key`), `web/src/components/SigningCards.tsx` (send dialog, request page), `web/src/components/SigningFlowCard.tsx` (a flow's page), `web/src/pages/SigningFlowSettings.tsx` (settings), migration `db/migrations/0192_document_signing.sql`.

## How a request goes

1. **Send.** On a contact, company or deal, the Signing tab (between Tasks and Forms) has "Send for signature". Pick a flow, the records, a contact for each outside signer and a user for each CRM signer, and fill any staff prefill fields (each can be locked so the customer sees it but cannot change it). The request is made and each outside signer gets a personal link. "Email link" opens the record page's composer with the flow's subject and body, sent from the user's mailbox; "Copy link" is there without a mailbox.
2. **Form** (when the flow has one). The signer who fills the form opens the link and fills it. Status `awaiting_form`. The form opens with what the CRM already knows: each field the flow maps to a property (or a field tied to a contact property) is read from the record the answer would be saved to (the filler's contact, the first company, the first deal), and an email field with neither gets the address the link was sent to. Staff prefill values and earlier answers win over those. Each time the form is sent it is also kept as a form submission, associated with the form and the signer's contact (the form's Form submissions tab); fields tied to a property are not applied then, the flow's mappings write them at the end.
3. **Review** (when `review_required`). Status `awaiting_review`; the owner gets a Signing notification. On the request page: Approve, Ask for changes (the note shows on the customer's link and the form opens again, status `changes_requested`) or Decline.
4. **Fix the document.** After approval, or straight after the form without review, the template's published code is copied onto the request (`template_source`, `template_queries`, `template_page`). Later template edits never change a request that has been fixed. The values from records are kept when the first signer signs (`auth.signing_document_data`, migration 0235); later signers and the PDF use them. Status `awaiting_signatures`.
5. **Sign.** Signers with the lowest unsigned `order` sign together; higher numbers wait. Outside signers sign on their link; CRM users get a notification and sign from the request page (Sign button). Every signature keeps the name typed, the drawn signature, signing fields, IP address, browser, the consent wording accepted, when the link was first opened and a SHA-256 fingerprint of the document HTML exactly as that signer saw it. If the document changed since the page loaded, signing is refused (409 `document_changed`) and the signer is asked to reload. Any signer declining ends the request (`declined`).
6. **Complete.** When everyone has signed, the PDF is printed from the copy and the kept values, with every signature plus a certificate of completion page (each signer's evidence and the request id), saved as a file with its own SHA-256, and associated with the request and each record the flow's `save_to` names. Mapped answers are written to their properties. Status `completed`; the owner gets a notification, and every signer can download the PDF from their link. If printing fails, the request page has "Make the signed PDF" to try again.
7. **Lock.** Database triggers freeze a completed request's answers, document copy, signatures and PDF, and a signer's evidence once signed.

Links expire after the flow's `link_expiry_days` (an hourly sweep sets `expired`). "New link" on the request page replaces a signer's link; the old one stops working. Void withdraws an unfinished request.

## Reminders

- **What they are:** the outside signer whose turn it is (or who still has to fill in the form) gets their link again. A flow's Reminders section turns on email, text or both, up to three days counted from the start of their turn (3 and 7 to begin with), one before the link expires (2 days), and the wording. Flows made in Settings start with email on; flows from before reminders, and ones made through the API or MCP without `reminders`, have them off. A request keeps the settings it was sent with.
- **When a turn starts:** when the request was sent, when staff asked for changes, or when the document was fixed and everyone with a lower order had signed. Signing, declining, voiding, archiving and expiry end it.
- **How they go out:** a worker looks every five minutes (`sendDueReminders` in `api/src/signing-reminders.ts`; settings, times and words in `signing-reminder-rules.ts`) and sends only from 9:00 to 18:00 in the CRM's nightly calculation time zone (`meta.calc_schedule`). Emails go from the own mailbox of the request's owner and are associated with the contact. Texts go through the same `sendText` as the Texts tab, only to a contact with Agreed to text messages set to Yes, with the business name in front and how to opt out at the end. At most one automatic reminder a day for each signer and channel, and one over two days late is left out.
- **Paused:** automatic ones by text are skipped while the contact is marked as May want texts to stop ([sms.md](sms.md)); emails still go.
- **By hand:** Remind on the request page, for whoever may change the request, from their own mailbox or by text (the same consent rule), at most once in two minutes for each channel.
- **What was sent:** one row per reminder and channel in `auth.signing_reminders` (migration 0220), claimed before it is sent so nobody is reminded twice. The request page shows the latest one, and why one did not go out.
- The sandbox sends no automatic reminders. Links in texts need an A2P campaign that allows them ([sms.md](sms.md)).

## Where it shows

- **Signing requests are activities** on the contacts, companies and deals they are saved to: in the Activity tab and in their own Signing requests tab, which sends new ones. An entry opens the request's page, which has no Activity tab of its own; Email link there writes the email over the preview and saves it on the request's contact (else its company or deal).
- **A signing flow's page** (Settings > Signing flows, or the signing flows list) leads with a Signing flow tab: On or Off, how many requests it has sent by status, a flowchart of what happens when it is sent (drawn with the automations' `AutomationFlow`), the form and its fields, the template, the signers in order, the answers written to properties, the email and consent wording, and the latest requests (`GET /v1/signing/flows/:id/overview`, `web/src/components/SigningFlowCard.tsx`). Edit opens the flow in Settings.

## The three usual shapes

| Shape | Form | Review | Signers | Saved on |
|---|---|---|---|---|
| Review the answers, then the customer signs | yes | on | customer | contact |
| Customer signs straight away, we countersign | yes | off | customer (order 1), a CRM user (order 2) | company |
| Staff start it from a deal, the customer completes and signs | yes, with prefill fields mapped to deal properties | off | customer | deal, company and contact |

A flow without a form is plain "send this document for signature".

## Writing the template

Make a document template for the object **Signing requests** (Settings > Document templates, or the MCP's `create_document_template` with `object: "signing_requests"`), publish it, and pick it on the flow. Besides the usual data (`record`, `company`, `contact`, `associated`, `org`, `today`), it gets:

- `answers`: the form answers by field name (`answers.legal_name`)
- `signers`: each signer by role key, with `label`, `kind` (external or internal), `order`, `name`, `email`, `status`, `signed` (true or false), `signature` (the drawn signature as an image data URL, once signed), `signed_at` and `fields` (their signing fields by key)
- `signer_list`: the same signers in signing order. Show signatures with `signers` or `signer_list`, not with a query: query results are kept from the first signature

```liquid
<h1>Credit application</h1>
<p>Business: {{ answers.legal_name }}<br>Requested limit: {{ answers.credit_limit }}</p>

<h2>Signatures</h2>
{% for s in signer_list %}
  <div style="margin-top:24px">
    {% if s.signed %}
      <img src="{{ s.signature }}" alt="Signature" style="height:60px">
      <div>{{ s.name }}, {{ s.label }}, signed {{ s.signed_at | date: "%Y-%m-%d" }}</div>
    {% else %}
      <div style="border-bottom:1px solid #000;height:60px;width:280px"></div>
      <div>{{ s.label }}</div>
    {% endif %}
  </div>
{% endfor %}

{% if signers.customer.fields.title %}<p>Title: {{ signers.customer.fields.title }}</p>{% endif %}
```

The document is drawn in a sandboxed frame: no scripts run.

## API

Public (the signer's key, no sign in, rate limited): `GET /v1/public/sign/:key`, `POST .../answers`, `.../sign`, `.../decline`, `.../phone`, `GET .../pdf`.

Staff: `GET|POST /v1/signing/flows`, `GET|PUT /v1/signing/flows/:id`, `GET /v1/signing/flows/:id/overview`, `GET /v1/signing/flows/:id/prepare?object&record_id`, `POST /v1/signing/requests`, `GET /v1/signing/requests?object&record_id`, `GET /v1/signing/requests/:id`, `GET .../document`, `POST .../approve`, `.../request-changes`, `.../decline`, `.../void`, `.../sign`, `.../signers/:signer/new-link`, `.../signers/:signer/remind` ({email, text}), `.../finish`, `GET .../reminders`.

MCP: `list_signing_flows`, `create_signing_flow`, `update_signing_flow`, `prepare_signing_request`, `send_signing_request` (returns the links, never emails), `get_signing_request`, `void_signing_request`.

## Not verified

The evidence follows the usual electronic signature pattern (intent, consent to sign electronically, an audit trail, a tamper-evident fingerprint). Whether that is enough for a given document type and place has not been checked. Have a lawyer review the consent wording, and any document with special rules (personal guarantees, real estate) before customers rely on it.
