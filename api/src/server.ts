import Fastify, { type FastifyError } from 'fastify';
import cors from '@fastify/cors';
import scalar from '@scalar/fastify-api-reference';
import { calmLog, databaseLost, noteLost, pool } from './db.js';
import { ApiError, fromPg } from './errors.js';
import { authenticate, browserOrigins } from './auth.js';
import { ssoRoutes } from './sso.js';
import { userPhotoRoutes } from './user-photos.js';
import { emailReadRoutes } from './email-reads.js';
import { buildOpenApi } from './openapi.js';
import { docsCss, docsScript } from './docs-theme.js';
import { startCalcWorker } from './calc-worker.js';
import { onlyReads, readingRequest } from './registry.js';
import { recordRoutes } from './routes/records.js';
import { schemaRoutes } from './routes/schema.js';
import { adminRoutes } from './routes/admin.js';
import { uiRoutes } from './routes/ui.js';
import { userRoutes } from './routes/users.js';
import { userConnectionRoutes } from './routes/user-connections.js';
import { allowedOrigins, publicRoutes } from './routes/public.js';
import { phoneRoutes } from './routes/phone.js';
import { startSmsStatusCheck } from './sms/status-check.js';
import { startWhatsAppCheck } from './sms/whatsapp-health.js';
import { channelRoutes, handleSignal } from './sms/channel-routes.js';
import { smsRoutes } from './sms/routes.js';
import { startSignal } from './sms/signal.js';
import { startSignalVersionCheck } from './sms/signal-version.js';
import { startSaveMedia } from './sms/save-media.js';
import { startScheduledTexts } from './sms/scheduled.js';
import { startCallCheck } from './calling/check.js';
import { callingRoutes } from './calling/routes.js';
import { startSummaries } from './calling/summaries.js';
import { startTranscripts } from './calling/transcripts.js';
import { noteRequest } from './idle.js';
import { bookingRoutes } from './routes/booking.js';
import { rotationRoutes } from './rotations/routes.js';
import { territoryRoutes } from './territories/routes.js';
import { calendarRoutes } from './calendar/connect.js';
import { meetingAdminRoutes } from './calendar/admin.js';
import { startCalendarWorker } from './calendar/meetings.js';
import { paymentRoutes } from './routes/payments.js';
import { oauthRoutes } from './oauth.js';
import { mcpOriginAllowed, mcpRoutes } from './mcp.js';
import { BRAND_PATHS, brandRoutes } from './brand.js';
import { fileRoutes, startFileSweeper } from './files.js';
import { viewRoutes } from './routes/views.js';
import { landingPageRoutes, landingPageShellRoutes } from './routes/landing-pages.js';
import { pageViewRoutes } from './routes/page-views.js';
import { surveyRoutes } from './routes/surveys.js';
import { personalDataRoutes } from './routes/personal-data.js';
import { packageRoutes } from './routes/packages.js';
import { optionListRoutes } from './routes/option-lists.js';
import { templateRoutes } from './routes/templates.js';
import { webhookRoutes } from './routes/webhooks.js';
import { startWebhookWorker } from './webhooks.js';
import { cardScanRoutes } from './card-scan.js';
import { snippetRoutes } from './snippets.js';
import { keyboardShortcutRoutes } from './keyboard-shortcuts.js';
import { knowledgeRoutes } from './knowledge.js';
import { commentRoutes } from './comments.js';
import { addressRoutes } from './address.js';
import { currencyRoutes, startCurrencyScheduler } from './currency.js';
import { calcSettingsRoutes } from './calc-settings.js';
import { liveRoutes, startLiveListener } from './live.js';
import { mailboxRoutes } from './mailbox/routes.js';
import { startMailWorker } from './mailbox/send.js';
import { startBookingEmailSweeper } from './calendar/booking-emails.js';
import { startBookingTextWorker } from './calendar/booking-texts.js';
import { startMailSyncWorker } from './mailbox/sync.js';
import { notificationRoutes } from './notifications/routes.js';
import { startNotificationEmailWorker } from './notifications/emails.js';
import { startSigningSweep } from './signing.js';
import { startSigningReminders } from './signing-reminders.js';
import { signingRoutes } from './routes/signing.js';
import { emailRoutes } from './routes/email.js';
import { startEmailWorker } from './email/campaigns.js';
import { bulkJobRoutes, startBulkJobWorker } from './bulk-jobs.js';
import { listRoutes } from './routes/lists.js';
import { startListWorker } from './lists/worker.js';
import { syncStrictMode, verifyDbLogin } from './strict-mode.js';
import { strictModeRoutes } from './routes/security.js';
import { updateRoutes } from './update.js';
import { maintenanceRoutes, startMaintenance } from './maintenance.js';
import { logSafeRequest } from './log-redact.js';
import { accessLogRoutes, startAccessLogPurge } from './access-log.js';
import { startReportingScopeRefresh } from './reporting-scope.js';
import { startImportSweep } from './import-sweep.js';
import { startSecurityAlerts } from './security-alerts.js';
import { breakGlassRoutes } from './break-glass.js';
import { allowRequest, limitBucket } from './rate-limit.js';
import { automationRoutes } from './automations/routes.js';
import { inboundHookRoutes } from './automations/webhook-sources.js';
import { startAutomationWorker } from './automations/engine.js';
import { startHistoryJobs } from './automations/history.js';
import { setAutomationApp } from './automations/runtime.js';
import { stopSandboxes } from './automations/sandbox.js';
import { ensureAutomationUser } from './automations/user.js';
import { applySandboxSettings, SANDBOX_MODE, trackSandboxSender } from './sandbox-mode.js';
import { ensureExamples } from './automations/examples.js';

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';
const docsPublic = process.env.DOCS_PUBLIC === 'true';

