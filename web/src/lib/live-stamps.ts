// What a batch of live changes makes a record page read again (lib/live.ts, which
// hears them). No imports here: the API's tests check this file too.

export interface LiveChange {
  object: string;
  id: string;
  by: { actor: string; name: string | null } | null;
  // made by the signed-in user (this tab or another)
  self: boolean;
}

export type LiveEvents = LiveChange[] | 'all';

export interface LiveStamps {
  // bumped on every change the page hears about
  stamp: number;
  // bumped only when the page's own record changed (a new association writes
  // its history too), and when its activities may have (bumpStamps)
  record: number;
  activities: number;
}
export const NO_STAMPS: LiveStamps = { stamp: 0, record: 0, activities: 0 };

// a record page's activity stream; signing requests sit after tasks: their tab is where documents are sent for signature
export const ACTIVITY_OBJECTS = ['calls', 'emails', 'sms_messages', 'notes', 'tasks', 'signing_requests', 'form_submissions'] as const;
export const isActivityObject = (object: string): boolean => (ACTIVITY_OBJECTS as readonly string[]).includes(object);

export const touchesRecord = (events: LiveEvents, object: string, id: string): boolean =>
  events === 'all' || events.some((e) => e.object === object && e.id === id);

// The stamps after a batch of events on the page of this record. A change to
// the record itself may be anything (a value, a new association or comment), so
// it counts for all of them. One to an activity does for the activities; so
// does one to a file, whose name shows on the emails it is attached to.
export function bumpStamps(prev: LiveStamps, events: LiveEvents, object: string, id: string): LiveStamps {
  const own = touchesRecord(events, object, id);
  const activities = own || (events !== 'all' && events.some((e) => isActivityObject(e.object) || e.object === 'files'));
  return { stamp: prev.stamp + 1, record: prev.record + (own ? 1 : 0), activities: prev.activities + (activities ? 1 : 0) };
}
