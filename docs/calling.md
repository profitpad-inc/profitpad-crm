# Phone calls

The CRM makes and takes phone calls through the install's own Twilio account, the one text messages use (`docs/sms.md`). US and Canada numbers only. Code: `api/src/calling/`, `web/src/lib/calling.tsx`, `web/src/components/CallDock.tsx`, `web/src/pages/CallingSettings.tsx`. Migration 0214.

## Setting it up

1. Settings > Text messages: the Account SID and Auth Token.
2. Settings > Calling: the main number (a number on that account with Voice; it can be the one texts use), then Save.
3. **Set up on Twilio.** It makes an API key and a TwiML app named "CRM calling" (browsers sign in with them; the key's secret is stored sealed) and points every number on the page at the CRM. Do it again after adding a number.
4. Turn on Make and take calls, then Save.

The CRM needs a public https address. It cannot call 911 or other emergency numbers, and refuses them.

## How it works

- Every call is a `calls` record from the moment it starts, on its contact (or the company with that number when no contact has it). Outcome, From, To and the Twilio IDs are read-only; the rest can be edited, notes included. A call made from another record is associated with it too.
- **Calling out:** click any phone number shown as a link, use the Call button on a record, or Call in the sidebar for any number. Each person chooses in Settings > Account > Calls: this browser, or their own phone (the CRM rings it, they press 1, then the contact is called). Contacts see the main number, or the person's own Twilio number when they have one.
- **Call icon:** on computers, US and Canada numbers have one to their right (`CallIcon.tsx`), except the CRM's own numbers: record headers and properties, form answers, and tables and lists (there only while the pointer is on the cell). The user does not want it in search results or on a call or text itself, opened in a timeline or on its own page. Not in custom views, which run apart from the CRM's own pages.
- **Calling in:** the main number does what Settings > Calling says, by business hours: ring the contact's owner and then the main group, ring a group or a person, play a phone menu, take a voicemail, forward to another number, or say something and hang up. A person's own number rings only them, at any hour. When nobody answers, voicemail.
- **Phone menus:** up to 12 keys each, a key can open another menu. After three tries without a key the menu's "No key pressed" action runs.
- **Ringing:** every open CRM tab of the person shows the call and one plays the ring. Their own phone rings too when they turn it on; they press 1 to answer, so their voicemail never takes the call. Twilio rings at most ten browsers and phones at once.
- **Voicemail and missed calls:** the people who were rung get an email (Settings > Notification emails must be on). In Strict mode the email has no name or number.
- **Recording** is off to begin with. When on, both sides are told before they talk. Recordings and voicemails stay in the Twilio account and play in the CRM through the API; the bin button beside one deletes it at Twilio.

## Safety

- The browser never tells Twilio which number to call. `POST /v1/calls/dial` checks the person, the contact and the number and saves the call; Twilio is then told that number, once, only for that person, within two minutes.
- Requests from Twilio (`/v1/twilio/voice/*`) are refused without a valid signature.
- Only someone signed in to the CRM can call: not an API key, a connected app or an automation. At most ten calls a minute each.
- Calling is off in the sandbox. In Strict mode it needs the confirmed Twilio agreement.

## When something is missed

Twilio reports the end of a call once. `check.ts` runs every minute: it asks Twilio about calls still open after three minutes, sends the missed call emails, and clears `auth.call_sessions` two days after a call ends.

## Not verified

Not yet tried with a real Twilio account. Check with a real call:
- When a group is rung and one person's own phone picks up without pressing 1, the others keep ringing (Twilio's documentation does not say).
- Browsers ring while the CRM is in a background tab. Twilio's documentation says mobile browsers do not keep calls in the background: on a phone, use Ring your phone.
