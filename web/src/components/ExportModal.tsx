import { useState } from 'react';
import { Link } from 'react-router-dom';
import { History } from 'lucide-react';
import { ApiError, download, totalText, type ObjectDef } from '../lib/api';
import { Modal } from './ui';
import { Select } from './Select';
import { exportSearch, type ExportView } from '../lib/export-search';
import '../import.css';

// Export a table's records as CSV or Excel (POST /v1/objects/{object}/exports,
// logged in the export history). Records: the view's (its search, filters, sorts
// and archived), only the picked rows, or all. Columns: the view's
// properties in order, or every property. Labels as headings (and choice
// labels for dropdowns) read well and import straight back; internal names
// suit the API.

const MAX_EXPORT = 1_000_000;

const pad = (n: number) => String(n).padStart(2, '0');

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  // a large file is still being saved when click() returns
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function ExportModal({ object, view, onClose }: { object: ObjectDef; view: ExportView; onClose: () => void }) {
  const plural = object.label_plural.toLowerCase();
  const [records, setRecords] = useState<'view' | 'picked' | 'all'>(view.picked.length > 0 ? 'picked' : 'view');
  const [columns, setColumns] = useState<'view' | 'all'>('view');
  const [headings, setHeadings] = useState<'labels' | 'names'>('labels');
  const [format, setFormat] = useState<'csv' | 'xlsx'>('csv');
  const [busy, setBusy] = useState(false);
  const [bytes, setBytes] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<number | null>(null);

  const narrowed = [...(view.query ? ['search'] : []), ...(view.filter_groups?.length ? ['filters'] : [])].join(' or ');
  const filtered = !!narrowed || view.status === 'archived';

  async function run() {
    setBusy(true);
    setBytes(0);
    setError(null);
    const body: Record<string, unknown> = {
      headings, format,
      time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      sorts: view.sorts,
      ...(columns === 'view' && view.properties.length > 0 ? { properties: view.properties } : {}),
      ...exportSearch(view, records)
    };
    const d = new Date();
    const name = `${object.api_name}-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    try {
      const { blob, records: n } = await download(`/v1/objects/${object.api_name}/exports`, body, setBytes);
      // the byte order mark makes Excel read the file as UTF-8
      save(format === 'csv' ? new Blob(['\ufeff', blob], { type: 'text/csv;charset=utf-8' }) : blob, `${name}.${format}`);
      setDone(n ?? 0);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const count = records === 'picked' ? view.picked.length : records === 'view' ? view.total : null;

  return (
    <Modal
      title={`Export ${plural}`}
      onClose={onClose}
      locked={busy}
      className="export-modal"
      footer={done === null ? (
        <>
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn primary" onClick={() => void run()} disabled={busy}>{busy ? (bytes > 1024 ** 2 ? `Exporting… ${Math.round(bytes / 1024 ** 2).toLocaleString()} MB` : 'Exporting…') : 'Export'}</button>
        </>
      ) : (
        <>
          <Link className="btn" to={`/settings/imports?tab=exports&object=${object.api_name}`}><History size={16} /> Export history</Link>
          <button className="btn primary" onClick={onClose}>Done</button>
        </>
      )}
    >
      {error && <div className="error">{error}</div>}
      {done !== null ? (
        <p>Exported {done.toLocaleString()} {done === 1 ? 'record' : 'records'}. The file is in your downloads.</p>
      ) : (
        <div className="export-form">
          <label className="field">
            <span>Records</span>
            <Select
              value={records} onChange={(v) => setRecords(v as typeof records)} aria-label="Records"
              options={[
                ...(view.picked.length > 0 ? [{ value: 'picked', label: `The ${view.picked.length.toLocaleString()} picked ${view.picked.length === 1 ? 'row' : 'rows'}` }] : []),
                { value: 'view', label: filtered ? `This view's records${view.total !== null ? ` (${totalText(view.total, view.totalCapped)})` : ''}` : `All ${plural}${view.total !== null ? ` (${totalText(view.total, view.totalCapped)})` : ''}` },
                ...(narrowed ? [{ value: 'all', label: `All ${view.status === 'archived' ? 'archived ' : ''}${plural}, without the ${narrowed}` }] : [])
              ]}
            />
          </label>
          <label className="field">
            <span>Columns</span>
            <Select
              value={columns} onChange={(v) => setColumns(v as typeof columns)} aria-label="Columns"
              options={[{ value: 'view', label: 'The columns in this view' }, { value: 'all', label: 'Every property' }]}
            />
          </label>
          <label className="field">
            <span>Heading row</span>
            <Select
              value={headings} onChange={(v) => setHeadings(v as typeof headings)} aria-label="Heading row"
              options={[{ value: 'labels', label: 'Labels (easy to read, imports back)' }, { value: 'names', label: 'Internal names and values (for the API)' }]}
            />
          </label>
          <label className="field">
            <span>Format</span>
            <Select
              value={format} onChange={(v) => setFormat(v as typeof format)} aria-label="Format"
              options={[{ value: 'csv', label: 'CSV' }, { value: 'xlsx', label: 'Excel (.xlsx)' }]}
            />
          </label>
          {count !== null && (count > MAX_EXPORT || (records === 'view' && view.totalCapped)) && <p className="muted small">Only the first {MAX_EXPORT.toLocaleString()} records are exported.</p>}
          {format === 'xlsx' && <p className="muted small">Excel holds up to 32,767 characters in a cell, so longer text is cut. CSV keeps all of it.</p>}
          {(count ?? 0) > 50_000 && <p className="muted small">This is a large export. Keep this page open until it is done.</p>}
          <p className="muted small">Every record gets its Record ID first. Exports are listed in Settings &gt; Imports and exports.</p>
        </div>
      )}
    </Modal>
  );
}
