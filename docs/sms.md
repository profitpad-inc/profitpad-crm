# Text messages (SMS)

The CRM sends and receives text messages through the install's own Twilio account. It covers one-to-one texts with a contact and transactional texts sent by automations, to US and Canada numbers only. Marketing texts are not part of it.

## How it works

- Every text is a `sms_messages` record (`pc_0069`, migration 0207) associated with its contact. Its content and status are read-only; only the texting API (`api/src/sms/`) writes them.
- **Sending:** from the SMS tab on a contact, or from an automation. Up to 1,600 characters. Pictures cannot be sent.
- **Receiving:** Twilio calls the CRM when a text comes in. The CRM checks Twilio's signature with the auth token and saves the text on the contact with that number. A text from a number no contact has is still saved, in the Text messages table, without a contact.
- **Status:** queued, sent, delivered or failed, as Twilio reports it. A failed text keeps the reason.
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
