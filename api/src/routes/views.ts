import type { FastifyInstance } from 'fastify';
import { pool } from '../db.js';
import { ApiError, badRequest } from '../errors.js';
import { requireScope } from '../auth.js';
import { ICON_NAMES } from '../icons.js';
import { loadSettings as loadAddressSettings } from '../address.js';
import { sameEtag, viewFrameResponse } from '../view-outside-code.js';
import {
  allowWrites, canEditViews, requireViewEdit, createView, getViewSettings, listViewErrors, listViews, loadView, logViewErrors, openView, previewSources, publishView, revertDraft, runViewQuery,
  saveDraft, setViewSetting, tryQuery, viewOut, writesAllowed, type DraftInput
} from '../views.js';
import { queryAnswer } from '../view-speed.js';

type SlugParams = { slug: string };
const isDraft = (q: { draft?: string }) => q.draft === '1' || q.draft === 'true';

export async function viewRoutes(app: FastifyInstance) {
  // The view frame (CustomView.tsx frames it): the built HTML with a
  // Content-Security-Policy header from Settings > Security > View script
  // domains (view-outside-code.ts). No sign-in: it holds no data, and the
  // page sends it everything over the bridge. Framed only by the CRM.
  // no-cache: the browser asks each time, and gets a 304 while its copy is current.
  app.get('/v1/view-frame', async (req, reply) => {
    const { html, csp, etag } = await viewFrameResponse();
    reply.header('content-security-policy', csp);
    // Google and other browser keys are restricted by website: send the CRM's address
    reply.header('referrer-policy', 'strict-origin-when-cross-origin');
    reply.header('cache-control', 'no-cache');
    reply.header('etag', etag);
    if (sameEtag(req.headers['if-none-match'], etag)) return reply.code(304).send();
    reply.type('text/html; charset=utf-8');
    return html;
  });

  // Browser keys a view may use (useBrowserKey in @pcrm/view). They are
  // public by design (restricted by website, not secret), so anyone signed
  // in gets them; server keys stay in Settings > Connections.
  app.get<{ Params: { name: string } }>('/v1/view-browser-keys/:name', async (req) => {
    requireScope(req.principal!, 'read');
    if (req.params.name !== 'google_maps') throw badRequest('unknown browser key: google_maps is the only one');
    const s = await loadAddressSettings();
    return { key: s.mapsBrowserKey, map_id: s.mapsMapId };
  });

  // Lucide icon names a view may use (for the icon picker)
  app.get('/v1/ui/icons', async (req, reply) => {
    requireScope(req.principal!, 'read');
    reply.header('cache-control', 'private, max-age=86400');
    return { results: [...ICON_NAMES].sort() };
  });

  // Views the caller can open (admins also see drafts), without code.
  app.get('/v1/views', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    return { results: (await listViews(p)).map((v) => viewOut(v, false)), can_edit: canEditViews(p) };
  });

  // What the page needs to draw a view: the compiled module and its query
  // names. ?draft=1 (admins) serves the draft.
  app.get<{ Params: SlugParams; Querystring: { draft?: string } }>('/v1/views/:slug', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const v = await loadView(pool, req.params.slug);
    return { ...openView(p, v, isDraft(req.query)), writes_allowed: await writesAllowed(v.id), preview_sources: await previewSources() };
  });

  // Someone allowed the view's record changes: nobody is asked again (0062).
  app.post<{ Params: SlugParams; Querystring: { draft?: string } }>('/v1/views/:slug/allow-writes', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    return allowWrites(p, req.params.slug, isDraft(req.query));
  });

  // The signed-in user's own settings in a view (0090): read all, write one.
  app.get<{ Params: SlugParams; Querystring: { draft?: string } }>('/v1/views/:slug/settings', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    return { settings: await getViewSettings(p, req.params.slug, isDraft(req.query)) };
  });

  app.put<{ Params: { slug: string; key: string }; Querystring: { draft?: string }; Body: { value?: unknown } }>(
    '/v1/views/:slug/settings/:key',
    async (req) => {
      const p = req.principal!;
      // the user's own preference, not CRM data: read access is enough
      requireScope(p, 'read');
      return setViewSetting(p, req.params.slug, req.params.key, req.body?.value ?? null, isDraft(req.query));
    }
  );

  // The source and queries, draft and published (those who edit views).
  app.get<{ Params: SlugParams }>('/v1/views/:slug/code', async (req) => {
    requireViewEdit(req.principal!);
    return viewOut(await loadView(pool, req.params.slug));
  });

  app.post<{ Params: { slug: string; name: string }; Querystring: { draft?: string }; Body: { params?: Record<string, unknown> } }>(
    '/v1/views/:slug/queries/:name',
    async (req, reply) => {
      const p = req.principal!;
      requireScope(p, 'read');
      // the page was closed: a query that has not started yet is dropped
      const gone = new AbortController();
      reply.raw.on('close', () => { if (!reply.raw.writableFinished) gone.abort(new ApiError(499, 'the page was closed', 'closed')); });
      return runViewQuery(p, req.params.slug, req.params.name, req.body?.params ?? {}, isDraft(req.query), gone.signal);
    }
  );

  app.post<{ Body: { name?: string; slug?: string; icon?: string; description?: string; audience?: string; source?: string; queries?: unknown } }>(
    '/v1/views',
    async (req, reply) => {
      const v = await createView(req.principal!, req.body ?? {});
      reply.code(201);
      return viewOut(v);
    }
  );

  // source or edits (find and replace in the draft), queries or set_queries / remove_queries
  app.put<{ Params: SlugParams; Body: DraftInput }>('/v1/views/:slug/draft', async (req) => {
    return viewOut(await saveDraft(req.principal!, req.params.slug, req.body ?? {}));
  });

  app.post<{ Params: SlugParams }>('/v1/views/:slug/publish', async (req) => {
    return viewOut(await publishView(req.principal!, req.params.slug));
  });

  // throws the draft away: back to the published code and queries
  app.post<{ Params: SlugParams }>('/v1/views/:slug/revert', async (req) => {
    return viewOut(await revertDraft(req.principal!, req.params.slug));
  });

  // What went wrong while the view ran in a browser, reported by the page
  // hosting it (?draft=1 for the draft). Anyone who can open the view.
  app.post<{ Params: SlugParams; Querystring: { draft?: string }; Body: { errors?: unknown } }>('/v1/views/:slug/errors', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    return logViewErrors(p, req.params.slug, isDraft(req.query), req.body?.errors);
  });

  // The reported errors (those who edit views). Default: the draft's, since it was last saved.
  app.get<{ Params: SlugParams; Querystring: { published?: string; since?: string; all?: string; limit?: string } }>(
    '/v1/views/:slug/errors',
    async (req) => {
      const q = req.query;
      return listViewErrors(req.principal!, req.params.slug, {
        published: q.published === '1' || q.published === 'true',
        since: q.since,
        all: q.all === '1' || q.all === 'true',
        limit: q.limit ? Number(q.limit) : undefined
      });
    }
  );

  // Tries SQL that is not saved anywhere, with the caller's own access (for
  // building views). At most 50 rows.
  app.post<{ Body: { sql?: string; params?: unknown; values?: Record<string, unknown> } }>('/v1/views/try-query', async (req) => {
    const p = req.principal!;
    requireViewEdit(p);
    if (typeof req.body?.sql !== 'string') throw badRequest('sql is required');
    return queryAnswer(await tryQuery(p, { ...req.body, sql: req.body.sql }));
  });
}