export async function buildApp() {
  // trustProxy: behind nginx, so req.protocol reflects https (used in the OpenAPI server URL)
  // logs never carry query strings: searches (?s=) and filters hold names and
  // emails (log-redact.ts)
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info', serializers: { req: logSafeRequest } }, bodyLimit: 20 * 1024 * 1024, trustProxy: process.env.TRUST_PROXY === 'true' });

  // accept an empty body with content-type json (common on DELETE and action POSTs)
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    if (body === '') return done(null, undefined);
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(new ApiError(400, 'request body is not valid JSON', 'invalid_request'), undefined);
    }
  });

  // OAuth token, registration and consent requests are form-encoded
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });

  // Registered before the auth hook so preflight requests are answered without a key.
  const appCors = {
    origin: browserOrigins.length ? browserOrigins : false,
    // the UI sends its session cookie
    credentials: true,
    // QUERY: record searches (routes/records.ts)
    methods: ['GET', 'QUERY', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['authorization', 'content-type'],
    maxAge: 600
  };
  await app.register(cors, {
    // Public pages (/v1/public/) are also called from the websites in the
    // forms allowlist, never with cookies.
    delegator: (req, callback) => {
      const path = req.url?.split('?')[0] ?? '';
      // OAuth discovery and token endpoints serve apps from any origin, never with cookies
      if (path.startsWith('/.well-known/') || ['/oauth/token', '/oauth/register', '/oauth/revoke'].includes(path)) {
        return callback(null, { origin: true, credentials: false, methods: ['GET', 'POST'], allowedHeaders: ['content-type', 'authorization'], maxAge: 600 });
      }
      // browser-based MCP clients only from MCP_ALLOWED_ORIGINS (mcp.ts)
      if (path === '/mcp') {
        const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
        return callback(null, {
          origin: origin && mcpOriginAllowed(origin) ? origin : false,
          credentials: false,
          methods: ['GET', 'POST', 'DELETE'],
          allowedHeaders: '*',
          exposedHeaders: ['www-authenticate', 'mcp-session-id', 'mcp-protocol-version'],
          maxAge: 600
        });
      }
      if (!path.startsWith('/v1/public/')) return callback(null, appCors);
      allowedOrigins().then(
        (allowed) => callback(null, {
          origin: typeof req.headers.origin === 'string' && allowed.has(req.headers.origin) ? req.headers.origin : false,
          credentials: false,
          methods: ['GET', 'POST'],
          allowedHeaders: ['content-type'],
          maxAge: 600
        }),
        (err) => callback(err)
      );
    }
  });

  // Security headers on every response. JSON never needs to load anything, so
  // it gets a CSP that blocks everything; the docs page and quote PDFs keep
  // only frame-ancestors (nothing may frame the API).
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.protocol === 'https') reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    reply.header('x-content-type-options', 'nosniff');
    // pages that post forms to themselves set their own (oauth.ts): under
    // no-referrer browsers send Origin: null on a form POST
    if (!reply.hasHeader('referrer-policy')) reply.header('referrer-policy', 'no-referrer');
    // landing pages may be framed (their own frame-ancestors, landing-pages.ts)
    // and the view frame (its own frame-ancestors, view-outside-code.ts)
    if (!req.url.startsWith('/v1/public/pages/') && !req.url.startsWith('/p/page/') && !/^\/v1\/view-frame(\?|$)/.test(req.url)) reply.header('x-frame-options', 'DENY');
    const type = String(reply.getHeader('content-type') ?? '');
    // stored files set their own (a sandbox, files.ts)
    if (!reply.hasHeader('content-security-policy')) {
      reply.header('content-security-policy', type.includes('json') ? "default-src 'none'; frame-ancestors 'none'" : "frame-ancestors 'none'");
    }
    return payload;
  });

  // the docs page gets the sidebar accordion script (docs-theme.ts); deep
  // links re-send the /docs/ page, which already has it
  app.addHook('onSend', async (req, reply, payload) => {
    if (typeof payload !== 'string' || !req.url.startsWith('/docs')) return payload;
    if (!String(reply.getHeader('content-type') ?? '').includes('text/html')) return payload;
    if (payload.includes('data-pcrm-docs-accordion')) return payload;
    return payload.includes('</body>') ? payload.replace('</body>', `${docsScript}</body>`) : payload + docsScript;
  });

  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'OPTIONS') return;
    const path = req.url.split('?')[0];
    noteRequest(path);
    const bucket = limitBucket(path);
    if (bucket && !allowRequest(bucket, req.ip)) {
      return reply.code(429).header('retry-after', '60').send({ error: 'rate_limited', message: 'too many sign-in attempts from this address, try again in a minute' });
    }
    if (path === '/health' || BRAND_PATHS.has(path)) return;
    // sign-in routes handle their own cookies
    if (path.startsWith('/v1/auth/')) return;
    // calendar connect callbacks check the session themselves (calendar/connect.ts)
    if (/^\/v1\/calendar\/[a-z]+\/callback$/.test(path)) return;
    // Stripe signs its webhook calls (routes/payments.ts)
    if (path === '/v1/stripe/webhook') return;
    // Postmark calls with basic auth, checked by the route (routes/email.ts)
    if (path === '/v1/postmark/webhook' || path === '/v1/postmark/inbound') return;
    // Twilio signs its calls, checked by the routes (sms/routes.ts)
    if (path === '/v1/twilio/inbound' || path === '/v1/twilio/status') return;
    // and calls (calling/routes.ts)
    if (path.startsWith('/v1/twilio/voice/')) return;
    // customer-facing quote and form pages find records by their public key or page address
    if (path.startsWith('/v1/public/')) return;
    // inbound webhook sources check their own secret (automations/webhook-sources.ts)
    if (req.method === 'POST' && path.startsWith('/v1/hooks/')) return;
    // the custom view frame holds no data (routes/views.ts)
    if ((req.method === 'GET' || req.method === 'HEAD') && path === '/v1/view-frame') return;
    // landing page shells at /p/page/<slug> (routes/landing-pages.ts)
    if ((req.method === 'GET' || req.method === 'HEAD') && path.startsWith('/p/page/')) return;
    // OAuth (oauth.ts) and the MCP server (mcp.ts, OAuth tokens only) check their own callers
    if (path.startsWith('/oauth/') || path.startsWith('/.well-known/') || path === '/mcp') return;
    // stored files: signed links carry their own permission, public links need none (files.ts)
    if ((req.method === 'GET' || req.method === 'HEAD') && (/^\/v1\/files\/[0-9a-f]{10}\/raw$/.test(path) || path.startsWith('/files/'))) return;
    // A visitor opening the bare domain in a browser lands on the docs
    if (path === '/' && !req.headers.authorization) return reply.redirect('/docs', 302);
    if (docsPublic && (path === '/v1/openapi.json' || path.startsWith('/docs'))) return;
    req.principal = await authenticate(req);
  });

  // a request that only reads asks for the schema version once (registry.ts)
  app.addHook('preHandler', (req, reply, done) => {
    const end = readingRequest(!!req.principal && onlyReads(req.method, req.routeOptions.url), done);
    reply.raw.once('close', end);
  });

  app.setErrorHandler((err: FastifyError, req, reply) => {
    const mapped = err instanceof ApiError ? err : fromPg(err);
    if (databaseLost(err)) noteLost(err);
    if (mapped) {
      reply.code(mapped.status).send({ error: mapped.code, message: mapped.message, details: mapped.details });
      return;
    }
    if (err.statusCode && err.statusCode < 500) {
      reply.code(err.statusCode).send({ error: 'invalid_request', message: err.message });
      return;
    }
    req.log.error(err);
    reply.code(500).send({ error: 'internal', message: 'internal error' });
  });

  app.get('/health', async () => {
    await pool.query('select 1');
    return { ok: true };
  });

  app.get('/v1/openapi.json', async (req) => buildOpenApi(`${req.protocol}://${req.headers.host}`));

  await app.register(scalar, {
    routePrefix: '/docs',
    configuration: {
      url: '/v1/openapi.json',
      title: 'ProfitPad CRM API',
      theme: 'default',
      layout: 'modern',
      customCss: docsCss,
      defaultOpenAllTags: false,
      hideClientButton: true,
      metaData: { title: 'ProfitPad CRM API' },
      // brand.ts serves it on the API too
      favicon: '/favicon.svg',
      // short, path-based links: /docs/tag/contacts/list-contacts instead of
      // #tag/contacts/GET/v1/records/contacts
      pathRouting: { basePath: '/docs' },
      generateTagSlug: (tag: { name?: string }) =>
        (tag.name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
      generateOperationSlug: (op: { summary?: string; operationId?: string; method: string; path: string }) =>
        (op.summary ?? op.operationId ?? `${op.method}-${op.path}`).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    }
  });
  // with path routing, deep links like /docs/tag/contacts/list-contacts must
  // also serve the docs page (Scalar's own assets under /docs are matched first)
  app.get('/docs/*', async (_req, reply) => {
    const page = await app.inject({ method: 'GET', url: '/docs/' });
    // the page references its script relatively (js/scalar.js); make it absolute
    reply.type('text/html; charset=utf-8').send(page.body.replace(/(src|href)="(?!\/|https?:|data:|#)/g, '$1="/docs/'));
  });
  // the public sandbox: nothing in it is for search engines (nginx in front
  // also sends this for the UI's own files), and email goes only to the
  // signed-in person (sandbox-mode.ts)
  if (SANDBOX_MODE) {
    app.addHook('onSend', async (_req, reply, payload) => {
      reply.header('x-robots-tag', 'noindex, nofollow, noarchive');
      return payload;
    });
  }
  trackSandboxSender(app);
  await app.register(schemaRoutes);
  await app.register(recordRoutes);
  await app.register(adminRoutes);
  await app.register(uiRoutes);
  await app.register(ssoRoutes);
  await app.register(userRoutes);
  await app.register(userConnectionRoutes);
  await app.register(userPhotoRoutes);
  await app.register(emailReadRoutes);
  await app.register(publicRoutes);
  await app.register(signingRoutes);
  await app.register(phoneRoutes);
  await app.register(smsRoutes);
  await app.register(channelRoutes);
  await app.register(callingRoutes);
  await app.register(bookingRoutes);
  await app.register(rotationRoutes);
  await app.register(territoryRoutes);
  await app.register(calendarRoutes);
  await app.register(meetingAdminRoutes);
  await app.register(paymentRoutes);
  await app.register(oauthRoutes);
  await app.register(mcpRoutes);
  await app.register(brandRoutes);
  await app.register(fileRoutes);
  await app.register(viewRoutes);
  await app.register(landingPageRoutes);
  await app.register(pageViewRoutes);
  await app.register(surveyRoutes);
  await app.register(personalDataRoutes);
  await app.register(landingPageShellRoutes);
  await app.register(packageRoutes);
  await app.register(optionListRoutes);
  await app.register(templateRoutes);
  await app.register(webhookRoutes);
  await app.register(cardScanRoutes);
  await app.register(addressRoutes);
  await app.register(currencyRoutes);
  await app.register(calcSettingsRoutes);
  await app.register(snippetRoutes);
  await app.register(keyboardShortcutRoutes);
  await app.register(knowledgeRoutes);
  await app.register(commentRoutes);
  await app.register(liveRoutes);
  await app.register(mailboxRoutes);
  await app.register(notificationRoutes);
  await app.register(emailRoutes);
  await app.register(bulkJobRoutes);
  await app.register(listRoutes);
  await app.register(strictModeRoutes);
  await app.register(updateRoutes);
  await app.register(maintenanceRoutes);
  await app.register(accessLogRoutes);
  await app.register(breakGlassRoutes);
  await app.register(automationRoutes);
  await app.register(inboundHookRoutes);
  setAutomationApp(app);
  return app;
}

const app = await buildApp();
if (process.argv.includes('--check')) {
  await (await import('./start-check.js')).checkStart(app);
  console.log('the API can start');
  process.exit(0);
}
await verifyDbLogin(app.log);
await syncStrictMode(app.log);
const log = calmLog(app.log);
const worker = startCalcWorker(log);
const stopFileSweeper = startFileSweeper(log);
const stopWebhooks = startWebhookWorker(log);
const stopBookingEmails = startBookingEmailSweeper(log);
const stopBookingTexts = startBookingTextWorker(log);
const stopCurrencies = startCurrencyScheduler(log);
const stopLive = startLiveListener(log);
const stopMail = startMailWorker(log);
const stopMailSync = startMailSyncWorker(log);
const stopCalendars = startCalendarWorker(log);
const stopNotificationEmails = startNotificationEmailWorker(log);
const stopSigningSweep = startSigningSweep(log);
const stopSigningReminders = startSigningReminders(log);
const stopEmail = startEmailWorker(log);
const stopSmsStatusCheck = startSmsStatusCheck(log);
const stopWhatsAppCheck = startWhatsAppCheck(log);
const stopScheduledTexts = startScheduledTexts(log);
const stopSaveMedia = startSaveMedia(log);
const stopSignal = startSignal(log, handleSignal);
const stopSignalVersionCheck = startSignalVersionCheck(log);
const stopCallCheck = startCallCheck(log);
const stopTranscripts = startTranscripts(log);
const stopSummaries = startSummaries(log);
const stopBulkJobs = startBulkJobWorker(log);
const stopMaintenance = startMaintenance(log);
const stopLists = startListWorker(log);
const stopAccessLogPurge = startAccessLogPurge(log);
const stopReportingScope = startReportingScopeRefresh(log);
const stopImportSweep = startImportSweep(log);
const stopSecurityAlerts = startSecurityAlerts(log);
await ensureAutomationUser().catch((err) => log.error(err, 'could not create the automation user'));
await ensureExamples(log).catch((err) => log.error(err, 'could not add the example automations'));
await applySandboxSettings(log).catch((err) => log.error(err, 'could not set up the sandbox'));
const stopAutomations = startAutomationWorker(log);
const stopAutomationHistory = startHistoryJobs(log);
const shutdown = async () => {
  const automationsStopped = stopAutomations();
  stopMaintenance();
  stopAutomationHistory();
  stopSandboxes();
  clearInterval(worker);
  stopFileSweeper();
  stopWebhooks();
  stopBookingEmails();
  stopBookingTexts();
  stopCurrencies();
  stopLive();
  stopMail();
  stopMailSync();
  stopCalendars();
  stopNotificationEmails();
  stopSigningSweep();
  stopSigningReminders();
  stopEmail();
  stopSmsStatusCheck();
  stopWhatsAppCheck();
  stopSignalVersionCheck();
  stopScheduledTexts();
  stopSaveMedia();
  stopSignal();
  stopCallCheck();
  stopTranscripts();
  stopSummaries();
  stopBulkJobs();
  stopLists();
  stopAccessLogPurge();
  stopReportingScope();
  stopImportSweep();
  stopSecurityAlerts();
  // the batch in progress (up to 8 seconds) first, while people are still answered
  await automationsStopped;
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
await app.listen({ port, host });
