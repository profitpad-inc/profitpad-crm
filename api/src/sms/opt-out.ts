// How to opt out, said in the first text to someone, and replies that ask for
// it in their own words (docs/sms.md, Opting out).

// Twilio's messaging policy wants it in the first text to each person.
export const STOP_LINE = 'Reply STOP to opt out.';

// Whether the text says it already: typed by hand, sent again, or a signing or
// meeting reminder, which always do.
export const saysHowToStop = (body: string): boolean => /\b(reply|text|send|txt)\W{1,3}STOP\b/i.test(body);

export const withStopLine = (body: string): string => (body ? `${body}\n${STOP_LINE}` : STOP_LINE);

const TEXTS = '(?:texts?|texting|txts?|messages?|messaging|msgs?|sms)';
const ASKS = [
  // "stop", "please stop", "wrong person. Stop!", "stop it please"
  /(?:^|[.,!?;]\s*)(?:please |pls |just )?stop(?: (?:it|this|now|please|pls))*[\s.!]*$/,
  new RegExp(`\\b(?:stop|quit) (?:(?:all|the|these|those|your|with|sending|me|us|any|more) )*(?:${TEXTS}|contacting|bothering|spamming|harassing)\\b`),
  /\bstop sending (?:me|us|these|this|those)\b/,
  // "don't text me", "do not contact this number again"
  /\b(?:don't|dont|do not|never|stop trying to) (?:ever )?(?:text|txt|message|msg|contact) (?:me|us|this number|here|again|anymore)\b/,
  // "I don't want these messages", "no longer wish to receive texts"
  new RegExp(`\\b(?:don't|dont|do not|no longer) (?:want|wish|need) (?:to (?:get|receive|be)|any|these|those|your|more)\\b[^.!?]{0,30}\\b(?:${TEXTS}|contacted|texted|messaged)\\b`),
  new RegExp(`\\bno more ${TEXTS}\\b`),
  // "take me off your list", "remove my number", "remove me."
  /\b(?:take|remove|delete) (?:me|us|my (?:phone )?number|this number)(?: (?:off|from)\b[^.!?]{0,20}\b(?:lists?|texts?|messages?|database|system|contacts)\b| please| now|\s*(?:[.!,]|$))/,
  /\bunsubscribe\b/,
  /\bopt(?:ing)?[ -]?(?:me |us )?out\b/,
  /\b(?:leave me alone|lose my number)\b/
];

// A reply that seems to ask for no more texts without being the word STOP. It
// can be wrong ("stop texting and driving"), so it only marks the contact for
// a person to decide.
export function asksToStop(body: string): boolean {
  const t = body.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();
  return ASKS.some((re) => re.test(t));
}
