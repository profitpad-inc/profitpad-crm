import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Copy, ExternalLink, Globe } from 'lucide-react';
import { API_BASE, api, can, type CrmRecord } from '../lib/api';
import { useApp } from '../lib/app-context';
import { StatusPill } from './settings';
import { localToday } from './DatePicker';
import { confirmDialog } from './confirm';
import { pendingEdits } from '../lib/pending-edits';
import { BOOKING_HEIGHT, formHeight } from '../lib/embed-height';

// Record page card for quotes, invoices, forms and booking pages: Publish
// (quote to Sent, invoice to Open, form and booking page to Published, making
// the link if there is none), the customer-facing link (/p/quote/#key,
// /p/invoice/#key, /p/form/#key, /p/book/#key), plus the embed snippet for
// forms and booking pages. Each can also have an address the user picks
// (slug, /p/book/#intro-call), used in its link and snippet.
const PUBLISHED: Record<string, string> = { quotes: 'sent', invoices: 'open', forms: 'published', booking_pages: 'published' };
const PATH: Record<string, string> = { quotes: 'quote', invoices: 'invoice', forms: 'form', booking_pages: 'book' };
const SLUG_EXAMPLE: Record<string, string> = { quotes: 'acme-roof-quote', invoices: 'acme-invoice-1042', forms: 'contact-us', booking_pages: 'intro-call' };

