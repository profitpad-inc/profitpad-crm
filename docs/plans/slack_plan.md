# Team chat inside the CRM (a small Slack)

**Status: parked on 2026-12-24 by the user. Nothing is built.** The defaults below are suggestions the user has not confirmed. Go through "Open questions" with them before building.

## What was asked for

- Direct messages between CRM users
- Public and private channels. No separate "group chats": a group is a private channel named after its members, such as "ali, chris, vitaly"
- @mentions
- Receiving messages into a channel or to a person
- Threads
- Scheduled sending
- Save a message, or be reminded about it
- Pinned messages
- Message formatting, as in Slack's toolbar: bold, italic, underline, strikethrough, paragraph style, link, numbered list, bulleted list, quote, code, code block, divider
- A channel menu, from the user's Slack screenshot:
  - Notify about: All new posts, Just mentions, Mute and hide
  - Temporarily mute: Until tomorrow, 1 hour
  - Edit default preferences, Advanced settings
  - Open in split view, Open in new window
  - Leave channel

The screenshots are a reference. Whether every item in them is wanted was not confirmed.

## Should we build it?

Recommendation: build it if the goal is conversation tied to CRM records, not a general Slack replacement.

Against:
- A team already on Slack or Teams gets a second inbox and may not switch
- It only works with reliable notifications, and the CRM has no browser or phone push
- DMs bring privacy, retention and export duties, more so on installs with health data
- Unread counts, search, muting and phone layouts are a permanent area to maintain

For:
- A deal or company can have its own channel
- Record mentions can show live cards that follow each reader's permissions
- Automations can post straight into chat

Alternative: a deeper Slack connection. Today automations can post to a Slack webhook URL (Settings > Connections).

## What exists to build on

| Need | Today | Gap |
|---|---|---|
| Live delivery | Server-Sent Events fed by Postgres NOTIFY (`api/src/live.ts`, `web/src/lib/live.ts`) | Covers record pages only, and closes while the tab is hidden |
| @mentions | `@[Name](id)` tokens and the Mentions inbox (`api/src/comments.ts`, `MentionsMenu.tsx`) | Chat as a new source; the count refreshes every 2 minutes |
| Formatting | TipTap editor (`RichTextEditor.tsx`) | Code, code block and divider are turned off; needs a chat version |
| Scheduled sending | Scheduled texts (`api/src/sms/scheduled.ts`, migration 0218) | Reuse the pattern, not the table |
| Files | Uploads and per-file access (`api/src/files.ts`) | Access through channel membership |
| Notification emails | Mentions and assigned tasks (`api/src/notifications/`) | New kinds for chat |
| Push | None: no service worker | All of it |

New altogether: channels, membership, messages, threads, read positions, pins, saved messages, reminders and notification preferences.

## Open questions, with suggested defaults

1. **Who is it for, and does it replace Slack?** Both our team and clients' teams, as an optional feature that is off until an admin enables it.
2. **Do records get channels?** Yes, optionally, starting with deals and companies. Still to settle: does record access grant channel access, or only membership?
3. **What does "receive messages" cover?** Automations, webhooks and the API. Not customer texts or emails.
4. **Who can read private channels and DMs?** Members only. Blocked during "Sign in as", with a logged Super Admin export for legal needs.
5. **What happens when someone joins "ali, chris, vitaly"?** The automatic name updates until someone renames the channel. New members see the full history, and the create screen says so.
6. **Is push needed on day one?** Yes, for DMs, mentions and channels set to "All new posts", with email as a fallback.
7. **How long are messages kept, and can they be changed?** Forever, with an admin retention setting. Authors edit and delete their own.
8. **Files, emoji reactions and search in the first version?** Yes to all three. They were not in the request.

## Design notes

- **Storage:** lean towards tables of their own instead of a native CRM object. Object records write history and reach generic lists, search, views, exports and the MCP, and each of those would need to respect channel membership.
- **Access:** check membership in one shared place used by reads, search, files, live events and notifications. Admin roles do not bypass it.
- **Live events:** one stream per signed-in user, carrying ids only. The page then reads messages through the API, as record pages do.
- **Unread:** one read position per member per channel, plus one per followed thread.
- **Health data:** in Strict mode, push and email leave out message text and names, as notification emails already do. Push passes through browser vendors' services, so check it against `docs/hipaa.md` first.
- **Sandbox:** its data is public, so decide whether chat is off there.
- **iPhone push:** check Apple's current requirements for home screen web apps before promising it.

## Suggested order

1. Channels, DMs, threads, mentions, formatting, unread counts, notification preferences and push. Files, reactions and search too, if question 8 is a yes
2. Pins, saved messages, reminders and scheduled sending
3. Record channels, and incoming posts from automations, webhooks and the API

If record channels are the main draw, move them into step 1.
