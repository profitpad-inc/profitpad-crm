import { toMp3 } from '../audio-convert.js';
import type { Principal } from '../auth.js';
import { pool, withTx } from '../db.js';
import { saveFileBytes } from '../files.js';
import { loopGif, toJpeg } from '../image-convert.js';
import { vendorAllowed } from '../strict-mode.js';
import { toMp4 } from '../video-convert.js';
import { convertedType, mediaOf, type StoredMedia } from './send.js';
import { accountOf, loadSmsSettings } from './settings.js';
import { fetchSignalMedia, isSignalMedia } from './signal.js';
import { fetchMedia, MediaError, type TwilioAccount } from './twilio.js';

// Pictures, videos, voice notes and other files that contacts text in are
// saved as CRM files associated with the contact: Twilio deletes its copies
// (after 13 months, or sooner when its account says so). They are saved the
// way they are shown, so 3GPP is kept as MP4 and HEIC as JPEG. Until then, and
// for a text no contact has, the conversation reads them from Twilio.
//
// The same job copies in the ones that came before it existed: any incoming
// attachment with a contact and without a file is found and saved.

const EVERY_MS = 5 * 60_000;
const AGAIN_MS = 60 * 60_000;
const AT_ONCE = 20;

const SYSTEM: Principal = { keyId: null, name: 'text messages', scopes: new Set(['write']), userId: null, actor: 'system:sms', permissions: null };

