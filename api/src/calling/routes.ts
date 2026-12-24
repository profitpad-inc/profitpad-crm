import type { FastifyInstance } from 'fastify';
import { logEvent } from '../audit.js';
import { requirePermission, requireRecentSignIn, type Principal } from '../auth.js';
import { pool } from '../db.js';
import { ApiError, forbidden } from '../errors.js';
import { getObject } from '../registry.js';
import { SANDBOX_MODE } from '../sandbox-mode.js';
import { byteRange, signedParams } from '../sms/routes.js';
import { fetchMedia } from '../sms/twilio.js';
import { requireVendor, vendorAllowed } from '../strict-mode.js';
import {
  deleteRecording, dial, hangUp, liveCall, onBridge, onDone, onEnded, onIncoming, onLeg, onMenu, onNext, onNotice, onOutgoing, onRecording, onScreen, recordingOf
} from './calls.js';
import { callSettingsOut, callsReady, connectCalling, loadCallSettings, loadPrefs, saveCallSettings, savePrefs, VOICE_PATH } from './settings.js';
import { startSummary, summaryState } from './summaries.js';
import { startTranscript, transcriptsOut, transcriptState } from './transcripts.js';
import { recordingUrl, response, TOKEN_SECONDS, voiceToken } from './twiml.js';

// Phone calls (docs/calling.md):
//   the caller's own     GET/PUT /v1/calls/me, POST /v1/calls/token, POST /v1/calls/dial
//   one call             GET /v1/calls/:id/live, POST /v1/calls/:id/hangup, GET/DELETE /v1/calls/:id/recording,
//                        GET/POST /v1/calls/:id/transcript and /summary (how it is going, start one)
//   Settings             GET/PUT /v1/calls/settings, POST /v1/calls/settings/connect, GET /v1/calls/settings/transcripts
//   Twilio's requests    POST /v1/twilio/voice/... (signed, no session)

const person = (p: Principal): string => {
  if (!p.userId || !p.session) throw forbidden('calling is for people signed in to the CRM');
  return p.userId;
};

