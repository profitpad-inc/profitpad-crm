import { Fragment, type MouseEvent } from 'react';
import type { CrmRecord } from '../lib/api';
import { emojiClass, Media, TextWithLinks } from './SmsThread';
import { CHANNEL_NAMES, channelOf } from '../lib/message-channels';
import './sms-thread.css';

// Texts that follow each other in a contact's Activity tab, as one entry drawn
// with the Texts tab's bubbles. The newest few show; a click opens the Texts tab.

const SHOWN = 8;
const firstOf = (v: unknown) => (Array.isArray(v) ? v[0] : v);
const text = (v: unknown) => (typeof v === 'string' ? v : '');

// the kinds the API hands out as another one (convertedType in api/src/sms/send.ts)
function shownType(type: string): string {
  if (/^image\/(hei[cf](-sequence)?|webp)$/i.test(type)) return 'image/jpeg';
  if (/^video\/(3gpp2?|quicktime)$/i.test(type)) return 'video/mp4';
  return /^audio\/(x-)?(amr(-[nw]b)?|3gpp2?|aac|ogg|opus)(\s*;.*)?$/i.test(type) ? 'audio/mpeg' : type;
}
function mediaOf(v: unknown): { index: number; content_type: string }[] {
  try {
    const list = JSON.parse(text(v) || '[]') as unknown;
    return Array.isArray(list) ? list.map((m: { content_type?: unknown }, index) => ({ index, content_type: shownType(text(m?.content_type)) })) : [];
  } catch {
    return [];
  }
}

// texts: newest first, as the stream has them
export function SmsConversation({ texts, contactName, timeOf, onOpen, onOpenStart }: {
  texts: { record: CrmRecord; at: string }[];
  contactName: string;
  timeOf: (at: string) => string;
  // the Texts tab, at this text
  onOpen: (id: string) => void;
  // the Texts tab, at the first of these texts
  onOpenStart: () => void;
}) {
  const shown = texts.slice(0, SHOWN).reverse();
  const more = texts.length - shown.length;
  const lastOut = [...shown].reverse().find((t) => firstOf(t.record.properties.direction) === 'outbound')?.record.id;
  // playing a voice note or a video, opening a picture or a link is not opening the tab
  const open = (id: string) => (e: MouseEvent) => {
    e.stopPropagation(); // the whole entry opens the tab too
    if (!(e.target as Element).closest('a, button, .voice-note') && !window.getSelection()?.toString()) onOpen(id);
  };
  return (
    <div className="sms-conversation">
      {more > 0 && <button type="button" className="sms-earlier" onClick={(e) => { e.stopPropagation(); onOpenStart(); }}>{more} earlier {more === 1 ? 'text' : 'texts'}</button>}
      {shown.map(({ record, at }, i) => {
        const p = record.properties;
        const out = firstOf(p.direction) === 'outbound';
        const channel = channelOf(p.channel);
        const same = (j: number) => !!shown[j] && (firstOf(shown[j]!.record.properties.direction) === 'outbound') === out && channelOf(shown[j]!.record.properties.channel) === channel;
        const channelStarts = i ? channelOf(shown[i - 1]!.record.properties.channel) !== channel : channel !== 'sms';
        const status = String(firstOf(p.status) ?? '');
        const words = text(p.body).trim();
        const media = mediaOf(p.media);
        return (
          <Fragment key={record.id}>
          {channelStarts && <div className="sms-channel">{CHANNEL_NAMES[channel]}</div>}
          <div id={`activity-sms_messages-${record.id}`} className={`sms-row ${out ? 'out' : 'in'} via-${channel}${same(i - 1) ? '' : ' starts'}${same(i + 1) ? '' : ' ends'}`} onClick={open(record.id)}>
            <span className="sr-only">{out ? 'Sent' : contactName}, {timeOf(at)}: </span>
            {media.length > 0 && <Media message={{ id: record.id, media }} />}
            {(words || media.length === 0) && (
              <div className={`sms-bubble${emojiClass(words)}${status === 'failed' ? ' failed' : ''}`} title={timeOf(at)}>
                <span className="sms-words">{words ? <TextWithLinks text={words} /> : 'Empty message'}</span>
              </div>
            )}
            {out && status === 'failed' ? <div className="sms-status failed"><strong>Not delivered.</strong>{p.error ? ` ${String(p.error)}` : ''}</div>
              : record.id === lastOut && <div className="sms-status">{p.read_at ? 'Read' : status === 'delivered' ? 'Delivered' : status === 'sent' ? 'Sent' : 'Sending…'}</div>}
          </div>
          </Fragment>
        );
      })}
    </div>
  );
}
