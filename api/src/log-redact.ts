import type { FastifyRequest } from 'fastify';

// What the API logs about a request. Fastify's own serializer logs the full
// URL, and the CRM keeps searches and filters in the query string (?s=,
// ?filters=), so names and emails would end up in the server's logs. Only the
// path is logged, never the query string.
export function stripQuery(url: string): string {
  const i = url.indexOf('?');
  return i < 0 ? url : `${url.slice(0, i)}?…`;
}

export function logSafeRequest(req: FastifyRequest) {
  return {
    method: req.method,
    url: stripQuery(req.url),
    hostname: req.hostname,
    remoteAddress: req.ip
  };
}
