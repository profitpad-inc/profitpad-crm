import type { FastifyInstance } from 'fastify';
import { badRequest } from '../errors.js';
import { requireScope } from '../auth.js';
import { logEvent } from '../audit.js';
import { eraseContact, erasePreview, exportContact } from '../personal-data.js';

// A person's GDPR requests on a contact (src/personal-data.ts): what erasing
// would do, the erase, and the data export. Admins only, like permanent
// deletion; the erase and the export go in the security log with counts,
// never the person's data.
export async function personalDataRoutes(app: FastifyInstance) {
  app.get<{ Params: { id: string } }>('/v1/objects/contacts/:id/erase-preview', async (req) => {
    requireScope(req.principal!, 'admin');
    return erasePreview(req.params.id);
  });

  app.post<{ Params: { id: string }; Body: { confirm?: string } }>('/v1/objects/contacts/:id/erase', async (req) => {
    const p = req.principal!;
    requireScope(p, 'admin');
    if (req.body?.confirm !== req.params.id) throw badRequest('erasing a person cannot be undone; send {"confirm": "<contact ID>"}');
    const counts = await eraseContact(p, req.params.id);
    await logEvent(req, 'contact.erased', { target: { type: 'contact', id: req.params.id }, details: counts });
    return { erased: true, counts };
  });

  app.get<{ Params: { id: string } }>('/v1/objects/contacts/:id/personal-data', async (req, reply) => {
    const p = req.principal!;
    requireScope(p, 'admin');
    const out = await exportContact(p, req.params.id);
    await logEvent(req, 'contact.exported', { target: { type: 'contact', id: req.params.id }, details: out.counts });
    return reply
      .header('content-type', 'application/zip')
      .header('content-disposition', `attachment; filename="${out.filename}"`)
      .header('cache-control', 'no-store')
      .send(out.bytes);
  });
}
