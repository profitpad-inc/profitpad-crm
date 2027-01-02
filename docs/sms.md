# Text messages (SMS)

The CRM sends and receives text messages through the install's own Twilio account. It covers one-to-one texts with a contact and transactional texts sent by automations, to US and Canada numbers only. Marketing texts are not part of it.

## How it works

- Every text is a `sms_messages` record (`pc_0069`, migration 0207) associated with its contact. Its content and status are read-only; only the texting API (`api/src/sms/`) writes them.
- **On other records:** companies, deals, tickets and services have an Texts tab too, and an admin can turn text messages on for a custom object (Settings > Objects > Edit object, off to begin with). It shows one associated contact's conversation, with a switcher under the message box: the contact with the newest text first, then those without texts, newest created first. The number on the tab is the first contact's. The conversation that is open stays open when another contact's text comes in. Texts are still associated only with contacts, so they do not show on these records' Activity tab.
- **In custom views:** `<RecordTabs object id tabs="sms" />` puts the same conversation in a view, for example in a contact's side panel (view guide, topic ui_kit; `web/src/components/ViewRecordTabs.tsx`).
- **A company's own number:** only contacts are texted. When no contact has the company's phone number, its Texts tab offers to add a contact with it.
- **Several contacts with one number:** they share one conversation, so every text with that number shows on the Texts tab of each. The conversation names the others. Each text is still saved on one contact, whose Activity tab has it: the one it was sent to, and for an incoming text the one last texted at that number, or the oldest contact when none was. Someone who may not see one of the contacts does not see the texts saved on them. STOP opts all of them out.
- **Sending:** from the Texts tab on a contact or one of those records, or from an automation. Up to 1,600 characters.
- **Sending pictures:** from the Texts tab only (the picture button, paste or drag), up to 10 and 5 MB in one text, as JPEG, PNG or GIF. The browser makes large photos smaller and turns other kinds into JPEG first. Each one is saved as a file associated with the contact. Twilio reads it from a signed link that works for an hour (five minutes for files with PHI), so the CRM needs a public https address. Automations cannot send pictures.
- **PDFs:** added with the same button, paste or drag, up to 25 MB each. A PDF goes out as a link under the words, not as an attachment: Twilio says some US and Canadian networks do not take PDFs by MMS. The link is the file's public link, turned on when the text is sent, so anyone with it can open the PDF until the public link is turned off (`DELETE /v1/files/:id/public`) or the file is archived. A PDF marked as PHI is refused. It needs a CRM with a public https address. If your A2P campaign says its messages have no links, change that in Twilio first.
- **Scheduled texts:** the clock in the message box picks a time, from a minute to a year ahead (at most 50 waiting per contact). The text waits under the conversation, where it can be edited, canceled or sent now. It goes out within about 10 seconds of its time, as the person who scheduled it or changed it last, with the access they have then: a contact who opted out, a number taken off the contact or a deactivated sender stops it, and the reason shows in its place. One that is over an hour late (the CRM was off) is not sent. A reply does not cancel it. It becomes a text message record only when it is sent. Someone whose role sees only their own texts sees only their own scheduled ones. On contacts that share a number it shows only on the contact it was written to. Automations and API keys without a user cannot schedule. Queue: `auth.scheduled_texts` (migration 0218, `api/src/sms/scheduled.ts`).
- **Survey links:** the survey button in the message box (there when the CRM has a published NPS or CSAT form) puts the contact's own link in the text. On another record's Texts tab the survey is about that record. It asks first when the contact answered that type of survey inside the form's re-survey window. `{{ survey.<form page address>.url }}` (`{{ survey["nps-2026"].url }}` with hyphens) is filled in when a text is sent or scheduled, also in ones from automations. If your A2P campaign says its messages have no links, change that in Twilio first.
- **Signing reminders:** a signing flow can text its reminders ([signing.md](signing.md), Reminders).
- **Voice notes:** the microphone in the message box (shown while it is empty) records up to two minutes. The browser turns the recording into an MP3 (`web/src/lib/voice-note.ts`, 32 kbps, so it stays under Twilio's 500 KB for sound), and it goes out like a picture. An incoming sound plays in the conversation when the browser can play it; others (an iPhone's AMR) open as a file.
- **GIFs:** sent as GIF files with the picture button, paste or drag. They are never made smaller, so one over 5 MB is refused. There is no GIF search: GIPHY needs its own approved key and does not allow storing copies, and Tenor takes no new API clients (checked 2026-12-22).
- **Receiving:** Twilio calls the CRM when a text comes in. The CRM checks Twilio's signature with the auth token and saves the text on the contact with that number. A text from a number no contact has is still saved, in the Text messages table, without a contact.
- **Voice notes that come in:** phones send AMR or 3GPP, which browsers do not play, so they are turned into MP3 on the server with ffmpeg as they are opened (`api/src/audio-convert.ts`; without it the original is given to download).
- **Videos that come in:** show in the conversation with a play button, and play over the whole screen. Phones and carriers send 3GPP or QuickTime, which not every browser plays, so they are turned into MP4 on the server with ffmpeg as they are opened (`api/src/video-convert.ts`; without it the original is given to download). Black bars a carrier put beside or above the picture are cropped off. Videos cannot be sent from the CRM.
- **Attachments that come in are saved:** each one becomes a file associated with the text's contact, usually within seconds (`api/src/sms/save-media.ts`), because Twilio deletes its copies after 13 months, or sooner when the account says so. It is saved the way it is shown: 3GPP as MP4, HEIC as JPEG. Ones from before, and any that failed, are found and saved every five minutes. Attachments on a text without a contact stay at Twilio only, as do ones over 20 MB. In Strict mode the files are marked as PHI, so only people who may open PHI files see them in the conversation. Archiving or deleting the file takes it out of the conversation too.
- **GIFs that go out:** one over 590 KB is made smaller first, since carriers squash a picture message over about 600 KB themselves (`POST /v1/sms/gif`, `shrinkGif` in `api/src/image-convert.ts`): at most 480 px, 96 colours and about 7 to 12 frames a second, then as large as fits. The preview shows the result. Up to 20 MB; one that cannot be shrunk goes as it is when it is under 5 MB.
- **Pictures that come in:** HEIC and WebP are shown as JPEG, converted on the server with ImageMagick as they are opened (`api/src/image-convert.ts`; without it the original is given instead). Carriers shrink pictures, GIFs most of all, and can drop a GIF's repeat setting: the CRM puts that back and draws small pictures larger, but lost detail is lost.
- **Status:** queued, sent, delivered or failed, as Twilio reports it. When a report is missed (the CRM was restarting), the CRM asks Twilio: every two minutes for recent texts, and for the last three days when it starts (`api/src/sms/status-check.ts`). A failed text keeps the reason.
- **Agreeing to texts on forms:** every form that asks for a phone number shows an optional consent box after it, off to begin with, with the disclosures US carriers ask for. Set your business name and the links in Settings > Text messages. Ticking it with a number sets "Agreed to text messages" on the contact, and the form submission keeps the exact words, the page, the time and the IP address. Custom form HTML may place the box itself (a checkbox named `sms_consent`); otherwise it is put before the submit button. It is a record: contacts without it can still be texted by hand. No confirmation text is sent. A second, separate box asks visitors to agree to the terms and privacy policy, with the links to them, once a link is set, and the form cannot be sent without it. Each form can require agreeing to texts too (form builder > Consent); it is not required to begin with. Requiring consent to texts may cost you Twilio's US registration.
- **Meeting reminders:** a booking page can text the visitor up to three times before the meeting (Reminders to the visitor on the page). One of its forms must require the contact's phone number, always shown, and have Require agreeing to texts on; without that the page cannot be published with text reminders. They go to the number given with the booking, only when it is a US or Canadian one, and are saved as texts on the contact. A meeting that moves gets new ones, and a cancelled one gets none. The queue is `auth.booking_texts` (migration 0213, `api/src/calendar/booking-texts.ts`), checked every 30 seconds; each row keeps why a reminder was not sent. A reminder is handed to Twilio at most once. The sandbox sends none.
- **Past texts:** `POST /v1/sms/history` with an admin key saves texts that were already sent or received elsewhere, up to 200 at a time: `{"messages": [{"contact_id", "direction", "body", "sent_at", "status", "contact_number", "error"}]}`. Nothing is sent and Twilio is not called, so it works before texting is set up. An outbound text is delivered (the default) or failed, an inbound one received. `contact_number` picks one of the contact's numbers (the first that can be texted when left out). The sample data script uses it.
- **Opting out:** a contact who replies STOP gets "Opted out of text messages" set to Yes, and the CRM refuses to text them. It can also be set by hand.
- **How to opt out, in the first text:** the first text to a number ends with "Reply STOP to opt out." on a line of its own, which Twilio's messaging policy asks for. It is added when the text is sent, by hand, scheduled or from an automation, unless the words already say it. The message box says so beforehand, and the line counts toward the 1,600 characters. A text that failed does not count as the first; a new number to text from starts over.
- **Asking to stop in other words:** a reply in English such as "please stop texting me" or "take me off your list" sets "May want texts to stop" on every contact with the number (migration 0225, `api/src/sms/opt-out.ts`), and the Texts tab asks someone who may edit the contact to pick Opt out or Keep texting (`POST /v1/contacts/:id/sms/stop-asked`). Until then nothing goes out by itself: texts from automations are refused (error code `sms_paused`), meeting and signing reminders by text are skipped, and a scheduled text that comes due stays under the conversation as not sent, with Send now. Those are not sent later by themselves. Texts sent by hand, Remind on a signing request, and texts sent with an API key still go out. Nobody is notified: filter contacts on the property to find them. The wording is matched by rules, so it can miss some or mark one by mistake.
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

