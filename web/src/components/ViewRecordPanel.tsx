import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { X } from 'lucide-react';
import { api, getSchema, type CrmRecord, type ObjectDef } from '../lib/api';
import { useApp } from '../lib/app-context';
import { DialogsOnBody } from '../lib/dialogs-on-body';
import { displayName } from '../lib/display';
import { useLiveRecords } from '../lib/live';
import { loadAssociatedPage, PropertyList, recordLock, type Associated } from '../pages/RecordPage';
import { Loading } from './Loading';
import '../create-panel.css';
import '../record-panel.css';

// The record a click on a custom view's row or card opens (openRecord in the
// kit), beside the view: the record page's own properties, edited in place
// with the viewer's session, and Open record for the rest. The CRM page draws
// it, so every view has it and the view's code never sees the record.

export interface PanelRecord { object: string; id: string }

// their page is an editor or a preview; a list of properties says little
export const PAGE_ONLY = new Set(['views', 'landing_pages', 'forms', 'booking_pages', 'document_templates', 'email_templates', 'lists']);

// Give it a key of the object and the record.
export function ViewRecordPanel({ object, id, onClose, onChanged }: PanelRecord & { onClose: () => void; onChanged: () => void }) {
  const { objectByName } = useApp();
  const navigate = useNavigate();
  const titleId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const [schema, setSchema] = useState<ObjectDef | null>(null);
  const [record, setRecord] = useState<CrmRecord | null>(null);
  // a line's quotes: an accepted one locks it (recordLock)
  const [associated, setAssociated] = useState<Associated[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await api<CrmRecord>('GET', `/v1/objects/${encodeURIComponent(object)}/${encodeURIComponent(id)}`);
    // readable only through an @mention: the record page shows no properties then either
    if (r.via_mention) throw new Error('You do not have access to this record.');
    return r;
  }, [object, id]);
  useEffect(() => {
    let live = true;
    Promise.all([getSchema(object), load(), object === 'lines' ? loadAssociatedPage(object, id, 'quotes', 10) : null])
      .then(([s, r, quotes]) => {
        if (!live) return;
        setSchema(s);
        setRecord(r);
        if (quotes) setAssociated([quotes]);
      })
      .catch((err) => { if (live) setError((err as Error).message); });
    return () => { live = false; };
  }, [object, id, load]);
  useLiveRecords([`${object}:${id}`], () => { load().then(setRecord).catch(() => undefined); });

  // the click was in the view's frame, which keeps the keys until focus moves here
  useEffect(() => { panelRef.current?.focus({ preventScroll: true }); }, []);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Escape ends an edit or closes a menu or dialog first
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('.select-menu, .menu, .modal, .flatpickr-calendar.open, .record-panel .prop-row.editing')) return;
      close.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const label = objectByName.get(object)?.label_singular ?? 'Record';
  return (
    <DialogsOnBody.Provider value>
      <aside className="record-panel" aria-labelledby={titleId} ref={panelRef} tabIndex={-1}>
        <header className="create-panel-head">
          <div className="create-panel-title">
            <h2 id={titleId}>{record ? displayName(record.properties, record.id) : label}</h2>
            {record && <p>{label}</p>}
          </div>
          <div className="record-panel-actions">
            <button type="button" className="btn small" onClick={() => navigate(`/objects/${object}/${id}`)}>Open record</button>
            <button type="button" className="icon-btn" aria-label="Close" title="Close" onClick={onClose}><X size={18} /></button>
          </div>
        </header>
        <div className="create-panel-body list-props">
          {error ? <div className="error">{error}</div>
            : !schema || !record ? <Loading />
              : <PropertyList schema={schema} record={record} lock={recordLock(object, record, associated)}
                onSaved={(r) => { setRecord(r); onChanged(); }} />}
        </div>
      </aside>
    </DialogsOnBody.Provider>
  );
}