const KINDS: Record<string, [string, string]> = {
  'image/jpeg': ['picture', 'jpg'], 'image/jpg': ['picture', 'jpg'], 'image/png': ['picture', 'png'], 'image/gif': ['picture', 'gif'],
  'image/webp': ['picture', 'webp'], 'image/heic': ['picture', 'heic'], 'image/heif': ['picture', 'heif'],
  'audio/mpeg': ['voice-note', 'mp3'], 'audio/mp3': ['voice-note', 'mp3'], 'audio/mp4': ['voice-note', 'm4a'], 'audio/amr': ['voice-note', 'amr'],
  'audio/ogg': ['voice-note', 'ogg'], 'audio/aac': ['voice-note', 'aac'], 'audio/3gpp': ['voice-note', '3gp'],
  'video/mp4': ['video', 'mp4'], 'video/quicktime': ['video', 'mov'], 'video/3gpp': ['video', '3gp'], 'video/webm': ['video', 'webm'],
  'application/pdf': ['document', 'pdf'], 'text/vcard': ['contact-card', 'vcf'], 'text/x-vcard': ['contact-card', 'vcf'], 'text/plain': ['text', 'txt']
};
// Twilio gives no name: "video-2026-12-23.mp4", by the day it came in
export function mediaFileName(type: string, at: Date): string {
  const t = type.trim().toLowerCase();
  const [what, ext] = KINDS[t] ?? [/^image\//.test(t) ? 'picture' : /^video\//.test(t) ? 'video' : /^audio\//.test(t) ? 'voice-note' : 'attachment', ''];
  return `${what}-${at.toISOString().slice(0, 10)}${ext && `.${ext}`}`;
}

// still at Twilio only. unsaved: it cannot be saved, so it is not tried again
export const toSave = (m: StoredMedia): m is StoredMedia & { url: string } => !m.file_id && !!m.url && !m.unsaved;

// From Twilio, or from signal-cli for one that came by Signal
export async function mediaBytes(account: TwilioAccount | null, url: string): Promise<Buffer> {
  if (isSignalMedia(url)) return fetchSignalMedia(url);
  if (!account) throw new MediaError(null);
  return fetchMedia(account, url);
}

async function asShown(bytes: Buffer, type: string): Promise<{ bytes: Buffer; type: string }> {
  const want = convertedType(type);
  const made = want === 'image/jpeg' ? await toJpeg(bytes) : want === 'audio/mpeg' ? await toMp3(bytes) : want === 'video/mp4' ? await toMp4(bytes) : null;
  if (want && made) return { bytes: made, type: want };
  return { bytes: type.toLowerCase() === 'image/gif' ? loopGif(bytes) : bytes, type };
}

// Saves what one text brought. Each attachment is written down as it is
// saved, so one that fails does not hold back or repeat the others.
export async function saveMediaOf(account: TwilioAccount | null, id: string): Promise<number> {
  const { rows } = await pool.query("select media, coalesce(sent_at, created_at) as at from crm.pc_0069 where pc_0069_id = $1 and record_status in ('active', 'archived')", [id]);
  if (!rows[0]) return 0;
  let saved = 0;
  let failed: unknown;
  for (const [i, m] of mediaOf(rows[0].media).entries()) {
    if (!toSave(m)) continue;
    let now: StoredMedia;
    let fileId: string | null = null;
    try {
      const file = await asShown(await mediaBytes(account, m.url), m.content_type);
      fileId = await saveFileBytes(SYSTEM, mediaFileName(file.type, rows[0].at), file.type, file.bytes);
      now = { url: m.url, content_type: file.type, file_id: fileId };
    } catch (err) {
      const why = err instanceof MediaError ? err.why : null;
      if (!why) {
        failed = err; // tried again later
        continue;
      }
      now = { url: m.url, content_type: m.content_type, unsaved: why };
    }
    const kept = await withTx({ actor: 'system:sms', source: 'sms' }, async (c) => {
      const { rows: [t] } = await c.query("select media from crm.pc_0069 where pc_0069_id = $1 and record_status in ('active', 'archived') for update", [id]);
      const list = mediaOf(t?.media);
      const { rows: contacts } = await c.query(
        "select other_record_id as id from crm.associations_both where object_type_id = 'pc_0069' and record_id = $1 and other_object_type_id = 'pc_0010'", [id]);
      // erased, or saved by someone else, while this one was read
      if (!list[i] || !toSave(list[i]) || !contacts.length) return false;
      list[i] = now;
      await c.query('update crm.pc_0069 set media = $2 where pc_0069_id = $1', [id, JSON.stringify(list)]);
      if (fileId) for (const x of contacts) await c.query("select meta.associate('pc_0010', $1, 'pc_0050', $2)", [x.id, fileId]);
      return true;
    });
    if (!fileId) continue;
    if (kept) saved++;
    else await withTx({ actor: 'system:sms', source: 'cleanup' }, (c) => c.query("select meta.delete_record('files', $1)", [fileId]));
  }
  if (failed) throw failed;
  return saved;
}

// Texts whose attachments are not saved yet, newest first
// signalOnly: there is no Twilio account to read the others from
export async function textsToSave(skip: string[], signalOnly = false): Promise<string[]> {
  const { rows } = await pool.query(
    `select t.pc_0069_id as id from crm.pc_0069 t
     where t.direction[1] = 'inbound' and t.media like '[{%' and t.record_status in ('active', 'archived') and t.pc_0069_id <> all ($1) and (not $2 or t.channel[1] = 'signal')
       and exists (select 1 from jsonb_array_elements(t.media::jsonb) m where m ? 'url' and not m ? 'file_id' and not m ? 'unsaved')
       and exists (select 1 from crm.associations_both a where a.object_type_id = 'pc_0069' and a.record_id = t.pc_0069_id and a.other_object_type_id = 'pc_0010')
     order by t.sent_at desc nulls last limit ${AT_ONCE}`,
    [skip, signalOnly]
  );
  return rows.map((r) => r.id as string);
}

let soon: () => void = () => undefined;
// a text with attachments just came in
export const saveMediaSoon = () => soon();

export function startSaveMedia(log: { error: (o: unknown, m: string) => void; info: (m: string) => void }): () => void {
  const waiting = new Map<string, number>(); // failed ones, until when
  let busy = false;
  let again = false;
  let stopped = false;
  const run = async () => {
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    try {
      let saved = 0;
      do {
        again = false;
        for (const [id, until] of waiting) if (until < Date.now()) waiting.delete(id);
        for (;;) {
          const twilio = accountOf(await loadSmsSettings());
          const account = twilio && (await vendorAllowed('twilio')) ? twilio : null;
          const ids = stopped ? [] : await textsToSave([...waiting.keys()], !account);
          if (!ids.length) break;
          for (const id of ids) {
            if (stopped) break;
            // also when it went well: never the same text over and over
            waiting.set(id, Date.now() + AGAIN_MS);
            await saveMediaOf(account, id).then((n) => { saved += n; }, (err) => log.error(err, `saving the attachments of text ${id} failed`));
          }
        }
      } while (again && !stopped);
      if (saved) log.info(`saved ${saved} attachments from texts as files`);
    } catch (err) {
      log.error(err, 'saving attachments from texts failed');
    } finally {
      busy = false;
    }
  };
  soon = () => void run();
  const first = setTimeout(run, 30_000);
  const every = setInterval(run, EVERY_MS);
  return () => {
    stopped = true;
    soon = () => undefined;
    clearTimeout(first);
    clearInterval(every);
  };
}
