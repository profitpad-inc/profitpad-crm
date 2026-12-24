import type { Db } from '../db.js';
import type { Said } from './speech.js';

// Calls out that reached a voicemail.
//
// Twilio says answered when a voicemail picks up, so it is heard from the words:
// their greeting, or ours saying it is a message. In a real conversation both
// go back and forth, so only a call with few turns counts. The AI summary, when
// on, catches greetings that do not say it (summaries.ts).
const GREETING = [
  /\b(?<!like to )(?<!want to )leave (?:me |us )?(?:a|your) (?:\w+ ){0,3}(?:message|voice ?mail)\b/,
  /\bleave (?:me |us )?your (?:name|number|details)\b/,
  /\b(?:after|at) the (?:tone|beep)\b/,
  /\b(?:reached|forwarded to) (?:\S+ ){0,6}voice ?mail\b/,
  /\b(?:can't|cannot|can not|unable to) (?:come to|take|answer) (?:the phone|your call|my phone)\b/,
  /\brecord your message\b/,
  /\bmailbox (?:is full|has not been set up)\b/
];
const MESSAGE = /\bleaving (?:you |him |her |them )?(?:a|this) (?:\w+ )?(?:message|voice ?mail)\b/;
export function reachedVoicemail(us: Said[], them: Said[]): boolean {
  const plain = (said: Said[]) => said.map((x) => x.text).join(' ').toLowerCase().replace(/\u2019/g, "'").replace(/\s+/g, ' ');
  const order = [...us.map((x) => ({ at: x.start, side: 0 })), ...them.map((x) => ({ at: x.start, side: 1 }))].sort((a, b) => a.at - b.at);
  const turns = order.filter((x, i) => x.side !== order[i - 1]?.side).length;
  if (turns > 4) return false;
  return GREETING.some((re) => re.test(plain(them))) || MESSAGE.test(plain(us));
}

// Marks the call. Only one that counts as answered, never a call in, and never
// over an outcome someone picked themself.
export async function markVoicemail(c: Db, callId: string): Promise<void> {
  await c.query(
    `update crm.pc_0030 set call_outcome = '{voicemail}' where pc_0030_id = $1 and direction[1] = 'outbound' and call_outcome[1] in ('answered', 'in_progress')
       and not exists (select 1 from meta.record_history h where h.object_type_id = 'pc_0030' and h.record_id = $1 and h.property = 'call_outcome'
         and h.old_value is not null and h.changed_by not like 'system:%')`, [callId]);
}
