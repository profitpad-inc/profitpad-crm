import type { RecordTabsContent } from '../view-runtime/protocol';

// What a custom view's page (pages/CustomView.tsx) keeps about the record tabs
// and the record panel over it, apart from their own code
// (components/ViewRecordTabs.tsx, ViewRecordPanel.tsx), which brings the record
// page along and loads only when a view uses them.

export interface Place { search: string; state: unknown; key: string }
export interface HistoryState { recordTabs?: Record<string, Place>; recordPanel?: { object: string; id: string } }
// (BrowserRouter keeps a navigation's state in usr)
export const historyState = () => ((window.history.state as { usr?: HistoryState } | null)?.usr ?? null);
// what the view's own navigations carry along, so they close neither an email
// nor the record panel (ViewRecordPanel.tsx)
export const keepRecordTabs = (): HistoryState | undefined => {
  const { recordTabs, recordPanel } = historyState() ?? {};
  return recordTabs || recordPanel ? { ...(recordTabs && { recordTabs }), ...(recordPanel && { recordPanel }) } : undefined;
};

export const recordTabsKey = ({ object, id, tabs }: RecordTabsContent) => `${object}-${id}-${tabs.join('-')}`;

// their page is an editor or a preview; a list of properties says little
export const PAGE_ONLY = new Set(['views', 'landing_pages', 'forms', 'booking_pages', 'document_templates', 'email_templates', 'lists']);