## WhatsApp and Signal

Contacts can also be messaged on WhatsApp and Signal, in the same conversation as their texts. Why it was built this way, and what is left out: [plans/whatsapp-signal.md](plans/whatsapp-signal.md).

- Every message is a `sms_messages` record with a **Channel** (migration 0264). It is empty on texts from before, which are SMS. Attachments, roles, live updates, shared numbers and erasing a contact work as for texts. Roles need no change: access to text messages covers all three.
- **Where:** the Texts tab. A small heading names the channel where it changes, WhatsApp bubbles are green and Signal ones blue. The Activity tab names the channel as well.
- **Send by:** with more than one channel set up, a small picker over the message box, on one line with the number when the contact has more than one. It starts on the contact's Preferred message channel, else the one they wrote on last, else the one last used to write to them, else SMS. It stays put while something is typed, also when they write on another one. A channel they opted out of, or have no number for, cannot be picked.
- **New people:** as with SMS, a message from someone who is not a contact is kept without one, in the Text messages table.
- **Opting out** is per channel: STOP on WhatsApp sets "Opted out of WhatsApp messages" and leaves SMS alone. Asking to stop in other words asks a person, and Opt out then counts for all three.
- **Automations** that start from an incoming text message now start for WhatsApp and Signal messages too. Filter on Channel to keep one to SMS. They cannot send there: `sendText` is SMS only, and the contact page's own route refuses automations and API keys.
- **Attachments that come in** are saved as files, and WhatsApp's Ogg and Signal's AAC voice notes are turned into MP3.
- **Strict mode** and the sandbox: both are off there.

