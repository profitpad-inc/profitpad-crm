// The policy of the HTML a view previews (<HtmlPreview html>, drawn by
// pages/CustomView.tsx in a frame of its own). That frame would otherwise take
// the CRM page's policy, which lets images come from any https site, so a view
// could send what it read out in an image address. Its own policy, first in
// the document so it holds before anything loads, allows what the view's frame
// allows (api/src/view-outside-code.ts frameCsp) plus the CRM's public files:
// sources is the API's list (previewSources in api/src/views.ts). Only /files/
// on the CRM's own addresses, never the rest: other routes there can call out.

// https origins and wildcard hosts, or an origin's /files/; nothing that could end the directive
const SOURCE_RE = /^https:\/\/((\*\.)?[a-z0-9.-]+(:\d{1,5})?|[a-z0-9.-]+(:\d{1,5})?\/files\/)$/;

export function previewDocument(html: string, sources: unknown, ownOrigins: string[]): string {
  const given = Array.isArray(sources) ? sources.filter((s): s is string => typeof s === 'string' && SOURCE_RE.test(s)) : [];
  const src = [...new Set([...ownOrigins.filter(Boolean).map((o) => `${o}/files/`), ...given])].join(' ');
  const policy = [
    "default-src 'none'",
    `style-src 'unsafe-inline' ${src}`,
    `img-src data: blob: ${src}`,
    `font-src data: ${src}`,
    `media-src data: blob: ${src}`,
    "form-action 'none'"
  ].join('; ');
  return `<meta http-equiv="Content-Security-Policy" content="${policy}">${html}`;
}
