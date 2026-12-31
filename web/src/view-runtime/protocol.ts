// Messages between the CRM page (pages/CustomView.tsx) and the sandboxed
// view frame (view-runtime/main.tsx). The frame has an opaque origin, so the
// page checks event.source instead of the origin; the frame answers only the
// window that sent it the init message.

export type Params = Record<string, string>;

export interface ViewInit {
  type: 'pcrm:init';
  module: string;
  queries: Record<string, { params: Record<string, string> }>;
  theme: Record<string, string>;
  mode?: 'light' | 'dark';
  me: { id: string | null; name: string | null; is_admin: boolean };
  params: Params;
  view: { id: string; name: string | null; slug: string; draft: boolean };
  // the view's "Allow snippets" setting: typing # in its text boxes offers snippets
  snippets?: boolean;
  // the CRM's own web address (https://crm.example.com, no trailing slash), for
  // links a view builds (crmUrl in the kit); the frame has no origin of its own
  crm_url?: string;
  // a full-page render_view: the frame grows to the whole view instead of the view scrolling
  full_page?: boolean;
}

// An <HtmlPreview> in the view. The frame cannot show other pages, so the CRM
// page draws a sandboxed iframe over the box the view keeps for it. html: drawn
// without scripts (srcdoc); page: a landing page by slug, as its shell shows it;
// record: <RecordTabs>, the record page's own Emails and Texts tabs, drawn by the
// page with the viewer's session (components/ViewRecordTabs.tsx). The view only
// says which record and where: it never sees what is in them.
export type RecordTab = 'emails' | 'sms';
export interface RecordTabsContent { object: string; id: string; tabs: RecordTab[] }
export type PreviewContent = { html: string } | { page: { slug: string; draft: boolean } } | { record: RecordTabsContent };

// Where a preview sits, in the frame's viewport pixels. clip: the part that is
// visible (inside the frame and every scrolling box around it); null when it
// is out of sight or something (a menu, a panel) covers it.
export interface PreviewBox {
  id: string;
  rect: { x: number; y: number; w: number; h: number };
  clip: { x: number; y: number; w: number; h: number } | null;
}

// phoneRegions and checkPhone serve the kit's PhoneInput (read only, never asked).
// Files: uploadFile gets a File or Blob (structured clone carries it across),
// fileBlob answers with a Blob, which the view shows through a blob: URL.
type BaseBridgeMethod = 'query' | 'openRecord' | 'navigate' | 'setParams' | 'createRecord' | 'updateRecord' | 'associateRecords' | 'phoneRegions' | 'checkPhone'
  // runs an automation as the viewer (api/src/automations, callable.from_views): a change, asked like createRecord
  | 'runAutomation'
  | 'uploadFile' | 'getFiles' | 'fileBlob' | 'openFile'
  // snippets for the # menu in text boxes (read only, never asked)
  | 'snippets' | 'renderSnippet'
  // the viewer's own settings in this view (never asked: their preferences, not CRM data)
  | 'getSettings' | 'setSetting'
  // the CRM's own line items editor over a deal, quote, invoice, ... (a change: asked like createRecord)
  | 'editLineItems'
  // the CRM's own Edit all and Delete all dialogs over records a view picked (the dialog is the question)
  | 'bulkEdit' | 'bulkDelete'
  // choices of a dropdown that lets users add them (a library's folders): add, rename, archive (a change: asked like createRecord)
  | 'addOption' | 'updateOption'
  // the copy buttons on code (the frame has no clipboard access; never asked: it only writes the view's own text)
  | 'copyText'
  // an object's properties as filter fields for the kit's AdvancedFilters (read only, never asked; what the viewer may see)
  | 'objectFields'
  // the CRM's own email composer over a record, started with a subject, body and attachments (the composer is the question: nothing is sent until the viewer presses Send)
  | 'composeEmail'
  // a file the view made (a CSV, a report) saved to the viewer's computer (never asked: it only hands the view's own content to the viewer)
  | 'downloadFile'
  // the browser's print dialog (and Save as PDF) over HTML the view made, drawn with no scripts and no outside requests
  | 'printDocument'
  // a sent quote's PDF (its document template, as the customer gets it) saved to the viewer's computer (never asked: they can download it on the record page)
  | 'downloadQuotePdf'
  // a browser key the CRM keeps (Settings > Google Maps), public by design (restricted by website); never asked
  | 'browserKey';
// openUrl: a web page in a new tab (external-url.ts says which); the page may ask the viewer first
export type BridgeMethod = BaseBridgeMethod | 'openUrl';

// What a view learns about a file (uploadFile's answer, getFiles' rows)
export interface ViewFile {
  id: string;
  name: string | null;
  mime_type: string | null;
  size_bytes: number | null;
}

// Where the frame sits in the CRM page's visible area, in frame pixels:
// scrollTop is how much of the frame is scrolled out of view above,
// viewportHeight the height of the visible area.
export interface Viewport {
  scrollTop: number;
  viewportHeight: number;
}

// What went wrong while the view ran; the page sends these to the API.
export interface RuntimeError {
  kind: 'crash' | 'error' | 'console' | 'query' | 'start' | 'integration';
  message: string;
  detail?: string;
  width?: number;
}

export type ToFrame =
  | ViewInit
  | { type: 'pcrm:viewport'; viewport: Viewport }
  | { type: 'pcrm:params'; params: Params }
  // the viewer switched light or dark (or an admin changed the palette): the new colours
  | { type: 'pcrm:theme'; theme: Record<string, string>; mode: 'light' | 'dark' }
  // a record was changed in the side panel openRecord opened: queries run again
  | { type: 'pcrm:records-changed' }
  // how many emails and texts the record of a <RecordTabs> (id) has, whenever that changes
  | { type: 'pcrm:record-counts'; id: string; counts: Record<RecordTab, number> }
  // how far an uploadFile call (id) has got, 0 to 1
  | { type: 'pcrm:progress'; id: number; fraction: number }
  | { type: 'pcrm:reply'; id: number; ok: true; value: unknown }
  | { type: 'pcrm:reply'; id: number; ok: false; error: { message: string; status?: number } };

export type FromFrame =
  | { type: 'pcrm:ready' }
  | { type: 'pcrm:call'; id: number; method: BridgeMethod; args: unknown[] }
  | { type: 'pcrm:height'; height: number }
  | { type: 'pcrm:error'; message: string }
  // fill: the view scrolls inside a frame as tall as the screen; long: as one long page
  | { type: 'pcrm:mode'; fill: boolean; long?: boolean }
  | { type: 'pcrm:report'; errors: RuntimeError[] }
  // previews: content when it changes (null removes one), boxes as they move
  | { type: 'pcrm:preview'; id: string; content: PreviewContent | null }
  | { type: 'pcrm:preview-boxes'; boxes: PreviewBox[] };
