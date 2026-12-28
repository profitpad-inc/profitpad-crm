// Which records an export holds (components/ExportModal.tsx). No imports here:
// the API's tests check this file too.

export interface ExportView {
  query?: string;
  status?: 'archived';
  // the table's filters, as its own search sends them
  filter_groups?: { filters: object[] }[];
  sorts: { property: string; direction?: 'asc' | 'desc' }[];
  // property columns shown in the view (association columns are left out)
  properties: string[];
  total: number | null;
  totalCapped?: boolean;
  picked: string[];
}

export type ExportRecords = 'view' | 'picked' | 'all';

// view: exactly what the table shows. picked: the ticked rows. all: every
// record on this side of the table (active, or archived), whatever the search and
// filters.
export function exportSearch(view: ExportView, records: ExportRecords): { status?: 'archived'; query?: string; filter_groups?: { filters: object[] }[] } {
  const status = view.status ? { status: view.status } : {};
  if (records === 'picked') return { ...status, filter_groups: [{ filters: [{ property: 'id', operator: 'in', values: view.picked }] }] };
  if (records === 'all') return status;
  return { ...status, ...(view.query ? { query: view.query } : {}), ...(view.filter_groups?.length ? { filter_groups: view.filter_groups } : {}) };
}
