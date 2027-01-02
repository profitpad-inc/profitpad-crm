import type { FastifyInstance, FastifyRequest } from 'fastify';
import { logEvent } from '../audit.js';
import { requireObjectPermission, requirePermission, requireRecentSignIn, requireScope } from '../auth.js';
import { pool } from '../db.js';
import { ApiError, badRequest } from '../errors.js';
import { requireNotSandbox } from '../sandbox-mode.js';
import { getObject } from '../registry.js';
import { channelReady, CHANNEL_NAMES, loadChannels, missingFor, saveChannel, signalUrl } from './channels.js';
import { saveMediaSoon } from './save-media.js';
import { handleSignalMessage, handleSignalReceipt } from './send.js';
import { accountOf, loadSmsSettings } from './settings.js';
import { linkSignal, linkState, restartSignal, signalConnected, unlinkSignal, type SignalMessage, type SignalReceipt } from './signal.js';
import { updatesItself } from './signal-version.js';
import { codeFor, registerSignal, verifySignal } from './signal-register.js';
import { checkWhatsApp } from './whatsapp-health.js';
import { connectSender, senderState, templates } from './whatsapp.js';

// WhatsApp and Signal in Settings > Text messages (docs/sms.md):
//   GET /v1/sms/channels                     both, and what each still needs
//   PUT /v1/sms/channels/:channel            on or off, WhatsApp's number
//   POST /v1/sms/channels/whatsapp/webhook   points the sender's messages at the CRM
//   POST /v1/sms/channels/whatsapp/check     asks Twilio about the number, and ends a pause that is solved
//   POST/DELETE /v1/sms/channels/signal/link a code to scan; forget the account
//   POST /v1/sms/channels/signal/register, /verify   a number of its own, without a phone
//   GET /v1/sms/channels/signal/code         the code, when it was texted to this CRM
//   GET /v1/sms/whatsapp-templates           for whoever may send

async function channelsOut(req: FastifyRequest) {
  const s = await loadChannels();
  const [sender, last] = await Promise.all([
    senderState(req),
    pool.query<{ channel: string; received: Date | null; delivered: Date | null }>(
      `select channel[1] as channel, max(sent_at) filter (where direction[1] = 'inbound') as received,
         max(coalesce(delivered_at, sent_at)) filter (where direction[1] = 'outbound' and status[1] = 'delivered') as delivered
       from crm.pc_0069 where channel[1] in ('whatsapp', 'signal') group by 1`)
  ]);
  const out = (channel: 'whatsapp' | 'signal') => {
    const l = last.rows.find((r) => r.channel === channel);
    return {
      enabled: s[channel].enabled, number: s[channel].number, ready: channelReady(channel, s), missing: missingFor(channel, s),
      last_received_at: l?.received?.toISOString() ?? null, last_delivered_at: l?.delivered?.toISOString() ?? null
    };
  };
  return {
    // sender: null when it is not set up, or Twilio could not be asked
    whatsapp: { ...out('whatsapp'), sender, quality: s.whatsapp.quality, checked_at: s.whatsapp.checked_at?.toISOString() ?? null, paused: s.whatsapp.paused, paused_reason: s.whatsapp.paused_reason },
    signal: { ...out('signal'), account_id: s.signal.account_id, registered_here: s.signal.registered_here, installed: !!signalUrl(), connected: signalConnected(),
      client: { version: s.signal.client_version, newest: s.signal.client_newest, updates_itself: await updatesItself(), refused: !!s.signal.client_refused }, link: linkState() }
  };
}

export async function channelRoutes(app: FastifyInstance) {
  app.get('/v1/sms/channels', async (req) => {
    requirePermission(req.principal!, 'integrations', { write: false });
    return channelsOut(req);
  });

  const mayChange = (req: FastifyRequest) => {
    requirePermission(req.principal!, 'integrations');
    requireRecentSignIn(req.principal!);
  };
  const log = (req: FastifyRequest, channel: string, fields: string[]) => logEvent(req, 'settings.updated', { target: { type: 'setting', id: channel }, details: { fields } });

  app.put<{ Params: { channel: string }; Body: Record<string, unknown> }>('/v1/sms/channels/:channel', async (req) => {
    mayChange(req);
    const { channel } = req.params;
    if (channel !== 'whatsapp' && channel !== 'signal') throw badRequest(`channel must be whatsapp or signal`);
    await saveChannel(req.principal!, channel, req.body ?? {});
    if (channel === 'signal') restartSignal();
    await log(req, channel, Object.keys(req.body ?? {}));
    return channelsOut(req);
  });

  app.post('/v1/sms/channels/whatsapp/webhook', async (req) => {
    mayChange(req);
    await connectSender(req);
    await log(req, 'whatsapp', ['webhook']);
    return channelsOut(req);
  });

  app.post('/v1/sms/channels/whatsapp/check', async (req) => {
    mayChange(req);
    requireNotSandbox('sms');
    try {
      await checkWhatsApp(true);
    } catch (err) {
      throw new ApiError(502, `Twilio could not be asked: ${(err as Error).message}`, 'twilio_unreachable');
    }
    await log(req, 'whatsapp', ['check']);
    return channelsOut(req);
  });

  app.post('/v1/sms/channels/signal/link', async (req) => {
    mayChange(req);
    const r = await linkSignal(req.principal!);
    await log(req, 'signal', ['link']);
    return r;
  });

  app.delete('/v1/sms/channels/signal/link', async (req) => {
    mayChange(req);
    const deleted = await unlinkSignal(req.principal!);
    await log(req, 'signal', ['unlink']);
    return { ...(await channelsOut(req)), deleted };
  });

  app.post<{ Body: { number?: unknown; voice?: unknown; captcha?: unknown } }>('/v1/sms/channels/signal/register', async (req) => {
    mayChange(req);
    const r = await registerSignal(req.principal!, req.body ?? {});
    await log(req, 'signal', ['register']);
    return r;
  });

  app.get<{ Querystring: { number?: string; since?: string } }>('/v1/sms/channels/signal/code', async (req, reply) => {
    requirePermission(req.principal!, 'integrations');
    reply.header('cache-control', 'no-store');
    return codeFor(req.query);
  });

  app.post<{ Body: { number?: unknown; code?: unknown; pin?: unknown; name?: unknown } }>('/v1/sms/channels/signal/verify', async (req) => {
    mayChange(req);
    const r = await verifySignal(req.principal!, req.body ?? {});
    await log(req, 'signal', ['verify']);
    return r;
  });

  app.get('/v1/sms/whatsapp-templates', async (req) => {
    requireScope(req.principal!, 'write');
    requireObjectPermission(req.principal!, await getObject('sms_messages'), 'create');
    const s = await loadChannels();
    const account = accountOf(await loadSmsSettings());
    if (!account || !channelReady('whatsapp', s)) throw badRequest(`${CHANNEL_NAMES.whatsapp} is not set up yet.`);
    return { results: await templates(account) };
  });
}

// What signal.ts reads. A receipt can come before the message it is for has
// its ID saved, so one that finds nothing is tried once more.
export async function handleSignal(e: SignalMessage | SignalReceipt): Promise<void> {
  if (e.kind === 'message') {
    if ((await handleSignalMessage(e)) && e.media.length) saveMediaSoon();
  } else if (!(await handleSignalReceipt(e))) {
    setTimeout(() => void handleSignalReceipt(e).catch(() => undefined), 3000).unref();
  }
}
