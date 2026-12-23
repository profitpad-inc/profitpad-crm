# Text messages (SMS)

The CRM sends and receives text messages through the install's own Twilio account. It covers one-to-one texts with a contact and transactional texts sent by automations, to US and Canada numbers only. Marketing texts are not part of it.

## How it works

- Every text is a `sms_messages` record (`pc_0069`, migration 0207) associated with its contact. Its content and status are read-only; only the texting API (`api/src/sms/`) writes them.
- **On other records:** companies, deals, tickets and services have an SMS tab too, and an admin can turn text messages on for a custom object (Settings > Objects > Edit object, off to begin with). It shows one associated contact's conversation, with a switcher under the message box: the contact with the newest text first, then those without texts, newest created first. The number on the tab is the first contact's. The conversation that is open stays open when another contact's text comes in. Texts are still associated only with contacts, so they do not show on these records' Activity tab.
- **A company's own number:** only contacts are texted. When no contact has the company's phone number, its SMS tab offers to add a contact with it.
- **Several contacts with one number:** they share one conversation, so every text with that number shows on the SMS tab of each. The conversation names the others. Each text is still saved on one contact, whose Activity tab has it: the one it was sent to, and for an incoming text the one last texted at that number, or the oldest contact when none was. Someone who may not see one of the contacts does not see the texts saved on them. STOP opts all of them out.
- **Sending:** from the SMS tab on a contact or one of those records, or from an automation. Up to 1,600 characters.
- **Sending pictures:** from the SMS tab only (the picture button, paste or drag), up to 10 and 5 MB in one text, as JPEG, PNG or GIF. The browser makes large photos smaller and turns other kinds into JPEG first. Each one is saved as a file associated with the contact. Twilio reads it from a signed link that works for an hour (five minutes for files with PHI), so the CRM needs a public https address. Automations cannot send pictures.
- **Voice notes:** the microphone in the message box (shown while it is empty) records up to two minutes. The browser turns the recording into an MP3 (`web/src/lib/voice-note.ts`, 32 kbps, so it stays under Twilio's 500 KB for sound), and it goes out like a picture. An incoming sound plays in the conversation when the browser can play it; others (an iPhone's AMR) open as a file.
- **GIFs:** sent as GIF files with the picture button, paste or drag. They are never made smaller, so one over 5 MB is refused. There is no GIF search: GIPHY needs its own approved key and does not allow storing copies, and Tenor takes no new API clients (checked 2026-12-22).
- **Receiving:** Twilio calls the CRM when a text comes in. The CRM checks Twilio's signature with the auth token and saves the text on the contact with that number. A text from a number no contact has is still saved, in the Text messages table, without a contact.
- **Voice notes that come in:** phones send AMR or 3GPP, which browsers do not play, so they are turned into MP3 on the server with ffmpeg as they are opened (`api/src/audio-convert.ts`; without it the original is given to download).
- **GIFs that go out:** one over 590 KB is made smaller first, since carriers squash a picture message over about 600 KB themselves (`POST /v1/sms/gif`, `shrinkGif` in `api/src/image-convert.ts`): at most 480 px, 96 colours and about 7 to 12 frames a second, then as large as fits. The preview shows the result. Up to 20 MB; one that cannot be shrunk goes as it is when it is under 5 MB.
- **Pictures that come in:** HEIC and WebP are shown as JPEG, converted on the server with ImageMagick as they are opened (`api/src/image-convert.ts`; without it the original is given instead). Carriers shrink pictures, GIFs most of all, and can drop a GIF's repeat setting: the CRM puts that back and draws small pictures larger, but lost detail is lost.
- **Status:** queued, sent, delivered or failed, as Twilio reports it. When a report is missed (the CRM was restarting), the CRM asks Twilio: every two minutes for recent texts, and for the last three days when it starts (`api/src/sms/status-check.ts`). A failed text keeps the reason.
- **Agreeing to texts on forms:** every form that asks for a phone number shows an optional consent box after it, off to begin with, with the disclosures US carriers ask for. Set your business name and the links in Settings > Text messages. Ticking it with a number sets "Agreed to text messages" on the contact, and the form submission keeps the exact words, the page, the time and the IP address. Custom form HTML may place the box itself (a checkbox named `sms_consent`); otherwise it is put before the submit button. It is a record: contacts without it can still be texted by hand. No confirmation text is sent. A second, separate box asks visitors to agree to the terms and privacy policy, with the links to them, once a link is set, and the form cannot be sent without it. Each form can require agreeing to texts too (form builder > Consent); it is not required to begin with. Requiring consent to texts may cost you Twilio's US registration.
- **Opting out:** a contact who replies STOP gets "Opted out of text messages" set to Yes, and the CRM refuses to text them. It can also be set by hand.
- **Roles:** the migration gives each role the same access to text messages as it has to emails. Change it in Settings > Roles.
- **Erasing a contact** wipes their text messages in the CRM, unless another contact is on the same one. Twilio keeps its own copy: delete it there too.
- **Strict mode:** an admin must confirm an agreement with Twilio in Settings > Security before anything is sent to it (see [hipaa.md](hipaa.md)).