### WhatsApp

Through the Twilio account texting uses, with a number of its own.

- **The 24 hours:** WhatsApp takes free words only for 24 hours after the contact's last message there. Outside them the message box becomes a list of the approved templates, with a box for each `{{1}}`. A scheduled message must fall inside the 24 hours.
- **Templates** are made in Twilio (Content Template Builder) and approved by Meta. Only approved ones made of words show; ones with a picture, or with something to fill in outside the body, are left out. The list is kept for a minute.
- **One attachment per message:** the message box splits several into messages that follow each other. JPEG, PNG, MP3 and PDF; no GIFs. A PDF goes as a file, at most 16 MB, not as a public link.
- **Numbers** of any country.
- Status and Read come from the same calls as for texts.

Setting it up:

1. Create a Meta business portfolio with the exact legal name and get it verified first: new ones are the most likely to be restricted. Then buy a new number in Twilio, and register it as a WhatsApp sender in the Twilio Console. Do not use a number that is on the WhatsApp app. Each client needs a portfolio and a Twilio account or subaccount of their own.
2. Settings > Text messages > WhatsApp: save the number, click Set up on Twilio, and turn it on. The button puts the CRM's address on the sender and keeps its fallback address.
3. Create a template in Twilio and wait for approval.
4. Send the number a WhatsApp message from your own phone, then answer it from the contact.