export function PublicLinkCard({ object, record, onChanged }: {
  object: 'quotes' | 'invoices' | 'forms' | 'booking_pages'; record: CrmRecord; onChanged: (r: CrmRecord) => void;
}) {
  const { me, toast } = useApp();
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const savedSlug = typeof record.properties.slug === 'string' ? record.properties.slug : '';
  const [slug, setSlug] = useState(savedSlug);
  useEffect(() => setSlug(savedSlug), [savedSlug]);
  // forms have no random key: their page address is made with the form and only
  // ever changed, never removed (migration 0204)
  const isForm = object === 'forms';
  const publicKey = !isForm && typeof record.properties.public_key === 'string' ? record.properties.public_key : null;
  // what goes after the # in links and snippets: the slug when there is one
  const key = savedSlug || publicKey;
  const status = Array.isArray(record.properties.status) ? record.properties.status[0] : record.properties.status;
  const isQuote = object === 'quotes';
  const isInvoice = object === 'invoices';
  // quotes and invoices: a link for one customer, no embed snippet
  const isDoc = isQuote || isInvoice;
  const isBooking = object === 'booking_pages';
  const pageUrl = key ? `${window.location.origin}/p/${PATH[object]}/#${key}` : null;
  const kind = isQuote ? 'quote' : isInvoice ? 'invoice' : isBooking ? 'booking page' : 'form';
  const isDraft = !status || status === 'draft';
  // a quote whose expiration date has passed can't be published (the API refuses it too)
  const expiration = isQuote && typeof record.properties.expiration_date === 'string' ? record.properties.expiration_date.slice(0, 10) : null;
  const expired = !!expiration && expiration < localToday();
  const [busy, setBusy] = useState(false);
  // kept free on the website until the form is drawn there
  const [height, setHeight] = useState<number | null>(null);
  const shownForm = isForm && savedSlug && status === 'published' ? savedSlug : null;
  const formContent = isForm ? JSON.stringify([record.properties.definition, record.properties.html]) : null;
  useEffect(() => {
    setHeight(null);
    if (!shownForm) return;
    let current = true;
    formHeight(shownForm).then((h) => { if (current) setHeight(h); }, () => undefined);
    return () => { current = false; };
  }, [shownForm, formContent]);
  const room = isBooking ? BOOKING_HEIGHT : height;
  const snippet = key && !isDoc
    ? `<div data-pcrm-${isBooking ? 'booking' : 'form'}="${key}"${room ? ` style="min-height:${room}px"` : ''}></div>\n<script src="${window.location.origin}/p/embed.js" async></script>`
    : null;

  async function saveSlug() {
    setError(null);
    try {
      onChanged(await api<CrmRecord>('PATCH', `/v1/objects/${object}/${record.id}`, { properties: { slug: slug.trim().toLowerCase() || null } }));
      toast(slug.trim() ? 'Address saved' : 'Address removed');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function generate() {
    if (publicKey && !(await confirmDialog(isDoc || isBooking
      ? 'The current link stops working for anyone who has it.'
      : 'Websites that embed this form stop working until their snippet is updated.',
    { title: isDoc || isBooking ? 'Make a new link?' : 'Make a new key?', confirmLabel: isDoc || isBooking ? 'Make a new link' : 'Make a new key', danger: true }))) return;
    setError(null);
    try {
      const res = await api<{ public_key: string }>('POST', `/v1/objects/${object}/${record.id}/public-link`);
      onChanged({ ...record, properties: { ...record.properties, public_key: res.public_key } });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  // makes the link first when there is none, then sets the published status.
  // A quote or invoice is a document for one customer, so it asks first.
  async function publish() {
    if (expired) return;
    if (isDoc && !(await confirmDialog(`Customers with the link will be able to open this ${kind}.`, { title: `Publish this ${kind}?`, confirmLabel: 'Publish' }))) return;
    setError(null);
    setBusy(true);
    try {
      let props = record.properties;
      if (!isForm && !publicKey && !savedSlug) {
        const res = await api<{ public_key: string }>('POST', `/v1/objects/${object}/${record.id}/public-link`);
        props = { ...props, public_key: res.public_key };
        onChanged({ ...record, properties: props });
      }
      // unsaved changes in the page's editor (booking pages) are saved with it, and checked as they will be
      const pending = pendingEdits(object, record.id);
      onChanged(await api<CrmRecord>('PATCH', `/v1/objects/${object}/${record.id}`, { properties: { ...pending, status: PUBLISHED[object] } }));
      toast(`${isQuote ? 'Quote' : isInvoice ? 'Invoice' : isBooking ? 'Booking page' : 'Form'} published`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // Back to draft: the link stays, but the customer's page stops opening it
  // until it is published again. Only while the customer has not answered
  // (a sent quote, an open invoice); accepted, paid and the rest stay as they are.
  const canUnpublish = (isQuote && status === 'sent') || (isInvoice && status === 'open');
  async function unpublish() {
    if (!(await confirmDialog(`The customer's link stops opening this ${kind} until you publish it again.`, { title: `Unpublish this ${kind}?`, confirmLabel: 'Unpublish' }))) return;
    setError(null);
    setBusy(true);
    try {
      onChanged(await api<CrmRecord>('PATCH', `/v1/objects/${object}/${record.id}`, { properties: { status: 'draft' } }));
      toast(`${isQuote ? 'Quote' : 'Invoice'} unpublished, back to draft`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      setError('Could not copy; select the text and copy it instead.');
    }
  }

  // drafts get the Publish button; other statuses that hide the page (void, archived, ...) say so
  const live = isQuote ? !isDraft : isInvoice ? status === 'open' || status === 'paid' : status === 'published';
  const hint = isDraft
    ? `Customers can open the link once the ${kind} is published.`
    : !live ? `Customers cannot open the link while the ${kind} is ${String(status).replace(/_/g, ' ')}.` : null;

  return (
    <div className="card public-link">
      <div className="card-head">
        <span className="card-icon"><Globe size={15} strokeWidth={1.75} /></span>
        <h3>{isDoc ? 'Customer link' : isBooking ? 'Booking link' : 'Public form'}</h3>
        <span className="push-right">
          {/* published but with no key or address yet: nobody can open it, so it never reads "Live" */}
          <StatusPill tone={isDraft || (!key && !live) ? 'off' : live && key ? 'on' : 'warn'}>
            {isDraft ? 'Draft' : !key ? (live ? 'Published, no link yet' : isDoc || isBooking ? 'No link' : 'No key') : live ? 'Live' : 'Hidden'}
          </StatusPill>
        </span>
      </div>
      {isDraft && (
        <div className="public-link-publish">
          <span className="small">{expired
            ? 'The expiration date has passed. Set a new expiration date to publish this quote.'
            : `Publish so customers can open the ${kind}.`}</span>
          <button className="btn primary small" onClick={publish} disabled={busy || expired}>{busy ? 'Publishing…' : 'Publish'}</button>
        </div>
      )}
      <label className="field">
        <span>Page address</span>
        <div className="public-link-row slug">
          <span className="public-link-prefix">/p/{PATH[object]}/#</span>
          <input value={slug} placeholder={SLUG_EXAMPLE[object]} maxLength={60} aria-label="Page address"
            onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'))}
            onKeyDown={(e) => e.key === 'Enter' && slug !== savedSlug && !(isForm && !slug.trim()) && saveSlug()} />
          {slug !== savedSlug && <button className="btn small" onClick={saveSlug} disabled={isForm && !slug.trim()}>Save</button>}
        </div>
        {isForm && <div className="small muted">Change it to change the form's link. Pages and websites that use the old address stop showing the form until their link or snippet is updated.</div>}
        {isDoc && <div className="small muted">Optional. Anyone who knows or guesses this address can open the {kind}; leave it empty to share only the random link.</div>}
      </label>
      {!key && <div className="muted small">{isDoc ? `No link yet. Publish, or make one to share this ${kind} with the customer.` : isBooking ? 'No link yet. Publish, or make one to share this booking page.' : 'No page address yet. Give it one above to host or embed this form.'}</div>}
      {pageUrl && (
        <div className="public-link-row url">
          <input readOnly value={pageUrl} onFocus={(e) => e.target.select()} aria-label="Link" />
          <button className="icon-btn" onClick={() => copy(pageUrl, 'link')} aria-label="Copy link"><Copy size={15} /></button>
          <a className="icon-btn" href={pageUrl} target="_blank" rel="noreferrer" aria-label="Open link"><ExternalLink size={15} /></a>
        </div>
      )}
      {snippet && (
        <>
          <div className="public-link-label">Embed on a website</div>
          <textarea readOnly className="public-link-snippet" value={snippet} rows={3} onFocus={(e) => e.target.select()} aria-label="Embed snippet" />
          <div className="small muted">
            The website must be listed under {can(me, 'integrations') ? <Link to="/settings/embed-domains">Embed domains</Link> : 'Embed domains'} in Settings.
          </div>
        </>
      )}
      {hint && <div className="small muted">{hint}</div>}
      {error && <div className="error">{error}</div>}
      <div className="public-link-actions">
        {!savedSlug && !isForm && (
          <button className="btn small" onClick={generate}>{publicKey ? (isDoc || isBooking ? 'New link' : 'New key') : (isDoc || isBooking ? 'Make link' : 'Make key')}</button>
        )}
        {snippet && <button className="btn small" onClick={() => copy(snippet, 'snippet')}>Copy snippet</button>}
        {key && isQuote && status && status !== 'draft' && <a className="btn small" href={`${API_BASE}/v1/public/quotes/${encodeURIComponent(key)}/pdf`}>PDF</a>}
        {canUnpublish && <button className="btn small" onClick={unpublish} disabled={busy}>Unpublish</button>}
        {copied && <span className="small muted" role="status">Copied</span>}
      </div>
    </div>
  );
}
