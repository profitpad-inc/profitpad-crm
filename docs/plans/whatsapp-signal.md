# WhatsApp and Signal next to SMS

Status: built on the branch `claude/exciting-cerf-5gzm6w`, not released. Never tried against a real WhatsApp sender or a real Signal account. How it works once built is in [../sms.md](../sms.md), "WhatsApp and Signal"; this file is why, and what is left.

## What was asked

WhatsApp or Signal connected the way SMS is: sending, receiving, voice notes, photos, on the contact. Most contacts use one of the three, some use more than one. Order of importance: reliable, then cheap, then easy to set up. A new phone number is fine, shared by everyone, as SMS is.

## Decision

1. **WhatsApp through Twilio**, on its own new Twilio number.
2. **Signal through signal-cli**, optional, off by default, only for messages a person sends by hand.

### WhatsApp: Twilio or Meta directly

| | Twilio | Meta Cloud API directly |
|---|---|---|
| Reliable | The CRM's texting already runs on it: same signed webhooks, status checks and missed-report recovery | No middleman, but a second webhook, token and media system to build and keep running |
| Cost | Twilio lists $0.005 a message, in or out, on top of Meta's fees | Meta's fees only |
| Setup | The account is already connected. A new number, then Twilio's self sign-up with a Meta business portfolio | A Meta developer app, a system user token, a webhook, and a number that can get a code |

Twilio wins on the first and third points. At Twilio's listed fee the difference is $5 per 1,000 messages. Prices come from search summaries of Twilio's and Meta's pages (2026-12-31; the pages themselves could not be opened from the build session). **Check them on the live pricing pages before relying on them.**

Meta's fees, same caveat: $0.0034 for a utility template in the US and Canada; since 2026-10-01 ordinary replies are charged too, after 1,000 free ones a month per number. Meta's marketing site still said replies are free, so the two disagree.

### Signal: why it is limited

- Signal has no official API for businesses that we could find. signal-cli is an unofficial client (GPL-3.0) that runs as its own container.
- Signal's terms, as quoted in search results, forbid "bulk messaging, auto-messaging, and auto-dialing". So automations, scheduled messages, reminders and API keys cannot send on Signal. Only a signed-in person can.
- Its README says releases older than about two months may stop working, so its container must be updated regularly. That fails "reliable", which is why nothing depends on it.
- Signal could block the number. Use a number that is not needed for anything else.

## What each channel can do

| | SMS | WhatsApp | Signal |
|---|---|---|---|
| Numbers | US and Canada | Any country | Any country, or a Signal account whose number is hidden |
| First message | Any time | Needs a template Meta approved | Any time, by hand |
| Later messages | Any time | Freely for 24 hours after their last message, then a template | Any time, by hand |
| Attachments per message | 10 | 1 (the CRM splits them) | 10 |
| Voice notes, photos | Yes | Yes | Yes |
| PDFs | As a link | As a document | As a document |
| GIFs | Yes | No | Yes |
| Automations | Yes | Yes | No |
| Scheduled | Yes | Yes, inside the 24 hours | No |
| Read receipts | No | Yes | When the person has them on |
| Strict mode | With the Twilio agreement | Off | Off |

## Data

One conversation, so one object: `sms_messages` gets a `channel`. A second object would need its own permissions, media saving, scheduling, erasing, Activity entries and record tabs, and the timeline would have to be merged from three places.

- `sms_messages.channel`: sms, whatsapp or signal. Empty on texts from before, which all are SMS; existing rows are not rewritten.
- `sms_messages.read_at`, `sms_messages.signal_message_id`.
- `contacts.message_channel`: the channel they prefer, set by hand.
- `contacts.whatsapp_opt_out(_at)`, `contacts.signal_opt_out(_at)`: per channel. STOP on WhatsApp says nothing about SMS, which Twilio blocks by itself.
- `contacts.signal_id`: for someone who hides their number on Signal.
- `auth.message_channels`: settings, one row for each of the two.
- `auth.scheduled_texts.channel`.

## Contacts with one channel, or several

Nobody has to fill anything in. The conversation shows every message whatever it came through, with a label where the channel changes. The message box starts on:

1. the channel they prefer, when set on the contact, else
2. the channel of their last message, else
3. the channel we last used with them, else
4. SMS, else the first channel that is set up.

Only channels that are set up, that the contact has a number for and has not opted out of are offered. With one there is no picker. The picker says which ones the contact has used. It does not say who has WhatsApp or Signal before a message: the CRM does not look that up.

## Where it shows

- The SMS tab on contacts, companies, deals, tickets, services and custom objects. It is called Messages once WhatsApp or Signal is on.
- The Activity tab, in the same conversation entries, with the channel named.
- The Text messages table, with Channel as a column and a filter.
- Settings > Text messages, under the SMS settings.

## Before it can be used (a person has to do these)

1. Buy a new Twilio number for WhatsApp.
2. In the Twilio Console, register it as a WhatsApp sender. It needs admin access to a Meta business portfolio; Meta reviews the display name, and may ask to verify the business.
3. Settings > Text messages > WhatsApp: enter the number, Set up on Twilio, turn it on.
4. Create templates in Twilio's Content Template Builder and wait for Meta's approval. Without one the CRM can only answer people who wrote first.
5. Signal, only if wanted: see [../sms.md](../sms.md).

## Not built

- WhatsApp group chats, reactions, stickers as pictures, edited messages, message templates with pictures, creating templates from the CRM.
- A consent box on forms for WhatsApp. The one there is only covers texts.
- Reminders for meetings and signing by WhatsApp: each would need an approved template.
- Attaching earlier messages from an unknown Signal account to a contact made later.
