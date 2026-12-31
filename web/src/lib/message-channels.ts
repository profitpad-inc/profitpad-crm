import type { TextPicture } from './text-pictures';

// What a contact is messaged on (api/src/sms/channels.ts)
export type Channel = 'sms' | 'whatsapp' | 'signal';
export const CHANNEL_NAMES: Record<Channel, string> = { sms: 'SMS', whatsapp: 'WhatsApp', signal: 'Signal' };
// a record's channel property; texts from before channels have none
export const channelOf = (v: unknown): Channel => {
  const x = Array.isArray(v) ? v[0] : v;
  return x === 'whatsapp' || x === 'signal' ? x : 'sms';
};
export const messageWord = (c: Channel): string => (c === 'sms' ? 'Text message' : `${CHANNEL_NAMES[c]} message`);

// A WhatsApp message has one attachment, and a voice note no words. So what
// was written goes with the first picture or PDF, and the rest follow.
export function forWhatsApp(body: string, pictures: TextPicture[]): { body: string; pictures: TextPicture[] }[] {
  const withWords = body ? pictures.find((x) => x.kind !== 'audio') : undefined;
  const rest = pictures.filter((x) => x !== withWords).map((x) => ({ body: '', pictures: [x] }));
  return body ? [{ body, pictures: withWords ? [withWords] : [] }, ...rest] : rest;
}
