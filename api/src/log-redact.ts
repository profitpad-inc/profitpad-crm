import type { FastifyRequest } from 'fastify';

// What the API logs about a request. Fastify's own serializer logs the full
// URL, and the CRM keeps searches and filters in the query string (?s=,
// ?filters=), so names and emails would end up in the server's logs. Only the
// path is logged, never the query string.
// Some public paths carry a secret instead of a sign-in (a meeting's manage
// link, a quote, a document to sign): whoever has the path can open or change
// it, so that part is not logged either. Form and booking page keys stay, they
// are on public websites.
const SECRET_PATHS = [
  /^(\/v1\/public\/booking\/manage\/)[^/]+/,
  /^(\/v1\/public\/(?:sign|quotes|invoices|unsubscribe)\/)[^/]+/,
  /^(\/v1\/public\/forms\/[^/]+\/submissions\/)[^/]+/,
  /^(\/v1\/public\/m\/[co]\/)[^/]+/,
  /^(\/v1\/hooks\/)[^/]+/,
  /^(\/files\/)[^/]+/
];

export function hidePathSecrets(path: string): string {
  for (const re of SECRET_PATHS) if (re.test(path)) return path.replace(re, '$1[hidden]');
  return path;
}

export function stripQuery(url: string): string {
  const i = url.indexOf('?');
  return i < 0 ? url : `${url.slice(0, i)}?…`;
}

export function logSafeRequest(req: FastifyRequest) {
  return {
    method: req.method,
    url: hidePathSecrets(stripQuery(req.url)),
    hostname: req.hostname,
    remoteAddress: req.ip
  };
}
