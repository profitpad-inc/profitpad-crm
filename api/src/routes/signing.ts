import type { FastifyInstance } from 'fastify';
import { pool } from '../db.js';
import { readFileBytesForJob } from '../files.js';
import { badRequest } from '../errors.js';
import { checkPhone } from '../phone.js';
import { rateLimit, theme } from './public.js';
import {
  approve, endRequest, findByKey, internalSign, listFlows, loadFlow, newLink, prepareSend, publicDecline, publicPdf, publicSign, publicView,
  flowOverview, requestChanges, requestDetail, requestsFor, retryComplete, saveFlow, sendRequest, staffDocument, submitAnswers,
  type FlowInput, type SendInput, type SignInput
} from '../signing.js';
import { withoutFonts } from '../templates.js';
import { remindersOf, remindSigner } from '../signing-reminders.js';

// Document signing (signing.ts). Customers use /v1/public/sign/:key from the
// page /p/sign/#key (no sign in; the key is their own link); staff use
// /v1/signing/... signed in.

type Id = { id: string };
const SIGN_BODY = 320 * 1024; // a drawn signature is at most 200 KB

export async function signingRoutes(app: FastifyInstance) {
  // ---- public ----
  // fonts=link: the page has the document's fonts itself (templates.ts withoutFonts)
  app.get<{ Params: { key: string }; Querystring: { fonts?: string } }>('/v1/public/sign/:key', async (req, reply) => {
    rateLimit(req, 'sign-read', 60);
    reply.header('cache-control', 'no-store');
    const signing = await publicView(req.params.key);
    if (req.query.fonts === 'link') signing.document_html = withoutFonts(signing.document_html);
    return { signing, theme: await theme() };
  });

  app.post<{ Params: { key: string }; Body: { values?: unknown } }>('/v1/public/sign/:key/answers', { bodyLimit: 256 * 1024 }, async (req) => {
    rateLimit(req, 'sign-write', 20);
    await submitAnswers(req.params.key, req.body?.values, {
      ip: req.ip,
      userAgent: req.headers['user-agent'] ?? null,
      origin: typeof req.headers.origin === 'string' ? req.headers.origin.slice(0, 200) : null
    });
    return { signing: await publicView(req.params.key) };
  });

  app.post<{ Params: { key: string }; Body: SignInput }>('/v1/public/sign/:key/sign', { bodyLimit: SIGN_BODY }, async (req) => {
    rateLimit(req, 'sign-write', 10);
    await publicSign(req.params.key, req.body ?? {}, { ip: req.ip, userAgent: req.headers['user-agent'] ?? null });
    return { signing: await publicView(req.params.key) };
  });

  app.post<{ Params: { key: string }; Body: { reason?: unknown } }>('/v1/public/sign/:key/decline', { bodyLimit: 16 * 1024 }, async (req) => {
    rateLimit(req, 'sign-write', 10);
    await publicDecline(req.params.key, req.body?.reason);
    return { signing: await publicView(req.params.key) };
  });

  // phone answers in the form are checked here, as on a form's own page
  app.post<{ Params: { key: string }; Body: { number?: unknown } }>('/v1/public/sign/:key/phone', { bodyLimit: 4 * 1024 }, async (req, reply) => {
    rateLimit(req, 'sign-phone', 60);
    await findByKey(req.params.key);
    if (typeof req.body?.number !== 'string') throw badRequest('number must be a string');
    const phone = checkPhone(req.body.number);
    reply.header('cache-control', 'no-store');
    return { valid: phone.valid, display: phone.display, region: phone.region, reason: phone.reason };
  });

  app.get<{ Params: { key: string } }>('/v1/public/sign/:key/pdf', async (req, reply) => {
    rateLimit(req, 'sign-read', 30);
    const { fileId, name } = await publicPdf(req.params.key);
    const f = await readFileBytesForJob(pool, fileId, 50 * 1024 * 1024);
    const file = (name ?? 'signed-document').replace(/[^A-Za-z0-9 _.-]+/g, '').trim().replace(/\s+/g, '-') || 'signed-document';
    reply.header('cache-control', 'no-store').header('content-disposition', `attachment; filename="${file}-signed.pdf"`).type('application/pdf');
    return f.bytes;
  });

  // ---- flows ----
  app.get<{ Querystring: { on?: string } }>('/v1/signing/flows', async (req) => ({ results: await listFlows(req.principal!, req.query.on === '1') }));
  app.get<{ Params: Id }>('/v1/signing/flows/:id', async (req) => loadFlow(req.principal!, req.params.id));
  app.get<{ Params: Id }>('/v1/signing/flows/:id/overview', async (req) => flowOverview(req.principal!, req.params.id));
  app.post<{ Body: FlowInput }>('/v1/signing/flows', async (req, reply) => {
    reply.code(201);
    return saveFlow(req.principal!, null, req.body ?? {});
  });
  app.put<{ Params: Id; Body: FlowInput }>('/v1/signing/flows/:id', async (req) => saveFlow(req.principal!, req.params.id, req.body ?? {}));
  app.get<{ Params: Id; Querystring: { object?: string; record_id?: string } }>('/v1/signing/flows/:id/prepare', async (req) =>
    prepareSend(req.principal!, req.params.id, req.query.object ?? '', req.query.record_id ?? '')
  );

  // ---- requests ----
  app.post<{ Body: SendInput }>('/v1/signing/requests', async (req, reply) => {
    reply.code(201);
    return sendRequest(req.principal!, req.body ?? {});
  });
  app.get<{ Querystring: { object?: string; record_id?: string } }>('/v1/signing/requests', async (req) => ({
    results: await requestsFor(req.principal!, req.query.object ?? '', req.query.record_id ?? '')
  }));
  app.get<{ Params: Id }>('/v1/signing/requests/:id', async (req) => requestDetail(req.principal!, req.params.id));
  app.get<{ Params: Id }>('/v1/signing/requests/:id/document', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return staffDocument(req.principal!, req.params.id);
  });
  app.post<{ Params: Id }>('/v1/signing/requests/:id/approve', async (req) => {
    await approve(req.principal!, req.params.id);
    return requestDetail(req.principal!, req.params.id);
  });
  app.post<{ Params: Id; Body: { note?: unknown } }>('/v1/signing/requests/:id/request-changes', async (req) => {
    await requestChanges(req.principal!, req.params.id, req.body?.note);
    return requestDetail(req.principal!, req.params.id);
  });
  app.post<{ Params: Id; Body: { reason?: unknown } }>('/v1/signing/requests/:id/decline', async (req) => {
    await endRequest(req.principal!, req.params.id, 'declined', req.body?.reason);
    return requestDetail(req.principal!, req.params.id);
  });
  app.post<{ Params: Id; Body: { reason?: unknown } }>('/v1/signing/requests/:id/void', async (req) => {
    await endRequest(req.principal!, req.params.id, 'voided', req.body?.reason);
    return requestDetail(req.principal!, req.params.id);
  });
  app.post<{ Params: Id; Body: SignInput }>('/v1/signing/requests/:id/sign', { bodyLimit: SIGN_BODY }, async (req) => {
    await internalSign(req.principal!, req.params.id, req.body ?? {}, { ip: req.ip, userAgent: req.headers['user-agent'] ?? null });
    return requestDetail(req.principal!, req.params.id);
  });
  app.post<{ Params: Id & { signer: string } }>('/v1/signing/requests/:id/signers/:signer/new-link', async (req) => ({
    link: await newLink(req.principal!, req.params.id, req.params.signer)
  }));
  // who can be reminded now, and the reminders sent so far
  app.get<{ Params: Id }>('/v1/signing/requests/:id/reminders', async (req) => remindersOf(req.principal!, req.params.id));
  app.post<{ Params: Id & { signer: string }; Body: { email?: unknown; text?: unknown } }>('/v1/signing/requests/:id/signers/:signer/remind', async (req) =>
    remindSigner(req.principal!, req.params.id, req.params.signer, req.body ?? {}));
  app.post<{ Params: Id }>('/v1/signing/requests/:id/finish', async (req) => {
    const out = await retryComplete(req.principal!, req.params.id);
    return { ...out, request: await requestDetail(req.principal!, req.params.id) };
  });
}
