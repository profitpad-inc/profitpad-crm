import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ListPlus, RefreshCw } from 'lucide-react';
import { api, type CrmRecord } from '../lib/api';
import { money, parentTotals, setParentAmount, type ParentTotals } from '../lib/lines';
import { useApp } from '../lib/app-context';
import { Loading } from './Loading';
import { confirmDialog } from './confirm';
import { LineItemsEditor } from './LineItemsEditor';
import { useFillColumn } from '../lib/use-fill-column';
import '../editors.css';

interface QuotePreviewOut {
  template: { id: string; name: string | null } | null;
  html: string | null;
  warnings: string[];
}

// A quote's Preview tab: the quote drawn by its document template (the associated
// one, else the default), as the customer sees it on their page and in the PDF
// (GET /v1/quotes/:id/preview). Drawn again when the quote changes, or on Refresh
// (a changed line does not always touch the quote itself).
//
// Above the document: a quote with no line items gets an "Add line items"
// prompt instead of an empty document, and a quote whose amount is not its
// lines' total less its discount (the "Update amounts?" question was
// declined, or the amount was typed) says so, since the customer sees that
// amount as the total, with Recalculate to bring it in line.
// onChanged: the record after line items or the amount change here, so the
// page shows the new amount (optional; without it only the preview redraws).
export function QuotePreview({ record, onChanged }: { record: CrmRecord; onChanged?: (r: CrmRecord) => void }) {
  const { toast } = useApp();
  const [out, setOut] = useState<QuotePreviewOut | null>(null);
  const [totals, setTotals] = useState<(ParentTotals & { lines: number }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    let live = true;
    setBusy(true);
    setError(null);
    api<QuotePreviewOut>('GET', `/v1/quotes/${record.id}/preview`)
      .then((o) => live && setOut(o))
      .catch((e: Error) => live && setError(e.message))
      .finally(() => live && setBusy(false));
    // how many lines, and what the amount should be; a failure only hides the notes above the document
    Promise.all([
      parentTotals('quotes', record.id),
      api<CrmRecord>('GET', `/v1/objects/quotes/${record.id}?properties=name&associations=lines`),
    ])
      .then(([t, r]) => live && setTotals({ ...t, lines: r.associations?.lines?.length ?? 0 }))
      .catch(() => live && setTotals(null));
    return () => {
      live = false;
    };
  }, [record.id, record.properties.updated_at, nonce]);

  // the quote runs down to the bottom of the record's middle column, like a landing page preview
  const { ref: bodyRef, height: bodyHeight } = useFillColumn<HTMLDivElement>([out, error]);

  // after line items or the amount change: the page's record, then the preview
  async function changed() {
    if (onChanged) {
      try {
        onChanged(await api<CrmRecord>('GET', `/v1/objects/quotes/${record.id}`));
      } catch {
        // the preview still redraws below
      }
    }
    setNonce((n) => n + 1);
  }

  async function recalculate() {
    if (!totals) return;
    // a published quote's page shows the amount at once: ask first
    if (totals.live && !(await confirmDialog(
      `The amount becomes ${money(totals.total, totals.currency)}. This quote is live. The customer will see the new total.`,
      { title: 'Recalculate the amount?', confirmLabel: 'Recalculate' }
    ))) return;
    setBusy(true);
    try {
      await setParentAmount('quotes', record.id, totals.total);
      toast('Amount updated');
      await changed();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const noLines = totals !== null && totals.lines === 0;
  const overridden = totals !== null && totals.lines > 0 && totals.amount !== totals.total;
  const editor = editing && (
    <LineItemsEditor
      parent={{ object: 'quotes', id: record.id }}
      onClose={() => setEditing(false)}
      onSaved={() => {
        setEditing(false);
        void changed();
      }}
    />
  );

  if (!out) return error ? <div className="card"><div className="error">{error}</div></div> : <div className="card muted"><Loading /></div>;
  return (
    <div className="card">
      <div className="card-head">
        <h3>Preview</h3>
        <span className="muted small">
          {out.template
            ? <>As the customer sees it, drawn by <Link to={`/objects/document_templates/${out.template.id}`}>{out.template.name ?? 'its template'}</Link></>
            : 'No published template can draw this quote'}
        </span>
        <span style={{ flex: 1 }} />
        <button className="btn small" disabled={busy} onClick={() => setNonce((n) => n + 1)}><RefreshCw size={13} /> Refresh</button>
      </div>
      {error && <div className="error">{error}</div>}
      {out.warnings.length > 0 && <div className="callout warn small">{out.warnings.map((w) => <div key={w}>{w}</div>)}</div>}
      {overridden && (
        <div className="callout warn small quote-amount-note">
          {totals.amount === null
            ? <span>This quote has no amount yet, so the customer sees no total. The line items come to {money(totals.total, totals.currency)}{totals.discount.type ? ' less the discount' : ''}.</span>
            : (
              <span>
                The amount, {money(totals.amount, totals.currency)}, is not the line items&apos; total{totals.discount.type ? ' less the discount' : ''} ({money(totals.total, totals.currency)}).
                The customer sees {money(totals.amount, totals.currency)} as the total.
              </span>
            )}
          <button className="btn small" disabled={busy} onClick={recalculate}>Recalculate</button>
        </div>
      )}
      {noLines
        ? (
          <div className="quote-empty">
            <p>This quote has no line items yet. Add the products and services you are quoting, and the quote appears here as the customer will see it.</p>
            <button className="btn primary small" onClick={() => setEditing(true)}><ListPlus size={14} /> Add line items</button>
          </div>
        )
        : out.html
          ? (
            <div ref={bodyRef} className="landing-body" style={bodyHeight ? { height: bodyHeight } : undefined}>
              <iframe className="landing-preview" title="Quote preview" sandbox="allow-same-origin" srcDoc={out.html} />
            </div>
          )
          : <p className="muted">Publish a quote template, or pick one in the Template card, to see the quote here.</p>}
      {editor}
    </div>
  );
}
