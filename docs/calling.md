# Phone calls

The CRM makes and takes phone calls through the install's own Twilio account, the one text messages use (`docs/sms.md`). US and Canada numbers only. Code: `api/src/calling/`, `web/src/lib/calling.tsx`, `web/src/components/CallDock.tsx`, `web/src/pages/CallingSettings.tsx`. Migration 0214.

## Setting it up

1. Settings > Text messages: the Account SID and Auth Token.
2. Settings > Calling: the main number (a number on that account with Voice; it can be the one texts use), then Save.
3. **Set up on Twilio.** It makes an API key and a TwiML app named "CRM calling" (browsers sign in with them; the key's secret is stored sealed) and points every number on the page at the CRM. Once done, the row says Set up; after adding a number the button becomes Connect the new number.
4. Turn on Make and take calls, then Save.

The CRM needs a public https address. It cannot call 911 or other emergency numbers, and refuses them.

## How it works

- Every call is a `calls` record from the moment it starts, on its contact (or the company with that number when no contact has it). From, To and the Twilio IDs are read-only; the rest can be edited, notes included. Outcome and Status are changed right in the opened call (migration 0226), and an outcome someone picked is not written over by the voicemail check. A call made from another record is associated with it too.
- **Calling out:** click any phone number shown as a link, use the Call button on a record, or Call in the sidebar for any number. A click opens the call box in the corner (`ReadyCard` in `CallDock.tsx`), and its Call button dials; a number typed into the sidebar's keypad is dialled from there. Each person chooses in Settings > Account > Calls: this browser, or their own phone (the CRM rings it, they press 1, then the contact is called). Contacts see the main number, or the person's own Twilio number when they have one.
- **Call icon:** on computers, US and Canada numbers have one to their right (`CallIcon.tsx`), except the CRM's own numbers: record headers and properties, form answers, and tables and lists (there only while the pointer is on the cell). The user does not want it in search results or on a call or text itself, opened in a timeline or on its own page. Not in custom views, which run apart from the CRM's own pages.
- **Calling in:** the main number does what Settings > Calling says, by business hours: ring the contact's owner and then the main group, ring a group or a person, play a phone menu, take a voicemail, forward to another number, or say something and hang up. A person's own number rings only them, at any hour. When nobody answers, voicemail.
- **Phone menus:** up to 12 keys each, a key can open another menu. After three tries without a key the menu's "No key pressed" action runs.
- **Ringing:** every open CRM tab of the person shows the call and one plays the ring. Their own phone rings too when they turn it on; they press 1 to answer, so their voicemail never takes the call. Twilio rings at most ten browsers and phones at once.
- **Voicemail and missed calls:** the people who were rung get an email (Settings > Notification emails must be on). In Strict mode the email has no name or number.
- **Recording** is off to begin with. When on, both sides are told before they talk. Recordings and voicemails stay in the Twilio account and play in the CRM through the API, always in mono: Twilio keeps each side of a call on its own track, so a transcript can tell who spoke, and mixes them when asked (`RequestedChannels=1`); the bin button beside one deletes it at Twilio. The call's Recording URL is the CRM's address of it (`/v1/calls/:id/recording`, for people signed in who may see the call); needs `PUBLIC_API_URL`. Logged via is "CRM phone call" on every call made or taken here (migration 0223).
- **Transcripts** (Settings > Calling > Transcripts, on unless turned off, migration 0222) are written on this server by `speech.ts`: NVIDIA's Parakeet TDT 0.6b v3 run by sherpa-onnx, so the sound goes to no transcription company. It knows 25 European languages, French among them.
  - The model (670 MB, each file checked by its SHA-256) downloads by itself after an install, before calling is even set up, once the CRM is doing nothing (`api/src/idle.ts`: no request for ten minutes, not counting what open tabs ask for on their own, no long query, and the server under half load). A recording that waits, or an admin turning the switch on, starts it at once. A failed download is tried again an hour later, and it needs 4 GB of free disk. Not in the sandbox: calling is off there, so there is nothing to transcribe, and its sample phone calls come with transcripts (`CALL_SCRIPTS` in `scripts/generate_sample_data.py`). It comes file by file from our own copy, the release `speech-model-1` of `profitpad-inc/profitpad-crm` (`MODEL_FILES` in `speech.ts`). Never change or delete that release: a newer model gets a tag of its own (`speech-model-2`). If it fails, the files come from sherpa-onnx's repository on Hugging Face at one fixed commit, and the voice detector (`silero_vad.onnx`) from sherpa-onnx's GitHub release. A server with a firewall needs `github.com` and `*.githubusercontent.com`, and for that second try `huggingface.co` and `*.hf.co`. It goes into `MODELS_DIR` (`/data/models`, the `pc_models` volume; not in the backups). The program itself is in the API image (`/opt/stt`).
  - `transcripts.ts` queues each new recording and voicemail in `auth.call_transcripts` and does one at a time, first the calls somebody has open (looked at in the last ten minutes), then the newest. Both tracks go through the program in one go, so the model loads once (a call over 30 minutes goes a track at a time, to save memory). Then it writes both sides in order on the call's Transcript property. The names come from who dialled: Twilio puts that side on the first track.
  - It always has a quarter of the server's processor (one full core of 4), at low priority. When the rest of the server leaves it free it takes more, up to three quarters together with everything else and 2 threads (a third added nothing on a server). It goes down, and up again, once a change has lasted 1 to 1.5 seconds, so the short peak of one dashboard does not slow it (`pace.ts`, from `/proc/stat`). It uses about 1.6 GB of memory, only while it works. With less than 2 GB free it waits, and the switch cannot be turned back on.
  - Calls recorded earlier have a Transcribe button. It never writes over a transcript that is there. Deleting a recording keeps its transcript.
  - A failed one is tried 3 times. Names, email addresses and unclear words can come out wrong.
- **Calls out that reach a voicemail:** Twilio reports them as answered, so the outcome becomes Voicemail once the call has a transcript: from words like "leave a message" in a call with few turns (`voicemail.ts`), or from the AI summary when those are on. A call that is not recorded stays Answered. Twilio's own machine detection is not used: it is charged per call, and its docs do not say whether it delays connecting people.
- **AI summaries** (Settings > Calling > AI summaries, off to begin with, migration 0224): `summaries.ts` queues each new transcript in `auth.call_summaries` and writes 1 to 3 sentences on the call's AI summary property, a property of its own so it never mixes with what someone typed in Notes. The transcript's text goes to the AI company, never the sound.
  - The key is the default AI connection when that is Anthropic or Gemini, else the first of those, else the card scanner's own Claude key (`summary-key.ts`). Claude Haiku 5.5 or Gemini Flash-Lite, through `runAi` (`automations/ai.ts`), so Strict mode's agreements and the monthly cap hold. Only Claude calls are priced.
  - The prompt follows the voice notes of ProfitPad's completion forms: only what was said, and the names of the contact and company given as a spelling list, not as facts (given as facts, they turned up in summaries of notes that never mentioned them).
  - Calls with a transcript and no summary have a Summarize button. A summary is never written over; clear the property to make it again. Meetings are not summarized.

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
