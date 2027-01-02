import type { FastifyInstance, FastifyRequest } from 'fastify';
import { logRecordRead } from '../access-log.js';
import { logEvent } from '../audit.js';
import { requireObjectPermission, requirePermission, requireRecentSignIn, requireScope } from '../auth.js';
import { ApiError, badRequest, notFound } from '../errors.js';
import { sentMedia } from '../files.js';
import { toMp3 } from '../audio-convert.js';
import { toMp4 } from '../video-convert.js';
import { gifInfo, loopGif, shrinkGif, toJpeg } from '../image-convert.js';
import { getObject } from '../registry.js';
import { requireVendor, STRICT_MODE } from '../strict-mode.js';
import { contactsToText, contactThread, convertedType, decideStop, handleInbound, handleStatus, messageMedia, saveHistory, sendText } from './send.js';
import { mayOpenUnsaved } from './phi.js';
import { mediaBytes, saveMediaSoon } from './save-media.js';
import { isSignalMedia } from './signal.js';
import { cancelScheduled, changeScheduled, scheduledFor, scheduleText, sendScheduledNow } from './scheduled.js';
import { accountOf, connectNumber, INBOUND_PATH, loadSmsSettings, saveSmsSettings, settingsOutWithStatus, smsBaseUrl, STATUS_PATH } from './settings.js';
import { signatureOk } from './twilio.js';

// Texting contacts (docs/sms.md):
//   a GIF made to fit    POST /v1/sms/gif
//   the Texts tab          GET/POST /v1/contacts/:id/sms, GET /v1/sms/messages/:id/media/:index
//   sent later           POST /v1/contacts/:id/sms/scheduled, PATCH/DELETE /v1/sms/scheduled/:id,
//                        POST /v1/sms/scheduled/:id/send
//   asked to stop        POST /v1/contacts/:id/sms/stop-asked (opt them out, or keep texting)
//   on other records     GET /v1/objects/:object/:id/sms-contacts (whose texts to show)
//   past texts           POST /v1/sms/history (admin keys; saved, never sent)
//   Settings             GET/PUT /v1/sms/settings, POST /v1/sms/settings/webhook
//   Twilio's calls       POST /v1/twilio/inbound, /v1/twilio/status (signed, no session)

const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
// what opens in the browser; the rest downloads
const INLINE = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/ogg', 'audio/webm', 'audio/aac', 'audio/3gpp', 'video/mp4', 'video/webm']);

// one that came in and was saved: 20 MB from Twilio, or 40 MB as an MP4 (video-convert.ts)
const MAX_SAVED_BYTES = 41 * 1024 * 1024;

// One range of a file ("bytes=0-1"): Safari plays sound and video only from a server
// that answers these. Null: send it whole. 'bad': past its end.
export function byteRange(header: unknown, size: number): { start: number; end: number } | 'bad' | null {
  const m = typeof header === 'string' ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size) return 'bad';
  return end < start ? null : { start, end };
}

// Players ask for one voice note or video in several parts, often at once: the
// last few converted ones are kept, by text and place in it, and a part asked
// for meanwhile waits for the same conversion. Only read after the access check.
const KEEP_BYTES = 80 * 1024 * 1024;
interface Played { bytes: Buffer; type: string }
const played = new Map<string, Played>();
const converting = new Map<string, Promise<Played>>();
function playable(key: string, make: () => Promise<Played & { keep: boolean }>): Promise<Played> {
  const ready = played.get(key);
  if (ready) return Promise.resolve(ready);
  const busy = converting.get(key);
  if (busy) return busy;
  const job = make().then(({ keep, ...made }) => {
    if (keep) {
      played.set(key, made);
      let size = [...played.values()].reduce((n, x) => n + x.bytes.length, 0);
      for (const [k, x] of played) {
        if (played.size <= 20 && size <= KEEP_BYTES) break;
        played.delete(k);
        size -= x.bytes.length;
      }
    }
    return made;
  }).finally(() => converting.delete(key));
  converting.set(key, job);
  return job;
}