#### Keeping the number in good standing

Meta restricts numbers and whole business accounts whose messages people block or report. What the CRM does about it (migration 0267), and why:

- **Who may be written to first:** a template goes only to someone who agreed. Nothing is asked about a contact who ever wrote on WhatsApp. Agreeing is recorded on the contact (Agreed to WhatsApp messages, when and how):
  - **Forms and booking pages:** while WhatsApp is on and the business name is set (Settings > Text messages), the phone question says that giving the number means they may be messaged on WhatsApp. Whoever sends the form with a number agreed. Without a business name nothing is said or recorded, since Meta wants the business named.
  - **Met in person:** the first template asks the sender to tick that the contact agreed. Once.
- **By people only:** automations and API keys cannot send on WhatsApp. The one exception is meeting reminders, for visitors who ticked WhatsApp while booking. The booking page needs text reminders and an approved Utility template with `{{1}}` for the meeting and `{{2}}` for its time ("Reminders on WhatsApp" in its settings). When WhatsApp cannot take a reminder, it goes by text if they agreed to texts.
- **Marketing templates** are marked, with a warning when one does not say how to opt out, and are refused for US numbers, where Meta does not deliver them.
- **Pause:** `whatsapp-health.ts` asks Twilio about the number every hour. Offline, a low quality rating, or a message refused with error 63051 or 63112 (locked, disabled) pauses templates and WhatsApp reminders, and emails the Super Admins (when notification emails are set up). Answers within the 24 hours still go. Offline and low quality end by themselves, a lock when an admin presses Check again.
- **Unused number:** after 21 days without a message the Super Admins get an email, since Twilio says Meta can lock a number after 30.
- **Usernames:** someone can hide their number. Twilio then gives an ID like `CA.Abc123`. It is saved on the contact (WhatsApp ID) the first time it comes along with their number, so they are still recognised later, and they can be answered with it. A message from an unknown ID waits without a contact until someone writes the ID on one.
- Not for defense clients: Twilio's list of businesses it allows on WhatsApp leaves out defense and weapons. Nor for health information: Strict mode has it off.

Not checked against the real Twilio or Meta: the quality ratings besides HIGH, and sending to a WhatsApp ID.

### Signal

