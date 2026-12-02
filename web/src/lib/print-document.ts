// Prints HTML a custom view made (kit printDocument), through the browser's
// print dialog, where the viewer can also Save as PDF.
//
// The page goes into a hidden frame on the CRM's own origin, so the CRM can
// call its print(). That frame is sandboxed without allow-scripts (nothing in
// the view's HTML runs), without forms or popups, and its own content policy
// lets it load nothing from outside (only inline styles and data: or blob:
// images), so a view cannot use it to send data anywhere.

const BASE_STYLE = `
  @page { margin: 0.6in; }
  * { box-sizing: border-box; }
  body { font: 11pt/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #111; margin: 0; }
  h1 { font-size: 18pt; margin: 0 0 4pt; }
  h2 { font-size: 14pt; margin: 16pt 0 6pt; }
  h3 { font-size: 12pt; margin: 12pt 0 4pt; }
  p { margin: 0 0 8pt; }
  table { width: 100%; border-collapse: collapse; margin: 6pt 0 12pt; page-break-inside: auto; }
  tr { page-break-inside: avoid; }
  th, td { border-bottom: 1px solid #ccc; padding: 4pt 6pt; text-align: left; vertical-align: top; }
  th { font-weight: 600; border-bottom: 1.5px solid #333; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  .muted { color: #666; }
  .small { font-size: 9pt; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8pt; margin: 8pt 0 12pt; }
  .stat { border: 1px solid #ccc; border-radius: 4pt; padding: 6pt 8pt; }
  .stat b { display: block; font-size: 14pt; }
  pre, code { font-family: ui-monospace, Menlo, monospace; font-size: 9pt; white-space: pre-wrap; }
  img { max-width: 100%; }
`;

const POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:";

const MAX = 5_000_000;

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);

export function printDocument(html: string, title: string): Promise<{ printed: boolean }> {
  if (typeof html !== 'string' || !html.trim()) return Promise.reject(new Error('printDocument takes the page as HTML'));
  if (html.length > MAX) return Promise.reject(new Error('printDocument takes at most 5,000,000 characters'));
  const name = (title || document.title || 'Document').slice(0, 200);
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><title>${esc(name)}</title><style>${BASE_STYLE}</style></head><body>${html}</body></html>`;
  return new Promise((resolve, reject) => {
    frame.onload = () => {
      const win = frame.contentWindow;
      if (!win) {
        frame.remove();
        reject(new Error('The page could not be prepared for printing'));
        return;
      }
      // the document title is the PDF's suggested file name in most browsers
      const before = document.title;
      document.title = name;
      try {
        win.focus();
        win.print();
        resolve({ printed: true });
      } catch (err) {
        reject(err instanceof Error ? err : new Error('The page could not be printed'));
      } finally {
        document.title = before;
        // print() waits for the dialog in most browsers; the delay covers those that do not
        setTimeout(() => frame.remove(), 60_000);
      }
    };
    document.body.appendChild(frame);
  });
}

// Saves a Blob the view made under a cleaned file name.
export function saveBlob(blob: Blob, name: string): void {
  const clean = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').trim().slice(0, 150) || 'file';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = clean;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
