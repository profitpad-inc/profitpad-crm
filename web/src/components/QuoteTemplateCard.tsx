import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { FileCode2 } from 'lucide-react';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { loadTemplateChoices, templateOptions, type TemplateChoice } from '../lib/templates';
import { Select } from './Select';
import { Loading } from './Loading';

// Record page card for quotes: which document template draws the quote for
// the customer (their page and the PDF). "Default (name)" associates no template,
// so the quote follows whatever the default is; another choice associates that
// template (a quote is associated with at most one, migration 0075).
export function QuoteTemplateCard({ quoteId, canEdit }: { quoteId: string; canEdit: boolean }) {
  const { toast } = useApp();
  const [templates, setTemplates] = useState<TemplateChoice[] | null>(null);
  // the associated template's id, '' when the quote uses the default
  const [associated, setAssociated] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      loadTemplateChoices('quotes'),
      api<{ results: { record_id: string }[] }>('GET', `/v1/objects/quotes/${quoteId}/associations?to_object=document_templates`)
    ]).then(([list, found]) => {
      if (cancelled) return;
      setTemplates(list);
      setAssociated(found.results[0]?.record_id ?? '');
    }).catch((err) => !cancelled && setError((err as Error).message));
    return () => { cancelled = true; };
  }, [quoteId]);

  async function pick(next: string) {
    if (associated === null || next === associated) return;
    setBusy(true);
    setError(null);
    try {
      // one template per quote: disassociate the old one first
      if (associated) await api('DELETE', `/v1/objects/quotes/${quoteId}/associations/document_templates/${associated}`);
      if (next) await api('PUT', `/v1/objects/quotes/${quoteId}/associations/document_templates/${next}`, {});
      setAssociated(next);
      toast('Template changed');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (error && templates === null) return null;
  // an associated template that is no longer published (archived, say) is not used:
  // the quote falls back to the default until another is picked
  const current = associated && templates?.some((t) => t.id === associated) ? associated : '';
  const shown = templates?.find((t) => (current ? t.id === current : t.isDefault));
  return (
    <div className="card">
      <div className="card-head">
        <span className="card-icon"><FileCode2 size={15} strokeWidth={1.75} /></span>
        <h3>Template</h3>
      </div>
      {templates === null || associated === null ? (
        <Loading className="muted small" />
      ) : (
        <>
          <Select value={current} onChange={(v) => void pick(v)} options={templateOptions(templates)}
            disabled={!canEdit || busy} aria-label="Document template" />
          <div className="muted small" style={{ marginTop: 8 }}>
            How the customer's page and the PDF look.
            {shown && <> <Link to={`/objects/document_templates/${shown.id}`}>Open {shown.name}</Link></>}
          </div>
        </>
      )}
      {error && <div className="error">{error}</div>}
    </div>
  );
}