Signal has no official connection for businesses. The CRM uses [signal-cli](https://github.com/AsamK/signal-cli), an unofficial app, linked to a phone's Signal account the way Signal Desktop is.

- **By hand only.** Signal's terms forbid automatic and bulk messages, so automations, scheduled messages and API keys are refused (error code `signal_by_hand`).
- **It can break.** Signal may stop taking an old signal-cli after about two months, or block the number. Use a number you do not need for anything else.
- **Hidden numbers:** someone who hides their phone number shows as a Signal ID (letters and digits). When they had messages with a contact before, theirs go there too. Otherwise the message is kept without a contact: copy the ID from its From field into the contact's Signal ID, and every message with that ID that is on no contact yet goes there at once (migration 0265), as do later ones.
- **Sent from the phone:** messages sent in Signal on the linked phone show in the conversation too. So does everything else that account does with one person at a time. Never link a personal account.
- **Not kept:** groups, reactions, edits and deletions. For view-once and disappearing messages the CRM says that one came, not what it said.
- **Erasing a contact** does not reach the phone or signal-cli's own volume, which keeps attachments that came in.

Setting it up (needs access to the server):

1. In the install's `.env` add these lines, then run `docker compose up -d`:
   ```
   COMPOSE_PROFILES=signal
   PCRM_SIGNAL_URL=http://signal:8080
   ```
2. In Settings > Text messages > Signal, connect a number in one of two ways:
   - **Link a phone** that has the number on Signal. On the phone, open Signal > Settings > Linked devices and scan the code within three minutes. The code must be on another screen than that phone's: Signal only takes one its camera sees.
   - **Register a number**, without a phone (`api/src/sms/signal-register.ts`). Signal texts or calls the number with a code, and may ask for a captcha first. The page suggests the number texts go out from, and when a number's texts come to the CRM it finds the code there by itself (`GET /v1/sms/channels/signal/code`). The result of the captcha has to be copied by hand: it is Signal's own page. On an iPhone the page opens in Chrome, because Safari does not offer to copy its link (the user, 2027-01-02). The CRM is then the number's only device: when signal-cli breaks, the messages cannot be read anywhere else. Registering stops Signal on a phone that had the number.
3. Turn it on, and send that number a message from another phone.

**Disconnecting** (Unlink, or Disconnect for a registered number) makes signal-cli delete the account's keys and what it stored. A registered number needs a new code to come back.

**Backups** do not hold signal-cli's volume: old keys put back later would no longer match what contacts have. When it is lost, link the phone again or register the number again. Contacts may then see that the safety number changed.

**Keeping signal-cli new enough.** Signal's servers refuse old versions (error 499), so this happens without anyone (migration 0268):

1. **In this repository:** `.github/workflows/signal-cli.yml` looks every day for a release at least three days old, starts it, checks that it answers as the CRM needs and gets a code to link a phone from Signal, and then writes the version to `deploy/install/signal.txt` on `main`. When it does not work nothing changes, and an issue says so. It does not send a real message. Nobody reviews the new version: to hold one back, write the older number in `signal.txt` and turn the workflow off.
2. **In each CRM with Signal on:** once a day `signal-version.ts` compares the version that runs with `signal.txt`. When that is newer it leaves a note for the service that installs updates (`install.sh`, `setup_updates`), which downloads it and restarts signal-cli alone. The CRM keeps running, and this does not need weekly maintenance or a release. Signal keeps what comes in meanwhile.
3. **When Signal refuses a message anyway:** the CRM does step 2 at once, and the Super Admins get an email.

The service learns this the first time the CRM is updated to a release that has it. With `PCRM_REMOTE_UPDATE=off` only CRM updates bring a newer one. `PCRM_SIGNAL_VERSION` in `.env` holds signal-cli at one version until the line is removed.

signal-cli has no sign-in: never publish its port.

## In the sandbox

- sandbox.profitpad.com texts from its own number on the live CRM's Twilio account. `deploy/sandbox/setup.sh keys` copies the Account SID and Auth Token on the server; the number (`PCRM_SANDBOX_TWILIO_FROM`) and its Messaging Service SID (`PCRM_SANDBOX_TWILIO_SERVICE`) are set by hand in the sandbox's `.env` and kept. The API writes them all into its database at every start (`applySandboxSettings`). They cannot be changed there, and Settings > Text messages shows the SIDs only as `AC...1234` and `MG...1234` (`sidOut` in `api/src/sms/settings.ts`).
- `sandboxText` in `api/src/sandbox-mode.ts` puts "From someone trying the ProfitPad CRM demo:" on a line of its own above every text (the record keeps the words as typed), refuses links, attachments, over 300 characters and anything not sent by hand, and allows 3 texts a day to one number, 5 from one person and 50 in all (`PCRM_SANDBOX_SMS_PER_USER_DAY`, `PCRM_SANDBOX_SMS_PER_DAY`). The message box still shows the picture and voice note buttons; clicking one says it works in the regular CRM, not in the sandbox (`SmsThread.tsx`).
- Automations cannot text there: saving, publishing or turning on one that uses `sendText()` or `sms_messages:create` is refused (`api/src/automations/demo-rules.ts`), and so is the send itself, also through the contact page's API route.
- For replies to show in the sandbox, the number's incoming message webhook in Twilio must be `https://sandbox.profitpad.com/v1/twilio/inbound`. Never give the sandbox the live CRM's number: a number has one webhook.