// The form fields of a call Twilio signed, or a 403.
export async function signedParams(req: FastifyRequest): Promise<Record<string, string>> {
  const body = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {};
  const params = Object.fromEntries(Object.entries(body).map(([k, v]) => [k, String(v)]));
  const s = await loadSmsSettings();
  if (!signatureOk(s.token, `${smsBaseUrl(req)}${req.url}`, params, req.headers['x-twilio-signature'])) {
    throw new ApiError(403, 'the Twilio signature does not match', 'forbidden');
  }
  return params;
}

// Carriers squash a picture message over about 600 KB themselves, a GIF down
// to a stamp, so it is made smaller here first, with more care.
const GIF_BYTES = 590_000;
const GIF_MAX_UPLOAD = 20 * 1024 * 1024;

export async function smsRoutes(app: FastifyInstance) {
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: GIF_MAX_UPLOAD }, (_req, body, done) => done(null, body));

  // Takes a GIF and gives back one small enough to text. Nothing is kept: the
  // Texts tab shows the result and uploads it as any picture.
  app.post<{ Body: unknown }>('/v1/sms/gif', { bodyLimit: GIF_MAX_UPLOAD }, async (req, reply) => {
    const p = req.principal!;
    requireScope(p, 'write');
    requireObjectPermission(p, await getObject('sms_messages'), 'create');
    if (!Buffer.isBuffer(req.body) || !gifInfo(req.body)) throw badRequest('Send a GIF as application/octet-stream.');
    const small = req.body.length <= GIF_BYTES ? req.body : await shrinkGif(req.body, GIF_BYTES);
    if (!small) throw new ApiError(422, 'This GIF could not be made smaller. Try a shorter one.', 'gif_too_big');
    return reply.header('content-type', 'image/gif').header('content-security-policy', "default-src 'none'; sandbox").header('cache-control', 'no-store').send(small);
  });

  app.get<{ Params: { id: string }; Querystring: { limit?: string; before?: string } }>('/v1/contacts/:id/sms', async (req) => {
    const thread = await contactThread(req.principal!, req.params.id, { limit: req.query.limit ? Number(req.query.limit) : undefined, before: req.query.before || undefined });
    // with the newest page only; contactThread checked that they may read this contact's texts
    return req.query.before ? thread : { ...thread, scheduled: await scheduledFor(req.principal!, req.params.id) };
  });

  app.get<{ Params: { object: string; id: string }; Querystring: { q?: string; contact?: string } }>('/v1/objects/:object/:id/sms-contacts', async (req) =>
    contactsToText(req.principal!, req.params.object, req.params.id, { q: req.query.q, contact: req.query.contact }));

  app.post<{ Params: { id: string }; Body: { body?: string; to?: string; files?: string[]; channel?: string; template?: unknown; agreed?: unknown } }>('/v1/contacts/:id/sms', { bodyLimit: 32 * 1024 }, async (req) =>
    sendText({ principal: req.principal!, contactId: req.params.id, body: req.body?.body ?? '', to: req.body?.to, files: req.body?.files, channel: req.body?.channel, template: req.body?.template, agreed: req.body?.agreed === true, source: 'sms' }));

  app.post<{ Params: { id: string }; Body: { body?: string; to?: string; files?: string[]; channel?: string; send_at?: string } }>('/v1/contacts/:id/sms/scheduled', { bodyLimit: 32 * 1024 }, async (req) =>
    scheduleText({ principal: req.principal!, contactId: req.params.id, body: req.body?.body ?? '', to: req.body?.to, files: req.body?.files, channel: req.body?.channel, sendAt: req.body?.send_at }));

  app.post<{ Params: { id: string }; Body: { opt_out?: unknown } }>('/v1/contacts/:id/sms/stop-asked', async (req, reply) => {
    await decideStop(req.principal!, req.params.id, req.body?.opt_out);
    return reply.code(204).send();
  });

  app.patch<{ Params: { id: string }; Body: { body?: string; send_at?: string } }>('/v1/sms/scheduled/:id', { bodyLimit: 32 * 1024 }, async (req) =>
    changeScheduled(req.principal!, req.params.id, { body: req.body?.body, sendAt: req.body?.send_at }));

  app.post<{ Params: { id: string } }>('/v1/sms/scheduled/:id/send', async (req) => sendScheduledNow(req.principal!, req.params.id));

  app.delete<{ Params: { id: string } }>('/v1/sms/scheduled/:id', async (req, reply) => {
    await cancelScheduled(req.principal!, req.params.id);
    return reply.code(204).send();
  });

  app.post<{ Body: { messages?: unknown } }>('/v1/sms/history', async (req) => saveHistory(req.principal!, req.body?.messages));

  app.get<{ Params: { id: string; index: string } }>('/v1/sms/messages/:id/media/:index', async (req, reply) => {
    const media = await messageMedia(req.principal!, req.params.id, Number(req.params.index));
    if (!media) throw notFound('This attachment was not found.');
    let bytes: Buffer | null = null;
    let type = media.content_type;
    if (media.file_id !== undefined) bytes = await sentMedia(req.principal!, media.file_id, MAX_SAVED_BYTES);
    else {
      // not a CRM file yet: the same rule as the file it is about to become
      if (!(await mayOpenUnsaved(req.principal!, req.params.id, STRICT_MODE))) throw notFound('This attachment was not found.');
      await logRecordRead(req.principal!, await getObject('sms_messages'), req.params.id, req);
      const account = accountOf(await loadSmsSettings());
      if (account || isSignalMedia(media.url)) {
        if (!isSignalMedia(media.url)) await requireVendor('twilio');
        const want = convertedType(type);
        if (want === 'audio/mpeg' || want === 'video/mp4') {
          ({ bytes, type } = await playable(`${req.params.id}/${req.params.index}`, async () => {
            const original = await mediaBytes(account, media.url);
            const made = want === 'video/mp4' ? await toMp4(original) : await toMp3(original);
            return made ? { bytes: made, type: want, keep: true } : { bytes: original, type: media.content_type, keep: false };
          }));
        } else {
          bytes = await mediaBytes(account, media.url);
          const made = want ? await toJpeg(bytes) : null;
          if (want && made) {
            bytes = made;
            type = want;
          } else if (type === 'image/gif') bytes = loopGif(bytes);
        }
      }
    }
    if (!bytes) throw notFound('This attachment was not found.');
    const inline = INLINE.has(type);
    reply.header('accept-ranges', 'bytes');
    const range = byteRange(req.headers.range, bytes.length);
    if (range === 'bad') return reply.code(416).header('content-range', `bytes */${bytes.length}`).send();
    if (range) {
      reply.code(206).header('content-range', `bytes ${range.start}-${range.end}/${bytes.length}`);
      bytes = bytes.subarray(range.start, range.end + 1);
    }
    return reply
      .header('content-type', inline ? type : 'application/octet-stream')
      .header('content-disposition', inline ? 'inline' : 'attachment')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .header('cache-control', 'private, max-age=3600')
      .send(bytes);
  });

  app.get('/v1/sms/settings', async (req) => {
    requirePermission(req.principal!, 'integrations', { write: false });
    return settingsOutWithStatus(req, await loadSmsSettings());
  });

  app.put<{ Body: Record<string, unknown> }>('/v1/sms/settings', async (req) => {
    const p = req.principal!;
    requirePermission(p, 'integrations');
    requireRecentSignIn(p);
    const s = await saveSmsSettings(p, req.body ?? {});
    await logEvent(req, 'settings.updated', { target: { type: 'setting', id: 'sms' }, details: { fields: Object.keys(req.body ?? {}) } });
    return settingsOutWithStatus(req, s);
  });

  app.post('/v1/sms/settings/webhook', async (req) => {
    const p = req.principal!;
    requirePermission(p, 'integrations');
    requireRecentSignIn(p);
    await connectNumber(req);
    await logEvent(req, 'settings.updated', { target: { type: 'setting', id: 'sms' }, details: { fields: ['webhook'] } });
    return settingsOutWithStatus(req, await loadSmsSettings());
  });

  app.post(INBOUND_PATH, { bodyLimit: 64 * 1024 }, async (req, reply) => {
    const params = await signedParams(req);
    if ((await handleInbound(params)) && Number(params.NumMedia) > 0) saveMediaSoon();
    return reply.type('text/xml; charset=utf-8').send(EMPTY_TWIML);
  });

  app.post<{ Querystring: { m?: string } }>(STATUS_PATH, { bodyLimit: 64 * 1024 }, async (req, reply) => {
    const params = await signedParams(req);
    await handleStatus(params, /^[0-9a-f]{10}$/.test(req.query.m ?? '') ? req.query.m! : null);
    return reply.code(204).send();
  });
}