## Setting it up

You need a paid Twilio account with a phone number that can send texts. To text US numbers from a regular 10-digit US number, Twilio also requires A2P 10DLC registration ([Twilio's guide](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/quickstart)); a trial account cannot register.

1. In the Twilio Console, copy the Account SID and the Auth Token.
2. In the CRM, open Settings > Text messages (needs the Integrations permission). Enter the Account SID, the Auth Token and the phone number. If the number is in a Messaging Service, enter the service's SID as well. The token is stored encrypted and never shown again, only its last four characters.
3. Point the number's incoming texts at the CRM with the button on that page. It replaces whatever address the number has now. If the Messaging Service has its own incoming webhook, set the address shown on the page there instead.
4. Turn text messages on, send yourself a text from a contact, and reply to it.

The Setup checklist at the top of the page checks each of these off. It asks Twilio whether incoming texts reach the CRM, and whether the Messaging Service's US registration is approved (only needed for US numbers; it needs the Messaging Service SID). It goes away once everything but the US registration is done, unless Twilio is still reviewing that or refused it.

The CRM must be reachable from the internet at its public address for replies and delivery updates to arrive.

If the Auth Token is changed in Twilio, replace it in Settings > Text messages: sending, replies and delivery updates stop working until it is.

## In the sandbox

- sandbox.profitpad.com texts from its own number on the live CRM's Twilio account. `deploy/sandbox/setup.sh keys` copies the Account SID and Auth Token on the server; the number (`PCRM_SANDBOX_TWILIO_FROM`) and its Messaging Service SID (`PCRM_SANDBOX_TWILIO_SERVICE`) are set by hand in the sandbox's `.env` and kept. The API writes them all into its database at every start (`applySandboxSettings`). They cannot be changed there, and Settings > Text messages shows the SIDs only as `AC...1234` and `MG...1234` (`sidOut` in `api/src/sms/settings.ts`).
- `sandboxText` in `api/src/sandbox-mode.ts` puts "From someone trying the ProfitPad CRM demo:" in front of every text (the record keeps the words as typed), refuses links, attachments, over 300 characters and anything not sent by hand, and allows 3 texts a day to one number, 5 from one person and 50 in all (`PCRM_SANDBOX_SMS_PER_USER_DAY`, `PCRM_SANDBOX_SMS_PER_DAY`).
- Automations cannot text there: saving, publishing or turning on one that uses `sendText()` or `sms_messages:create` is refused (`api/src/automations/demo-rules.ts`), and so is the send itself, also through the contact page's API route.
- For replies to show in the sandbox, the number's incoming message webhook in Twilio must be `https://sandbox.profitpad.com/v1/twilio/inbound`. Never give the sandbox the live CRM's number: a number has one webhook.