export async function callingRoutes(app: FastifyInstance) {
  app.get('/v1/calls/me', async (req) => {
    const p = req.principal!;
    const user = person(p);
    const [s, prefs, calls] = await Promise.all([loadCallSettings(), loadPrefs(user), getObject('calls')]);
    const { rows } = await pool.query('select number from auth.call_users where number is not null');
    const may = !p.permissions || p.permissions.objects.get(calls.object_type_id)?.create === true;
    return { ready: callsReady(s) && (await vendorAllowed('twilio')), can_call: may && !SANDBOX_MODE, recording: s.recording, from: prefs.number ?? s.main_number,
      // the CRM's own numbers: the UI offers no call to them
      own_numbers: [...(s.main_number ? [s.main_number] : []), ...rows.map((r) => r.number as string)], prefs };
  });

  app.put<{ Body: Record<string, unknown> }>('/v1/calls/me', async (req) => ({ prefs: await savePrefs(person(req.principal!), req.body ?? {}) }));

  app.post('/v1/calls/token', async (req) => {
    const user = person(req.principal!);
    const s = await loadCallSettings();
    if (!callsReady(s)) throw new ApiError(503, 'Calling is not set up yet (Settings > Calling).', 'calling_not_configured');
    await requireVendor('twilio');
    return { token: voiceToken({ accountSid: s.account!.accountSid, keySid: s.key!.sid, keySecret: s.key!.secret, appSid: s.key!.app, userId: user }), expires_in: TOKEN_SECONDS };
  });

  app.post<{ Body: Record<string, unknown> }>('/v1/calls/dial', async (req) => dial(req.principal!, req.body ?? {}));

  app.get<{ Params: { id: string } }>('/v1/calls/:id/live', async (req) => liveCall(req.principal!, req.params.id));

  app.post<{ Params: { id: string } }>('/v1/calls/:id/hangup', async (req) => {
    await hangUp(req.principal!, req.params.id);
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>('/v1/calls/:id/recording', async (req, reply) => {
    const sid = await recordingOf(req.principal!, req.params.id, 'read');
    const account = (await loadCallSettings()).account;
    if (!account) throw new ApiError(503, 'The Twilio account is not set up.', 'calling_not_configured');
    await requireVendor('twilio');
    let bytes = await fetchMedia(account, recordingUrl(account.accountSid, sid));
    reply.header('accept-ranges', 'bytes');
    const range = byteRange(req.headers.range, bytes.length);
    if (range === 'bad') return reply.code(416).header('content-range', `bytes */${bytes.length}`).send();
    if (range) {
      reply.code(206).header('content-range', `bytes ${range.start}-${range.end}/${bytes.length}`);
      bytes = bytes.subarray(range.start, range.end + 1);
    }
    return reply.header('content-type', 'audio/mpeg').header('content-disposition', 'inline')
      // media-src: the address opens in a tab of its own too (Recording URL), as stored files do (files.ts)
      .header('content-security-policy', "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'").header('cache-control', 'private, max-age=3600').send(bytes);
  });

  app.delete<{ Params: { id: string } }>('/v1/calls/:id/recording', async (req) => {
    await deleteRecording(req.principal!, req.params.id);
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>('/v1/calls/:id/transcript', async (req) => transcriptState(req.principal!, req.params.id));

  app.post<{ Params: { id: string } }>('/v1/calls/:id/transcript', async (req) => {
    await startTranscript(req.principal!, req.params.id);
    return { state: 'waiting' };
  });

  app.get<{ Params: { id: string } }>('/v1/calls/:id/summary', async (req) => summaryState(req.principal!, req.params.id));

  app.post<{ Params: { id: string } }>('/v1/calls/:id/summary', async (req) => {
    await startSummary(req.principal!, req.params.id);
    return { state: 'waiting' };
  });

  app.get('/v1/calls/settings/transcripts', async (req) => {
    requirePermission(req.principal!, 'integrations', { write: false });
    return transcriptsOut();
  });

  app.get('/v1/calls/settings', async (req) => {
    requirePermission(req.principal!, 'integrations', { write: false });
    return callSettingsOut(req, await loadCallSettings());
  });

  app.put<{ Body: Record<string, unknown> }>('/v1/calls/settings', async (req) => {
    const p = req.principal!;
    requirePermission(p, 'integrations');
    requireRecentSignIn(p);
    const s = await saveCallSettings(p, req.body ?? {});
    await logEvent(req, 'settings.updated', { target: { type: 'setting', id: 'calling' }, details: { fields: Object.keys(req.body ?? {}) } });
    return callSettingsOut(req, s);
  });

  app.post('/v1/calls/settings/connect', async (req) => {
    const p = req.principal!;
    requirePermission(p, 'integrations');
    requireRecentSignIn(p);
    await connectCalling(req, p);
    await logEvent(req, 'settings.updated', { target: { type: 'setting', id: 'calling' }, details: { fields: ['twilio'] } });
    return callSettingsOut(req, await loadCallSettings());
  });

  // ---- Twilio ----
  type Q = Partial<Record<'c' | 'u' | 's' | 't' | 'k' | 'w', string>>;
  type P = Record<string, string>;
  const twiml = (path: string, answer: (q: Q, p: P) => Promise<string>) =>
    app.post<{ Querystring: Q }>(`${VOICE_PATH}/${path}`, { bodyLimit: 64 * 1024 }, async (req, reply) =>
      reply.type('text/xml; charset=utf-8').send(await answer(req.query, await signedParams(req))));
  const told = (path: string, hear: (q: Q, p: P) => Promise<void>) =>
    app.post<{ Querystring: Q }>(`${VOICE_PATH}/${path}`, { bodyLimit: 64 * 1024 }, async (req, reply) => {
      await hear(req.query, await signedParams(req));
      return reply.code(204).send();
    });
  twiml('incoming', (_q, p) => onIncoming(p));
  twiml('outgoing', (_q, p) => onOutgoing(p));
  twiml('next', onNext);
  twiml('menu', onMenu);
  twiml('notice', (q) => onNotice(q));
  twiml('screen', onScreen);
  twiml('bridge', onBridge);
  twiml('done', onDone);
  // after a voicemail; the recording itself comes to /recording
  twiml('voicemail', async () => response('<Hangup/>'));
  told('leg', onLeg);
  told('ended', (_q, p) => onEnded(p));
  told('recording', onRecording);
}
