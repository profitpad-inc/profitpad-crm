# Bookings without a held connection

Status: designed 2026-12-28, not built. Until then `api/src/calendar/booking-line.ts` lets at most 8 bookings, moves and cancels run at once.


Today (28 Dec 2026): booking, moving and cancelling hold a database connection and the people's locks while Google, Microsoft (30 s limit a call) and Zoom (20 to 30 s) answer. Limited since then to 8 at once per API process, never more than half of PGPOOL_MAX (`api/src/calendar/booking-line.ts`). What the limit does not solve:
- Many people booking the same host wait for each other inside their places, so a very popular page can fill the line for the others.
- **Leftover calendar event.** `makeEvent` learns the event id only from the answer. When Google makes the event but the answer comes after the 30 s limit, `created` is still null, nothing is deleted, the visitor is told it failed, and the event (with invitations) stays on the calendar. The same holds for a Zoom meeting, and when the process stops between the calendar call and the commit. A move or cancel that times out but worked leaves the CRM with the old time or status.

Table `auth.booking_holds` (needs a migration): id, kind (book, move, cancel), people text[], starts_at, ends_at, state (held, calling, undoing, done), expires_at, call_id, page_id, rotation member picked, connection_id, provider, calendar_id, event_id (chosen by us before the call), request_id, zoom_id, zoom_account_id, attempts, last_error.

1. Free times read from the calendars with no lock and no connection.
2. Short transaction: person locks in the present order (rotation lock first), check CRM meetings, daily limit and other live holds for those people, insert the hold, commit. This is what prevents double booking, also with two servers. hostBusy and bookedPerDay must count live holds, except one's own.
3. Read the calendars once more (fresh), then create the event, with no connection held.
   - Google accepts an event id chosen by the caller (to check: format, and that a repeat answers 409), so an unclear answer can be asked about or deleted by id.
   - Microsoft has transactionId (already sent), which makes a repeat give the same event (to check); the id is then learned by repeating the create, or by a search.
   - Zoom has no such id as far as known (to check): find the meeting by topic and start in the host's list.
4. Short transaction: lock the hold, check it is still ours and not expired, form answers, contact, rotation pick, call, bindings, emails queued, hold done. If it fails: state undoing, delete event and Zoom meeting, then remove the hold.
5. A worker takes expired holds (calling or undoing), one server at a time, asks the provider what happened, and removes the event until that worked. A hold only gives its time back once the event is known to be gone, or after a long limit with an entry in the log and a notice to the host. expires_at must be longer than all outside limits together.
- Moves: hold the new time, move the event, commit; if unclear, read the event and follow what the calendar says. Cancels: hold, cancel, commit; "not found" counts as cancelled.
- The rotation pick is only made final in step 4, but the member picked is on the hold, so that others at the same moment get the next member.

Tests to write: a calendar answer after our limit that worked, a stop of the process after each step, two servers, a rotation with one member left, an expired hold whose create still arrives, 24 at once on 4 connections with none held during outside calls.
