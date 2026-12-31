import { BACK_TRAIL, useCrumbLabel, useTrailBack } from '../lib/trail';
import { friendlyDate } from '../lib/date-format';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Archive, ArrowDownLeft, ArrowRight, ArrowUpRight, AtSign, BellOff, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Ellipsis, EllipsisVertical, ExternalLink, File as FileIcon, History, Inbox, KeyRound, Link2, Lock, MapPin, MessageSquare, Mails, Paperclip, Pencil, Phone, Plus, Forward, Reply, ReplyAll, Table2, Tag, Unlink, X } from 'lucide-react';
import { fileInfo, formatBytes, uploadFile } from '../lib/files';
import { api, ApiError, can, getAssociationLabels, getSchema, startEarly, type AssociationLabel, type CrmRecord, type ObjectDef, type Property, type SearchResult } from '../lib/api';
import { useApp } from '../lib/app-context';
import { displayName, displayPhone, displayValue, formatValue, initials, isButton, mailtoHref, nameProperties, objectIcon, PhiValue, plainDisplayValue, recordName, isUrlDisplay, shortDate, telHref } from '../lib/display';
import { Menu, Modal, PropertyInput, fromInput, inputProblem, isEditable, toInput } from '../components/ui';
import { GROUP_ORDER, addressText, groupLabel, groupMembers, useAddressGroups, withAddressesTogether, type AddressGroup } from '../components/AddressInput';
import { AddressEditor, AddressView, groupProperties } from '../components/AddressField';
import { PublicLinkCard } from '../components/PublicLinkCard';
import { SurveyResultsCard, useSurveyResultsShown } from '../components/SurveyResultsCard';
import { useUserPhotos } from '../components/UserAvatar';
import { FileCard } from '../components/FileCard';
import { PageViewsCard, VisitItem, groupVisits, type PageViews, type Visit } from '../components/PageViewsCard';
import { FilePreviewModal, FileViewer } from '../components/FileViewer';
import { AutomationCard } from '../components/AutomationCard';
import { RecordAutomations, RecordAutomationCount } from '../components/RecordAutomations';
import { EmailTracking } from '../components/EmailTracking';
import { ViewIconAvatar } from '../components/IconPicker';
import { FileField } from '../components/FileField';
import { MultiValueTable } from '../components/MultiValueField';
import { confirmPrimaryChange } from '../components/confirm-primary';
import { entriesOf, isMultiType, labelText, primaryValue } from '../lib/multi-values';
import { HtmlEditorModal, HtmlValue } from '../components/HtmlEditor';
import { AMOUNT_PARENTS, DISCOUNT_PARENTS, money, offerAmountUpdates, parentTotals, parentsOfLines, setParentAmount, type ParentTotals } from '../lib/lines';
import type { LineTarget } from '../components/LineItemsEditor';
import { COMMENT_TARGETS, Comments } from '../components/Comments';
import { ActivityComposer, COMPOSE_OBJECTS, COMPOSE_VERB, type ComposeObject } from '../components/ActivityComposer';
import type { Attachable, ComposeStart, Recipient } from '../components/EmailComposer';
import { SendSignatureModal, SigningRequestPanel, SigningStatusPill, type EmailStarter } from '../components/SigningCards';
import { SmsConversation } from '../components/SmsConversation';
import { CallIcon, isNumberText, MaybePhone } from '../components/CallIcon';
import { CallRecording } from '../components/CallRecording';
import { useCalling, type Dial } from '../lib/calling';
import { SmsRecordTab, useSmsContacts } from '../components/SmsRecordTab';
import { CHANNEL_NAMES, channelOf, messageWord } from '../lib/message-channels';
import { SmsThread } from '../components/SmsThread';
import { DropdownDates } from '../components/DropdownDates';

export type Compose = { object: ComposeObject; key: number; mode?: 'send'; to?: string[]; start?: ComposeStart };
// the rich text editor is big: loaded when someone writes an email
import { loadCanSend, loadSenders, type SendStatus } from '../lib/mailbox';
import { lazyPart } from '../lib/lazy-part';
import { ACTIVITY_PAGE, firstActivities } from '../lib/start-list';
import { SnippetRecordProvider, TextArea } from '../lib/snippets';
import { filterParam } from '../lib/filters';
import { MentionText } from '../components/MentionText';
import { avatarOf, parseAddresses, personLabel, shortLabel, readEmailHtml, trimEmailText, type Person } from '../lib/email-view';
import { MENTION_TOKEN, encodeMentions, mentionsAsText, type MentionUser } from '../lib/text-complete';
import { EmptyState, EmptyValue, StatusPill, TableSkeleton, type Tone } from '../components/settings';
import { Select } from '../components/Select';
import { ShowMore } from '../components/ShowMore';
import '../record.css';
import { chooseDialog, confirmDialog, alertDialog } from '../components/confirm';
import { ACTIVITY_OBJECTS, LiveContext, NO_STAMPS, bumpStamps, bumpVersions, isActivityObject, touchesRecord, useLiveRecords, useLiveStamp, useLiveVersion, type LiveEvents } from '../lib/live';
import { useUrlSearch } from '../lib/use-url-search';
import { useIsMobile, useMediaQuery } from '../lib/use-mobile';
import { useHoldTapsOutside, usePinWhileEditing } from '../lib/pin-editor';
import { Loading, Spinner } from '../components/Loading';
import { HIDDEN_PROPS } from '../lib/hidden-props';
import { forgetVisit } from '../lib/recent';
import { RecordAccessLog } from '../components/RecordAccessLog';
import { PhiRevealButton } from '../components/PhiRevealButton';
import { PHI_HOVER } from '../lib/phi-reveal';
import { EraseContactModal, downloadPersonalData } from '../components/PersonalData';

// what only some objects' pages show, and what opens on a click: each loads with the first record that needs it
const BookingPageEditor = lazyPart(() => import('../components/BookingPageEditor').then((m) => m.BookingPageEditor));
const DocumentTemplateEditor = lazyPart(() => import('../components/DocumentTemplateEditor').then((m) => m.DocumentTemplateEditor));
const EmailCampaignEditor = lazyPart(() => import('../components/EmailCampaignEditor').then((m) => m.EmailCampaignEditor));
const EmailTemplateCard = lazyPart(() => import('../components/EmailTemplateCard').then((m) => m.EmailTemplateCard));
const FormBuilder = lazyPart(() => import('../components/FormBuilder').then((m) => m.FormBuilder));
const LandingPageCard = lazyPart(() => import('../components/LandingPageCard').then((m) => m.LandingPageCard));
const PaymentConfirmCard = lazyPart(() => import('../components/PaymentConfirmCard').then((m) => m.PaymentConfirmCard));
const QuotePreview = lazyPart(() => import('../components/QuotePreview').then((m) => m.QuotePreview));
const QuoteSigningCard = lazyPart(() => import('../components/QuoteSigningCard').then((m) => m.QuoteSigningCard));
const QuoteTemplateCard = lazyPart(() => import('../components/QuoteTemplateCard').then((m) => m.QuoteTemplateCard));
const SigningFlowCard = lazyPart(() => import('../components/SigningFlowCard').then((m) => m.SigningFlowCard));
const ViewCode = lazyPart(() => import('../components/ViewCode').then((m) => m.ViewCode));
const CreateRecordPanel = lazyPart(() => import('../components/CreateRecordPanel').then((m) => m.CreateRecordPanel), { dialog: (p) => p.onClose(), fallback: null, idle: true });
const LineItemsEditor = lazyPart(() => import('../components/LineItemsEditor').then((m) => m.LineItemsEditor), { dialog: (p) => p.onClose() });
const MergeRecordsModal = lazyPart(() => import('../components/MergeRecordsModal').then((m) => m.MergeRecordsModal), { dialog: (p) => p.onClose() });
const EmailComposer = lazyPart(() => import('../components/EmailComposer').then((m) => m.EmailComposer), { fallback: (p) => <div className="composer email-composer" hidden={p.hidden}><Loading /></div> });

// a contact's additional emails, as stored ("a@x.com; b@y.com")

// one label of an association; side: which end of the association this record is (a label reads from its "from" end)
interface AssociationLabelRef { label_id: string; label: string | null; side: 'from' | 'to' }

export interface Associated {
  object: string;
  records: { record: CrmRecord; labels: (string | null)[]; associations: AssociationLabelRef[] }[];
  // every associated record of the object, loaded or not, and the cursor to the next page
  total?: number;
  next?: string | null;
}

// short tab names for activity objects whose plural label is too long for a record page tab
const ACTIVITY_TAB_LABELS: Record<string, string> = { sms_messages: 'SMS', signing_requests: 'Signing', form_submissions: 'Forms' };
// the activity stream's page (GET /v1/objects/:object/:id/activities, api/src/activities.ts)
const STREAM_PAGE = ACTIVITY_PAGE;
// what the server adds to an email in the stream (api/src/email-reads.ts): not opened yet by
// this user, the CRM user who sent it, and its attachments' names
interface EmailExtras { unread?: boolean; from_user_id?: string; attachments?: string[] }
interface ActivityPageResponse {
  // record.properties.body is a short plain-text preview (body_cut when cut); opening an activity reads it whole
  results: ({ object: string; at: string; record: CrmRecord; body_cut?: boolean } & EmailExtras)[];
  next: string | null;
  counts: Record<string, number>;
  thread_sizes: Record<string, number>;
  // false when this user cannot see a call's Type
  call_type_filter: boolean;
}
// The activities a page shows as cards rather than in its stream (everywhere
// else the stream pages them in itself and loadAssociated skips them).
function activityCards(object: string): string[] {
  if (object === 'comments') return [...ACTIVITY_OBJECTS];
  if (object === 'booking_pages') return ['calls'];
  if (object === 'email_campaigns') return ['emails'];
  return [];
}
// objects that are not people or conversations: no Call or Email quick action
export const NO_CALL_OR_EMAIL = ['products', 'files', 'lines', 'document_templates', 'email_templates', 'landing_pages', 'lists', 'views'];
const DEFAULT_CARDS = ['contacts', 'companies', 'deals', 'tickets'];
// the records a document can be sent for signature from (signing flows' save_to)
const SIGNING_FROM = ['contacts', 'companies', 'deals'] as const;
// objects whose pages show other cards by default
const DEFAULT_CARDS_FOR: Record<string, string[]> = {
  // its submissions are the Submissions tab
  forms: [],
  booking_pages: ['calls'],
  // the lists it sends to, its email template, and the emails it sent (one per recipient)
  email_campaigns: ['lists', 'email_templates', 'emails'],
  // the campaigns that send to it
  lists: ['email_campaigns'],
  deals: [...DEFAULT_CARDS, 'lines', 'quotes', 'invoices'],
  // the parent has its own card (LineParentCard)
  lines: ['products'],
  invoices: [...DEFAULT_CARDS, 'lines', 'payments'],
  carts: [...DEFAULT_CARDS, 'lines'],
  quotes: [...DEFAULT_CARDS, 'lines', 'payments'],
  orders: [...DEFAULT_CARDS, 'lines']
};
const ACTIVITY_PROPS: Record<string, string[]> = {
  calls: ['name', 'call_type', 'direction', 'status', 'call_outcome', 'started_at', 'duration_seconds', 'from_number', 'to_number', 'body', 'ai_summary', 'created_at', 'logged_via', 'recording_sid'],
  emails: ['name', 'subject', 'body', 'direction', 'status', 'from_address', 'to_addresses', 'cc_addresses', 'sent_at', 'scheduled_at', 'created_at',
    'stream', 'delivered_at', 'first_opened_at', 'open_count', 'first_clicked_at', 'click_count', 'replied_at', 'thread_id', 'logged_via'],
  // to suggest as recipients and attachments when writing an email
  contacts: ['email'],
  files: ['size_bytes'],
  sms_messages: ['name', 'body', 'direction', 'status', 'from_number', 'to_number', 'sent_at', 'delivered_at', 'read_at', 'channel', 'owner', 'error', 'created_at'],
  notes: ['name', 'body', 'created_at'],
  tasks: ['name', 'task_type', 'status', 'priority', 'due_at', 'body', 'created_at'],
  signing_requests: ['name', 'owner', 'status', 'sent_at', 'submitted_at', 'completed_at', 'expires_at', 'decline_reason', 'ended_at', 'created_at'],
  // routed_*: where a form with territory routing sent the lead (shown only when set)
  form_submissions: ['name', 'submitted_at', 'routed_territory', 'routed_owner', 'routed_booking_page_id', 'summary', 'submission_values', 'created_at'],
  // not activities, but read along: quote responses show in the stream, lines in their card
  quotes: ['status', 'responded_at', 'responder_name', 'responder_email', 'decline_reason',
    'customer_signed_at', 'requires_countersign', 'countersigned_at', 'countersigner_name'],
  lines: ['quantity', 'amount']
};
// Read along with associated quotes and invoices so their card rows can offer the customer's link.
const LINK_PROPS: Record<string, string[]> = { quotes: ['status', 'public_key', 'slug'], invoices: ['status', 'public_key', 'slug'] };
// The statuses the customer's page opens for (api/src/routes/public.ts loadPublicQuote / loadPublicInvoice).
const LIVE: Record<string, { path: string; statuses: string[] }> = {
  quotes: { path: 'quote', statuses: ['sent', 'pending_countersign', 'accepted', 'rejected', 'expired'] },
  invoices: { path: 'invoice', statuses: ['open', 'paid'] }
};

// The customer's link to a published quote or invoice, else null.
function publishedUrl(object: string, r: CrmRecord): string | null {
  const live = LIVE[object];
  if (!live) return null;
  const status = Array.isArray(r.properties.status) ? r.properties.status[0] : r.properties.status;
  const key = (typeof r.properties.slug === 'string' && r.properties.slug) || (typeof r.properties.public_key === 'string' && r.properties.public_key);
  return key && live.statuses.includes(String(status)) ? `${window.location.origin}/p/${live.path}/#${key}` : null;
}

// Properties shown in a section of their own under the main one, per object
const PROP_SECTIONS: Record<string, { key: string; title: string; props: string[] }[]> = {
  // notification settings (migration 0100): admins manage them here for each user
  users: [
    { key: 'notifications', title: 'Notifications', props: ['notify_mentions', 'notify_tasks'] },
    // automatic email logging (migration 0106)
    { key: 'email_logging', title: 'Email logging', props: ['email_autolog'] }
  ],
  // marketing email (migrations 0094, 0156, 0157): permission, subscription types and engagement dates, above System
  contacts: [
    {
      key: 'email_marketing',
      title: 'Email marketing',
      props: [
        'email_opt_out', 'email_opt_out_reason', 'email_opt_out_at', 'email_opt_in_reason',
        'email_unsubscribed_topics', 'email_last_opened_at', 'email_last_clicked_at'
      ]
    }
  ]
};

// "About this ..." order: these first, in this order, then the rest as before
const ABOUT_ORDER: Record<string, string[]> = {
  booking_pages: [
    'name', 'public_name', 'description', 'status', 'host', 'rotation_id', 'max_guests', 'location_type', 'location_details',
    'min_notice_minutes', 'slot_step_minutes', 'buffer_before_minutes', 'buffer_after_minutes', 'max_days_ahead', 'daily_limit', 'email_settings'
  ],
  // the list page's Settings tab (pages/ListPage.tsx)
  lists: ['name', 'description', 'list_object', 'list_type', 'definition', 'refresh_schedule', 'member_count', 'last_refreshed_at', 'refresh_error']
};
function aboutOrder(object: string, list: Property[]): Property[] {
  const order = ABOUT_ORDER[object];
  if (!order) return list;
  const rank = (p: Property) => {
    const i = order.indexOf(p.api_name);
    return i === -1 ? order.length : i;
  };
  return list.map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map((x) => x.p);
}
// An accepted quote is locked (migration 0073; the database refuses changes):
// these properties and its line items. A line on one is locked as a whole.
const ACCEPTED_QUOTE_LOCKED = ['amount', 'currency', 'expiration_date', 'responded_at', 'customer_signed_at'];
type RecordLock = { props: string[] | 'all'; reason: string };
const isAcceptedQuote = (r: CrmRecord) => {
  const s = r.properties.status;
  return (Array.isArray(s) ? s[0] : s) === 'accepted';
};
export function recordLock(object: string, record: CrmRecord, associated: Associated[]): RecordLock | null {
  if (object === 'quotes' && isAcceptedQuote(record)) return { props: ACCEPTED_QUOTE_LOCKED, reason: 'Locked because the quote is accepted' };
  if (object === 'lines' && associated.some((a) => a.object === 'quotes' && a.records.some((r) => isAcceptedQuote(r.record)))) {
    return { props: 'all', reason: 'Locked because it is on an accepted quote' };
  }
  return null;
}

// How many records of an object a card loads at first, and how many more each
// "Show more" adds (GET .../associated/:other)
const ASSOCIATED_PAGE = 10;
const ASSOCIATED_MORE = 25;
const ASSOCIATED_MAX = 1000;
// read whole (up to ASSOCIATED_MAX): the line card lists every line, quote
// responses show in the stream, and a line's lock reads its quotes
const ASSOCIATED_FULL = ['lines', 'quotes'];

// One page of one object's records associated with a record, with the name
// properties (and the few more some objects show).
export async function loadAssociatedPage(object: string, id: string, other: string, limit: number, after?: string | null): Promise<Required<Associated>> {
  const s = await getSchema(other);
  const wanted = new Set([...nameProperties(s.properties), ...(ACTIVITY_PROPS[other] ?? []), ...(LINK_PROPS[other] ?? [])]);
  const props = s.properties.filter((p) => wanted.has(p.api_name)).map((p) => p.api_name);
  const q = new URLSearchParams({ properties: (props.length ? props : ['created_at']).join(','), limit: String(Math.min(ASSOCIATED_MAX, Math.max(1, limit))) });
  if (after) q.set('after', after);
  const res = await api<{ total: number; next: string | null; results: { record: CrmRecord; associations: AssociationLabelRef[] }[] }>(
    'GET', `/v1/objects/${object}/${encodeURIComponent(id)}/associated/${other}?${q.toString()}`
  );
  return {
    object: other,
    total: res.total,
    next: res.next,
    records: res.results.map((r) => ({ record: r.record, labels: r.associations.map((l) => l.label), associations: r.associations }))
  };
}

// The active records associated with one record that the caller may read, grouped
// by object: each object's first page (sizes[object], else ASSOCIATED_PAGE; the
// ASSOCIATED_FULL objects whole), with its total. Objects in skip are not read
// (the stream pages its own activities); comments never are (their own thread).
// size, when given, is every object's page size.
export async function loadAssociated(object: string, id: string, opts: { skip?: readonly string[]; sizes?: Record<string, number>; size?: number } = {}): Promise<Associated[]> {
  const summary = await api<{ results: { object: string; total: number }[] }>('GET', `/v1/objects/${object}/${encodeURIComponent(id)}/associated`);
  const groups = await Promise.all(summary.results
    .filter((s) => s.object !== 'comments' && !(opts.skip ?? []).includes(s.object))
    .map(async (s) => {
      const size = opts.size ?? (ASSOCIATED_FULL.includes(s.object) ? ASSOCIATED_MAX : opts.sizes?.[s.object] ?? ASSOCIATED_PAGE);
      // an object whose read fails is left out, not the whole list
      return loadAssociatedPage(object, id, s.object, size).catch(() => null);
    }));
  return groups.filter((g): g is Required<Associated> => g !== null);
}

// Every associated record of every object, all pages (cloning; an activity's associations).
export async function loadAllAssociated(object: string, id: string): Promise<Associated[]> {
  const groups = await loadAssociated(object, id, { size: ASSOCIATED_MAX });
  return Promise.all(groups.map(async (g) => {
    let next = g.next ?? null;
    const records = [...g.records];
    while (next) {
      const page = await loadAssociatedPage(object, id, g.object, ASSOCIATED_MAX, next);
      records.push(...page.records);
      next = page.next;
    }
    return { ...g, records, next: null };
  }));
}

interface CloneAssociationGroup {
  object: string;
  label: string;
  records: { id: string; name: string }[];
}

// In the clone confirmation (its own React root, so no app context): a
// switch per associated object. kept collects the objects switched on, read
// by cloneRecord once the dialog is confirmed.
function CloneAssociationPicker({ groups, kept }: { groups: CloneAssociationGroup[]; kept: Set<string> }) {
  const [on, setOn] = useState<Set<string>>(() => new Set(kept));
  function toggle(o: string, value: boolean) {
    const next = new Set(on);
    if (value) next.add(o); else next.delete(o);
    kept.clear();
    next.forEach((x) => kept.add(x));
    setOn(next);
  }
  return (
    <>
      <p className="muted clone-associations-head">Keep these associations on the copy:</p>
      <ul className="clone-associations">
        {groups.map((g) => {
          const names = g.records.slice(0, 3).map((r) => r.name).join(', ');
          const more = g.records.length - 3;
          return (
            <li key={g.object}>
              <label>
                <input type="checkbox" checked={on.has(g.object)} onChange={(e) => toggle(g.object, e.target.checked)} />
                <span className="clone-associations-text">
                  <span>{g.label} ({g.records.length})</span>
                  <span className="muted">{names}{more > 0 ? ` and ${more} more` : ''}</span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </>
  );
}

// The numbers of a phone property, without extensions
const phoneValues = (v: unknown): string[] =>
  (Array.isArray(v) ? [...new Set(v.map((x: { value?: unknown }) => String(x?.value ?? '').replace(/ext.*$/, '')).filter(Boolean))] : []);

// A record page's title: its name (display.tsx), except that a call with no
// name of its own says who it was with, "Call with Rita Tester, Dec 2" (its
// first associated contact, else company).
function pageTitle(object: string, record: CrmRecord, associated: Associated[]): string {
  const name = recordName(record);
  if (object !== 'calls' || (typeof record.properties.name === 'string' && record.properties.name.trim())) return name;
  const other = ['contacts', 'companies'].map((o) => associated.find((a) => a.object === o)?.records[0]?.record).find(Boolean);
  if (!other) return name;
  const at = typeof record.properties.started_at === 'string' ? record.properties.started_at : typeof record.properties.created_at === 'string' ? record.properties.created_at : '';
  const day = at ? shortDate(at) : '';
  return `Call with ${recordName(other)}${day ? `, ${day}` : ''}`;
}

// Where the back link goes when the record was opened from somewhere other
// than its object's table: the page before it on the trail (lib/trail.tsx),
// a view with its open panel, another record, or a table with its filters.
export interface RecordBack {
  back: { to: string; label: string };
}

// The activity being written in a record's stream, for its page and for a custom
// view's record tabs (components/ViewRecordTabs.tsx).
export function useCompose() {
  const { objectByName } = useApp();
  const navigate = useNavigate();
  const location = useLocation();
  // the activity being written in the stream (the name card's buttons and each tab's own);
  // key changes on every ask so the box takes focus again
  // mode send: writing an email to send (EmailComposer) rather than logging one
  // to and start: an email begun elsewhere on the page (a signing link), its recipients and wording
  const [compose, setCompose] = useState<Compose | null>(null);
  const [canSend, setCanSend] = useState(false);
  useEffect(() => { void loadCanSend().then(setCanSend); }, []);
  // whether the open composer has unsaved text
  const composeDirty = useRef(false);
  const onComposeDirty = useCallback((d: boolean) => { composeDirty.current = d; }, []);
  // opens the box on that activity's tab; a draft of another kind is only thrown away once confirmed
  async function startCompose(o: ComposeObject, mode?: 'send', begun?: { to: string[]; start: ComposeStart }, tab: string = o) {
    if (compose && (compose.object !== o || compose.mode !== mode || begun || compose.start) && composeDirty.current) {
      const was = (objectByName.get(compose.object)?.label_singular ?? compose.object).toLowerCase();
      if (!(await confirmDialog(`Your ${was} is not saved. Starting a ${(objectByName.get(o)?.label_singular ?? o).toLowerCase()} throws it away.`,
        { title: `Discard this ${was}?`, confirmLabel: 'Discard', danger: true }))) return;
    }
    if (compose?.object !== o || compose.mode !== mode || begun || compose.start) composeDirty.current = false;
    setCompose({ object: o, key: Date.now(), mode, ...begun });
    const next = new URLSearchParams(location.search);
    next.set('tab', tabInUrl(tab));
    // a new email is written over the list; a reply stays on its email's screen
    const emailCode = objectByName.get('emails')?.object_type_id;
    if (o === 'emails' && emailCode && !begun?.start.reply) next.delete(emailCode);
    navigate({ search: `?${next.toString()}` }, { replace: true, state: location.state });
  }
  const closeCompose = () => { composeDirty.current = false; setCompose(null); };
  return { compose, canSend, onComposeDirty, startCompose, closeCompose };
}

export function RecordPage() {
  const { object = '', id = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const back = useTrailBack();
  const { objectByName, toast, me } = useApp();
  const calling = useCalling();
  const [schema, setSchema] = useState<ObjectDef | null>(null);
  const [record, setRecord] = useState<CrmRecord | null>(null);
  const [associated, setAssociated] = useState<Associated[]>([]);
  // the record's name on the trail and in the tab title (a call without a name: who it was with)
  useCrumbLabel(record && record.id === id ? pageTitle(object, record, associated) : null);
  const [error, setError] = useState<string | null>(null);
  // the failed load's HTTP status, so a missing record is told apart by status, not wording
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  // set when the user may not open this record but was @mentioned on it: the
  // activities they were tagged in (or this record, when it is one of them)
  const [mentioned, setMentioned] = useState<{ object: string; id: string }[] | null>(null);
  // bumped when a save changes a line's amount, so its parent can be offered the new total
  const [lineSaves, setLineSaves] = useState(0);
  // live updates (lib/live.ts): how often each watched record changed, the
  // properties that just changed (they flash), who changed each, and whether
  // the record went away while it was open (who changed it shows as a toast)
  const [versions, setVersions] = useState<Map<string, number>>(new Map());
  const [stamps, setStamps] = useState(NO_STAMPS);
  const [flash, setFlash] = useState<Set<string> | null>(null);
  const [changedBy, setChangedBy] = useState<Record<string, string | null>>({});
  const [merging, setMerging] = useState(false);
  // contacts, Super Admins: erase a person (GDPR)
  const [erasing, setErasing] = useState(false);
  const [gone, setGone] = useState(false);
  const recordRef = useRef<CrmRecord | null>(null);
  recordRef.current = record;
  const { compose, canSend, onComposeDirty, startCompose, closeCompose } = useCompose();

  const labelOf = useCallback((o: string) => objectByName.get(o)?.label_singular ?? o, [objectByName]);

  // the comment count on an activity's Comments tab, for the record it was counted on
  const [comments, setComments] = useState<{ of: string; n: number } | null>(null);
  // the activities the stream has loaded (object:id, newest first), watched for live updates
  const [streamKeys, setStreamKeys] = useState<string[]>([]);
  const onStreamLoaded = useCallback((keys: string[]) => {
    setStreamKeys((prev) => (prev.join(',') === keys.join(',') ? prev : keys));
  }, []);
  // the contacts on the SMS tab's switcher, watched for new texts
  const [smsKeys, setSmsKeys] = useState<string[]>([]);
  const onSmsContacts = useCallback((ids: string[]) => {
    // sorted: a new text reorders the switcher, which must not reopen the live stream
    const keys = ids.map((x) => `contacts:${x}`).sort();
    setSmsKeys((prev) => (prev.join(',') === keys.join(',') ? prev : keys));
  }, []);
  // how many of each object the cards hold, so a reload (an association added, a live
  // update) keeps what "Show more" opened
  const associatedSizes = useRef<{ of: string; sizes: Record<string, number> }>({ of: '', sizes: {} });
  // the cards' associated records, a page per object; the stream pages its own activities
  const loadAssociations = useCallback(async () => {
    const of = `${object}/${id}`;
    if (associatedSizes.current.of !== of) associatedSizes.current = { of, sizes: {} };
    const streamed = ACTIVITY_OBJECTS.filter((o) => !activityCards(object).includes(o));
    const groups = await loadAssociated(object, id, { skip: streamed, sizes: associatedSizes.current.sizes });
    if (associatedSizes.current.of !== of) return;
    setAssociated(groups);
  }, [object, id]);
  // the next page of one card's records
  const loadMoreAssociated = useCallback(async (other: string) => {
    const of = `${object}/${id}`;
    const group = associated.find((a) => a.object === other);
    if (!group?.next) return;
    const page = await loadAssociatedPage(object, id, other, ASSOCIATED_MORE, group.next);
    if (associatedSizes.current.of !== of) return;
    setAssociated((prev) => prev.map((a) => {
      if (a.object !== other) return a;
      const have = new Set(a.records.map((r) => r.record.id));
      const records = [...a.records, ...page.records.filter((r) => !have.has(r.record.id))];
      associatedSizes.current.sizes[other] = records.length;
      return { ...a, records, total: page.total, next: page.next };
    }));
  }, [object, id, associated]);


  useEffect(() => {
    let cancelled = false;
    setRecord(null);
    setError(null);
    setErrorStatus(null);
    setMentioned(null);
    setVersions(new Map());
    setFlash(null);
    setChangedBy({});
    setGone(false);
    // the activity stream is drawn once the record is here, but its first page can come along with it
    const activities = firstActivities(object, id, window.location.search);
    if (activities) startEarly(activities);
    Promise.all([getSchema(object), api<CrmRecord>('GET', `/v1/objects/${object}/${id}`)])
      .then(([s, r]) => {
        if (cancelled) return;
        setSchema(s);
        // open only through an @mention: the activity alone, nothing around it
        if (r.via_mention) { setMentioned([{ object, id: r.id }]); return; }
        setRecord(r);
        if (r.id !== id) navigate(`/objects/${object}/${r.id}${window.location.search}`, { replace: true }); // merged id
      })
      .catch(async (err) => {
        if (cancelled) return;
        // no access: the activities on it the user was tagged in, if any
        if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
          const m = await api<{ results: { object: string; id: string }[] }>('GET', `/v1/objects/${object}/${id}/mentioned`).catch(() => null);
          if (cancelled) return;
          if (m && m.results.length > 0) { setMentioned(m.results); return; }
        }
        setErrorStatus(err instanceof ApiError ? err.status : null);
        setError((err as Error).message);
      });
    // users have no association cards or activity stream
    if (object !== 'users') loadAssociations().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [object, id, navigate, loadAssociations]);

  // a Stripe payment whose webhook went missing shows up once someone opens the record
  useEffect(() => {
    if (object !== 'quotes' && object !== 'invoices') return;
    let cancelled = false;
    api<{ changed: boolean }>('POST', `/v1/objects/${object}/${id}/check-payments`)
      .then(async ({ changed }) => {
        if (!changed || cancelled) return;
        await loadAssociations();
        const r = await api<CrmRecord>('GET', `/v1/objects/${object}/${id}`);
        if (!cancelled) setRecord(r);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [object, id, loadAssociations]);

  // after a card changes this record too (adding a line can update the deal amount)
  const refresh = async () => {
    await loadAssociations();
    setRecord(await api<CrmRecord>('GET', `/v1/objects/${object}/${id}`));
  };

  function saved(r: CrmRecord) {
    if (object === 'lines' && String(r.properties.amount ?? '') !== String(record?.properties.amount ?? '')) setLineSaves((n) => n + 1);
    setRecord(r);
  }

  // a new record with the same values, without unique ones (the API leaves them
  // out); the confirmation lists the filled ones that stay behind and has a
  // switch per associated object whose associations the copy keeps (all off)
  async function cloneRecord() {
    if (!schema || !record) return;
    const skipped = schema.properties.filter((p) => p.record_status === 'active'
      && p.options.unique === true
      && formatValue(p, record.properties[p.api_name]) !== '');
    const singular = schema.label_singular.toLowerCase();
    const systemAssociations = objectByName.get(object)?.system_associations ?? [];
    // read in full here: the page holds a page of each card's records and none of the stream's activities
    const everyAssociation = await loadAllAssociated(object, id).catch(() => associated);
    const groups: CloneAssociationGroup[] = everyAssociation
      .filter((g) => g.records.length > 0 && !systemAssociations.includes(g.object))
      .map((g) => ({ object: g.object, label: objectByName.get(g.object)?.label_plural ?? g.object, records: g.records.map((r) => ({ id: r.record.id, name: recordName(r.record) })) }));
    const kept = new Set<string>();
    const details = (skipped.length > 0 || groups.length > 0) && (
      <>
        {skipped.length > 0 && (
          <>
            <p className="muted">These are unique, so they won{'\u2019'}t be copied:</p>
            <ul>
              {skipped.map((p) => <li key={p.api_name}><span>{p.label}</span><span>{formatValue(p, record.properties[p.api_name])}</span></li>)}
            </ul>
          </>
        )}
        {groups.length > 0 && <CloneAssociationPicker groups={groups} kept={kept} />}
      </>
    );
    const message = `Creates a new ${singular} with the same property values as ${recordName(record)}.`
      + (groups.length > 0 ? ' Only the associations you turn on below are kept.' : '');
    if (!(await confirmDialog(message, { title: `Clone this ${singular}?`, confirmLabel: 'Clone', details }))) return;
    const associations = groups.filter((g) => kept.has(g.object)).flatMap((g) => g.records.map((r) => ({ object: g.object, id: r.id })));
    try {
      const copy = await api<CrmRecord>('POST', `/v1/objects/${object}/${id}/clone`, { associations });
      toast('Cloned');
      navigate(`/objects/${object}/${copy.id}`);
    } catch (err) {
      await alertDialog((err as Error).message, { title: 'Could not clone this record' });
    }
  }

  async function archive() {
    if (!(await confirmDialog('You can restore it from the archived records later.', { title: 'Archive this record?', confirmLabel: 'Archive', danger: true }))) return;
    // a line's deal, quote, ... is offered its new total once the line is gone
    const parents = object === 'lines' ? await parentsOfLines([id]).catch(() => []) : [];
    await api('DELETE', `/v1/objects/${object}/${id}`);
    // it leaves Recently viewed (Home, search) until it is opened again
    forgetVisit(`/objects/${object}/${id}`);
    await offerAmountUpdates(parents, labelOf).catch(() => 0);
    navigate(`/objects/${object}`);
    // Undo restores it and opens it again (the amount offer above is not undone)
    toast('Archived', {
      action: {
        label: 'Undo',
        run: () => {
          api('POST', `/v1/objects/${object}/${id}/restore`)
            .then(() => { toast('Restored'); navigate(`/objects/${object}/${id}`); })
            .catch((err) => alertDialog((err as Error).message, { title: 'Could not restore this record' }));
        }
      }
    });
  }

  async function restore() {
    setRecord(await api<CrmRecord>('POST', `/v1/objects/${object}/${id}/restore`));
    toast('Restored');
  }

  // contacts, Super Admins: everything the CRM holds about the person, as a ZIP
  async function downloadData() {
    toast('Preparing the download…');
    try {
      await downloadPersonalData(id);
    } catch (err) {
      await alertDialog((err as Error).message, { title: 'The download did not work' });
    }
  }

  // admins only: wipes every value and the history, keeping only the id
  async function removeForGood() {
    if (!(await confirmDialog('Every value, association and change history is erased for good. This cannot be undone.', { title: 'Permanently delete this record?', confirmLabel: 'Delete permanently', danger: true }))) return;
    await api('POST', `/v1/objects/${object}/${id}/permanently-delete`, { confirm: id });
    toast('Permanently deleted');
    navigate(`/objects/${object}?status=archived`);
  }

  // Live updates: this record and everything associated with it (activities
  // included, so their edits and comments show). Another person's change
  // flashes the changed properties and names them; a value being edited here
  // is never replaced (PropertyList says it changed instead).
  const recordId_ = record?.id;
  // An activity opened from a link (?pc_0032=<id>) is watched too: the stream
  // may not list it (an @mention opened it), and then it is pinned above.
  const openedActivity = useMemo(() => {
    const params = new URLSearchParams(location.search);
    return ACTIVITY_OBJECTS.flatMap((o) => {
      const code = objectByName.get(o)?.object_type_id;
      const rid = code ? params.get(code) : null;
      return rid ? [`${o}:${rid}`] : [];
    });
  }, [location.search, objectByName]);
  // What is on screen, most likely seen first, up to the API's 200
  // (MAX_WATCH in api/src/live.ts): the record, an opened activity, the
  // stream's newest loaded activities, the cards' records, then the rest of
  // the stream. A new association writes this record's own history, so a record
  // associated by someone else still reloads the page.
  const watch = useMemo(() => {
    if (!recordId_) return [];
    const cardKeys = (full: boolean) => associated
      .filter((a) => ASSOCIATED_FULL.includes(a.object) === full)
      .flatMap((a) => a.records.map((r) => `${a.object}:${r.record.id}`));
    const keys = [`${object}:${recordId_}`, ...openedActivity, ...smsKeys, ...streamKeys.slice(0, 100), ...cardKeys(false), ...cardKeys(true), ...streamKeys.slice(100)];
    return [...new Set(keys)].slice(0, 200);
  }, [object, recordId_, associated, openedActivity, smsKeys, streamKeys]);
  const onLive = useCallback(async (events: LiveEvents) => {
    setVersions((prev) => bumpVersions(prev, events, watch));
    setStamps((prev) => bumpStamps(prev, events, object, id));
    const own = touchesRecord(events, object, id);
    // the cards hold no activities (loadAssociations leaves them to the stream), so an activity's
    // own change (an email opened, a call's status) leaves them as they are
    const cards = own || (events !== 'all' && events.some((e) => !isActivityObject(e.object) || activityCards(object).includes(e.object)));
    if (object !== 'users' && cards) loadAssociations().catch(() => undefined);
    if (!own) return;
    const mine = events === 'all' ? [] : events.filter((e) => e.object === object && e.id === id);
    let r: CrmRecord;
    try {
      r = await api<CrmRecord>('GET', `/v1/objects/${object}/${id}`);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) setGone(true);
      return;
    }
    // no longer readable through the role (only an @mention left)
    if (r.via_mention) { setGone(true); return; }
    // merged into another record
    if (r.id !== id) { navigate(`/objects/${object}/${r.id}${window.location.search}`, { replace: true }); return; }
    setGone(false);
    const before = recordRef.current;
    const keys = before
      ? Object.keys({ ...before.properties, ...r.properties }).filter((k) => JSON.stringify(before.properties[k] ?? null) !== JSON.stringify(r.properties[k] ?? null))
      : [];
    const others = mine.filter((e) => !e.self);
    if (keys.length && (others.length || events === 'all')) {
      setFlash(new Set(keys));
      const person = others.find((e) => e.by?.name)?.by?.name ?? null;
      setChangedBy((prev) => ({ ...prev, ...Object.fromEntries(keys.map((k) => [k, person])) }));
      // people only: calculations follow other changes and need no note
      const people = [...new Set(others.filter((e) => e.by?.name && !e.by.actor.startsWith('system:')).map((e) => e.by!.name!))];
      if (people.length) {
        const more = people.length - 1;
        toast(`Updated by ${people[0]}${more ? ` and ${more} other${more > 1 ? 's' : ''}` : ''}`);
      }
    }
    setRecord(r);
  }, [object, id, watch, loadAssociations, navigate, toast]);
  useLiveRecords(watch, (events) => void onLive(events));
  useEffect(() => {
    if (!flash) return;
    const t = window.setTimeout(() => setFlash(null), 2400);
    return () => window.clearTimeout(t);
  }, [flash]);
  const live = useMemo(() => ({ versions, ...stamps }), [versions, stamps]);

  // whether the user on a user record is a Super Admin (from their roles), for "Sign in as"
  const [userSuperAdmin, setUserSuperAdmin] = useState<{ id: string; admin: boolean } | null>(null);
  const mobile = useIsMobile();
  // tablets: where the right column would otherwise drop below both columns (styles.css)
  const narrow = useMediaQuery('(max-width: 1100px)');

  // a CSAT or NPS form's Results tab, once it is published or has an answer
  // (above the returns below: a hook after them crashed the page on a record that is not here)
  const surveyShown = useSurveyResultsShown(object === 'forms' ? record : null);

  if (mentioned) return <MentionedOnly object={object} id={id} items={mentioned} back={back} />;
  if (error) {
    // a record that is gone, or a mistyped address: say so plainly, with a way back
    // a 404, or (when the status is unknown) an error that says "not found"
    if (errorStatus === 404 || (errorStatus === null && /not found/i.test(error))) {
      const plural = objectByName.get(object)?.label_plural;
      return (
        <div className="page">
          <EmptyState icon={<Inbox size={18} />} title="This record is not here"
            action={<Link className="btn" to={plural ? `/objects/${object}` : '/'}>{plural ? `Go to ${plural}` : 'Go to Home'}</Link>}>
            It may have been deleted for good, or the address may be mistyped.
          </EmptyState>
        </div>
      );
    }
    return <div className="page"><div className="error">{error}</div></div>;
  }
  if (!schema || !record) return <RecordSkeleton />;
  const name = pageTitle(object, record, associated);
  const subtitle = ['email', 'domain', 'job_title'].map((k) => (k === 'email' ? primaryValue(record.properties[k]) : record.properties[k])).find((v) => typeof v === 'string' && v) as string | undefined;
  // the header's email (when it is the subtitle) writes and its primary phone dials
  const headerEmail = subtitle && subtitle === primaryValue(record.properties.email) ? mailtoHref(subtitle) : null;
  const headerPhoneValue = schema.properties.some((p) => p.api_name === 'phone' && p.type === 'phone') ? primaryValue(record.properties.phone) : null;
  const headerPhone = headerPhoneValue ? { text: displayPhone(headerPhoneValue), href: telHref(headerPhoneValue) } : null;
  const callSound = object === 'calls' && <CallRecording key={record.id} id={record.id} recordingSid={record.properties.recording_sid} voicemail={firstOf(record.properties.call_outcome) === 'voicemail' && firstOf(record.properties.direction) === 'inbound'} canDelete={schema.permissions.delete} transcript={record.properties.transcript} summary={record.properties.ai_summary} />;
  // with calling set up (lib/calling.tsx), its numbers are called from the CRM
  const callable = calling?.on && headerPhone ? phoneValues(record.properties.phone) : [];
  const callNumber = (to: string) => calling?.start({ to, name, ...(object === 'contacts' ? { contact_id: record.id } : { object, id: record.id }) } satisfies Dial);
  const associatesWith = objectByName.get(object)?.associates_with ?? [];
  // every object that can hold line items (custom ones too) shows the card
  const lineCard = object !== 'products' && object !== 'lines' && associatesWith.includes('lines') ? ['lines'] : [];
  const cards = [...new Set([...(DEFAULT_CARDS_FOR[object] ?? DEFAULT_CARDS).filter((o) => o !== object && objectByName.has(o) && associatesWith.includes(o)), ...lineCard, ...associated.map((a) => a.object)])]
    // a booking page lists its meetings as a card; elsewhere they are activities (a form's submissions are its Submissions tab)
    .filter((o) => !(ACTIVITY_OBJECTS as readonly string[]).includes(o)
      || (object === 'booking_pages' && o === 'calls') || object === 'comments'
      // a campaign has no stream: the emails it sent are a card
      || (object === 'email_campaigns' && o === 'emails'))
    // comments show in the thread on the record they are on
    .filter((o) => o !== 'comments')
    .filter((o) => object !== 'lines' || o === 'products')
    // a quote's template is picked in its Template card
    .filter((o) => o !== 'document_templates');
  const groupOf = (o: string) => associated.find((a) => a.object === o);
  const lineCount = groupOf('lines')?.total ?? groupOf('lines')?.records.length ?? 0;
  const isUser = object === 'users';
  // an accepted or signed quote is archived by Super Admins only (migration 0084; the API refuses others)
  const quoteStatus = Array.isArray(record.properties.status) ? record.properties.status[0] : record.properties.status;
  const archiveLocked = object === 'quotes' && !me?.is_admin
    && (quoteStatus === 'accepted' || quoteStatus === 'pending_countersign' || !!record.properties.customer_signed_at);
  // the Standard quote template came with the CRM: it can be archived, never deleted (migration 0080)
  const builtIn = object === 'document_templates' && String(Array.isArray(record.properties.is_builtin) ? record.properties.is_builtin[0] : record.properties.is_builtin) === 'true';
  // "Sign in as": Super Admins, on another active user who is not a Super Admin
  // (the API checks all of this again)
  const personalData = object === 'contacts' && !!me?.is_admin && (record.record_status === 'active' || record.record_status === 'archived');
  const canSignInAs = isUser && me?.is_admin && !me.signed_in_as_by && record.record_status === 'active'
    && record.id !== me.user?.id && userSuperAdmin?.id === record.id && !userSuperAdmin.admin;
  // users and comments are neither merged nor cloned here
  const canClone = schema.permissions.create && !isUser && object !== 'comments';
  const canMerge = schema.permissions.edit && !isUser && object !== 'comments';
  const recordId = record.id;
  async function signInAs() {
    if (!(await confirmDialog('Until you go back to your own account you will see and do everything as them, with their permissions, and every change is recorded as theirs.', { title: `Sign in as ${name}?`, confirmLabel: 'Sign in as them' }))) return;
    try {
      await api('POST', `/v1/users/${recordId}/sign-in-as`);
      // a full load, so the menu, objects and views are theirs
      window.location.assign('/');
    } catch (err) {
      await alertDialog((err as Error).message, { title: 'Could not sign in as this user' });
    }
  }
  // views associate with nothing, so they have no association cards: no right column.
  // Document templates use the room for their code and preview (the quotes
  // using a template show it on their own pages).
  // Signing flows associate with nothing: their page is the flow, full width.
  const noRight = isUser || object === 'views' || object === 'document_templates' || object === 'landing_pages' || object === 'automations' || object === 'signing_flows';
  // the pages with an activity stream get the name card's Call, Email, Note and Task buttons
  const hasStream = !isUser && !['forms', 'booking_pages', 'form_submissions', 'automations'].includes(object);
  // nobody calls or emails a product or a file: those keep Note and Task only
  const composable = hasStream && record.record_status !== 'archived'
    ? COMPOSE_OBJECTS.filter((o) => objectByName.has(o) && associatesWith.includes(o) && schema.activity_types.includes(o)
      && !(NO_CALL_OR_EMAIL.includes(object) && (o === 'calls' || o === 'emails'))) : [];
  // a form submission's comment thread, under its answers (the other activities have a Comments tab)
  const commentThread = COMMENT_TARGETS.includes(object) && (
    <div className="card record-comments">
      <Comments object={object} id={record.id} readOnly={record.record_status === 'archived'} highlight={new URLSearchParams(location.search).get('comment')} />
    </div>
  );
  // signing links go out as emails from the user's mailbox, in this page's composer
  // On the request's own page the email is written over its preview and saved on the
  // contact (else company or deal) the request is for: activities are not associated with each other.
  const signingHome = object === 'signing_requests' && record.record_status !== 'archived'
    ? SIGNING_FROM.flatMap((o) => (groupOf(o)?.records ?? []).map((r) => ({ object: o as string, id: r.record.id })))[0] ?? null : null;
  const emailSigning = canSend && (signingHome || composable.includes('emails'))
    ? (to: string[], start: ComposeStart) => void startCompose('emails', 'send', { to, start }, signingHome ? 'preview' : 'emails') : null;
  // Landing pages, document and email templates and quotes lead their middle column
  // with a Preview tab (the page, the template, the email, or the quote as the
  // customer sees it), then Activity and Changes
  const preview = object === 'landing_pages'
    ? (record.record_status === 'archived'
      ? <div className="card muted">Archived landing pages do not open. Restore this page to see it.</div>
      : <LandingPageCard record={record} onChanged={setRecord} />)
    : object === 'document_templates'
      ? (record.record_status === 'archived'
        ? <div className="card muted">Archived templates are not used. Restore this template to see its code.</div>
        : <DocumentTemplateEditor record={record} onChanged={setRecord} />)
    : object === 'email_templates'
      ? <EmailTemplateCard record={record} canEdit={schema.permissions.edit && record.can_edit !== false && record.record_status !== 'archived'} onChanged={setRecord} />
    : object === 'quotes' ? <QuotePreview record={record} onChanged={setRecord} />
    : object === 'automations' ? <AutomationCard record={record} onChanged={setRecord} />
    : object === 'signing_requests' ? <SigningRequestPanel record={record} onEmail={emailSigning} />
    : object === 'signing_flows' ? (record.record_status === 'archived'
      ? <div className="card muted">Archived signing flows cannot be sent. Restore this flow to use it.</div>
      : <SigningFlowCard record={record} />) : undefined;
  const streamProps = { preview, object, id, record, associated, onChanged: loadAssociations, onLoaded: onStreamLoaded, onSmsContacts, schema, compose, onComposeDirty, canSend, onEmailSigning: emailSigning, composeOn: signingHome, callFrom: { numbers: callable, dial: callNumber, href: mobile ? headerPhone?.href ?? null : null }, onReply: canSend && composable.includes('emails') ? (to: string[], start: ComposeStart) => void startCompose('emails', 'send', { to, start }) : null, onCompose: (o: ComposeObject | null, mode?: 'send') => { if (o) void startCompose(o, mode); else closeCompose(); } };
  const propertyList = <PropertyList schema={schema} record={record} lock={recordLock(object, record, associated)} onSaved={saved} flash={flash} changedBy={changedBy} />;
  // deals and tickets (and any object whose stage follows a pipeline): the stage bar over the middle column
  const stageProp = schema.properties.find((p) => p.api_name === 'stage' && p.type === 'dropdown');
  const stageBar = stageProp && (object === 'deals' || object === 'tickets' || typeof stageProp.options.parent_property === 'string')
    ? <StageBar schema={schema} record={record} lock={recordLock(object, record, associated)} onSaved={saved} /> : null;
  // the right column: this object's own cards (public link, signing, file, ...), then the associated records
  const ownCards = (
    <>
      {(object === 'quotes' || object === 'invoices' || object === 'forms' || object === 'booking_pages') && <PublicLinkCard object={object} record={record} onChanged={setRecord} />}
      {object === 'forms' && <FormBookingPagesCard formId={record.id} />}
      {object === 'payments' && <PaymentConfirmCard record={record} onChanged={setRecord} />}
      {object === 'quotes' && <QuoteTemplateCard quoteId={record.id} canEdit={schema.permissions.edit && record.can_edit !== false} />}
      {object === 'quotes' && <QuoteSigningCard record={record} onChanged={setRecord} />}
      {object === 'files' && <FileCard record={record} />}
    </>
  );
  const associationCards = (
    <>
      {/* with the associated records: the Associations tab on phones and tablets */}
      {object === 'lines' && <LineParentCard selfId={id} associated={associated} saves={lineSaves} onChanged={loadAssociations} />}
      {cards.map((o) => (
        <AssociationCard key={o} self={object} selfId={id} selfRecord={record} other={o} items={groupOf(o)?.records ?? []} total={groupOf(o)?.total} hasMore={!!groupOf(o)?.next} onMore={() => loadMoreAssociated(o)} lineCount={lineCount} associated={associated} onChanged={refresh} />
      ))}
    </>
  );
  // Phones: the properties and the associated records are tabs of the stream (Properties
  // first and the default) instead of a long stack above and below it. Tablets keep
  // the properties on the left, and the associated records are the first tab instead of a
  // row below both columns. Only the pages whose middle is the stream alone; editors
  // (forms, views, ...) keep the stack.
  const streamOnly = !noRight && hasStream && object !== 'email_campaigns';
  const tabbed = mobile && streamOnly;
  // Email templates keep their associated records (the campaigns using them) in an
  // Associations tab beside the preview on every screen, so the preview gets the room
  const assocAlways = object === 'email_templates';
  const assocTab = (narrow || assocAlways) && streamOnly;
  const associatedCount = cards.reduce((n, o) => n + (groupOf(o)?.total ?? groupOf(o)?.records.length ?? 0), 0);
  const associationsPanel: StreamPanel = { key: 'associations', label: 'Associations', count: associatedCount, content: <div className="record-right record-tab-panel">{associationCards}</div> };
  // an activity's comment thread is the stream's first tab, open by default
  // (form submissions keep theirs under the answers)
  const commentTab = hasStream && object !== 'form_submissions' && COMMENT_TARGETS.includes(object);
  const commentCount = comments?.of === `${object}/${record.id}` ? comments.n : 0;
  const setCommentCount = (n: number) => setComments({ of: `${object}/${record.id}`, n });
  const commentsPanel: StreamPanel[] = commentTab ? [{
    key: 'comments',
    label: 'Comments',
    count: commentCount,
    content: (
      <div className="card record-comments">
        <Comments object={object} id={record.id} readOnly={record.record_status === 'archived'} heading={false} onCount={setCommentCount}
          highlight={new URLSearchParams(location.search).get('comment')} />
      </div>
    )
  }] : [];
  const panels: StreamPanel[] = [...commentsPanel, ...(tabbed ? [
    { key: 'properties' as const, label: 'Properties', content: <><div className="record-right record-tab-panel">{ownCards}</div>{propertyList}</> },
    associationsPanel
  ] : assocTab ? [associationsPanel] : [])];
  // Views: Code and Changes tabs (no activity), with Properties first on phones
  const isView = object === 'views';
  const viewTabbed = mobile && isView;
  // Every other page on phones: Properties first, then its editor (or answers, sign-in
  // history, ...), the associated records, and the activity tabs where it has a stream,
  // else Changes alone. Tablets and computers keep the columns.
  const userRoles = isUser && <UserRoles userId={record.id} onLoaded={(roles) => setUserSuperAdmin({ id: record.id, admin: roles.some((r) => r.is_admin) })} />;
  const archivedNote = (what: string, restoreTo: string) => <div className="card muted">Archived {what}. Restore this {restoreTo}.</div>;
  const editorPanel: { label: string; content: ReactNode } | null =
    object === 'forms' ? { label: 'Form', content: <FormBuilder record={record} onSaved={setRecord} /> }
    : object === 'booking_pages' ? { label: 'Editor', content: <BookingPageEditor record={record} onSaved={setRecord} /> }
    : object === 'form_submissions' ? { label: 'Answers', content: <><SubmissionAnswers record={record} />{commentThread}</> }
    : object === 'email_campaigns' ? {
      label: 'Campaign',
      content: record.record_status === 'archived'
        ? archivedNote('campaigns are not sent', 'campaign to work on it')
        : <EmailCampaignEditor record={record} onChanged={setRecord} />
    }
    : null;
  // the default for every object on a phone (views have their own tabs): never the long stack of properties
  // above the rest. New objects get it without being listed here.
  const phoneTabbed = mobile && !tabbed && !isView;
  // a page without an activity stream draws its tabs bare, without the preview tab: its preview (an
  // automation's flowchart and settings, ...) becomes the tab after Properties instead
  const previewPanel = !hasStream && preview && !editorPanel ? { label: object === 'automations' ? 'Automation' : 'Preview', content: preview } : null;
  // a form: Form, then Submissions (the stream's tab), then a survey's Results
  const resultsPanel: StreamPanel[] = object === 'forms' && surveyShown ? [{ key: 'results', label: 'Results', content: <SurveyResultsCard record={record} /> }] : [];
  const formPanels: StreamPanel[] = object === 'forms' && editorPanel ? [{ key: 'editor', ...editorPanel }, ...resultsPanel] : [];
  // forms page their submissions in the stream's tab, without the Activity tab
  const streamBare = !hasStream && object !== 'forms';
  const phonePanels: StreamPanel[] = phoneTabbed ? [
    { key: 'properties', label: 'Properties', content: <>{userRoles}<div className="record-right record-tab-panel">{ownCards}</div>{propertyList}</> },
    ...(editorPanel ? [{ key: 'editor' as const, ...editorPanel }] : previewPanel ? [{ key: 'editor' as const, ...previewPanel }] : []),
    ...resultsPanel,
    ...(isUser ? [{ key: 'sign-ins' as const, label: 'Sign-in history', content: <SignInHistory id={record.id} /> }] : []),
    ...(noRight ? [] : [associationsPanel])
  ] : [];
  const propsInTab = tabbed || viewTabbed || phoneTabbed;
  // Tablets, editor pages (forms, booking pages, ...): as on phones, the editor and the associated
  // records are tabs of the middle column instead of a row below both columns; the properties
  // stay on the left
  const editorTabbed = narrow && !mobile && !noRight && !assocTab && !!editorPanel;
  const editorPanels: StreamPanel[] = editorTabbed && editorPanel ? [{ key: 'editor', ...editorPanel }, ...resultsPanel, associationsPanel] : [];
  const viewPanels: StreamPanel[] = isView ? [
    ...(viewTabbed ? [{ key: 'properties' as const, label: 'Properties', content: propertyList }] : []),
    {
      key: 'code',
      label: 'Code',
      content: record.record_status === 'archived'
        ? <div className="card muted">Archived views do not open. Restore this view to see its code.</div>
        : <ViewCode record={record} onChanged={setRecord} />
    }
  ] : [];

  return (
    <LiveContext.Provider value={live}>
    <SnippetRecordProvider object={object} id={id}>
    <div className={`record-page${noRight || (assocAlways && !narrow) ? ' two-col' : ''}${propsInTab ? ' tabbed' : ''}`}>
      {merging && (
        <MergeRecordsModal
          object={object}
          schema={schema}
          record={record}
          onClose={() => setMerging(false)}
          onMerged={(merged) => {
            setMerging(false);
            toast('Merged');
            if (merged.id !== id) navigate(`/objects/${object}/${merged.id}`);
            else void refresh();
          }}
        />
      )}
      {erasing && (
        <EraseContactModal
          id={id}
          onClose={() => setErasing(false)}
          onErased={() => {
            setErasing(false);
            toast('Erased');
            navigate(`/objects/${object}`);
          }}
        />
      )}
      <aside className="record-left">
        <div className="record-head">
          <div className={mobile ? 'record-head-bar' : 'record-head-bar bare'}>
            {/* desktop: the crumb bar above already reads Object > Record, so the
                back link only shows on phones, where that bar hides on records;
                there the bar is only the actions menu, which sits in the tile's
                top right corner beside the name instead of taking a row of its own */}
            {mobile ? (
              <Link to={back?.to ?? `/objects/${object}`} state={BACK_TRAIL} className="back">
                <ChevronLeft size={16} /> {back?.label ?? schema.label_plural}
              </Link>
            ) : <span aria-hidden />}
            <Menu
              align="right"
              trigger={(toggle) => (
                <button className="icon-btn" onClick={toggle} aria-label="Record actions">
                  <EllipsisVertical size={18} />
                </button>
              )}
            >
              {(close) => (
                record.record_status === 'archived'
                  ? (
                    <>
                      <button onClick={() => { close(); restore(); }}>Restore</button>
                      {personalData && <button onClick={() => { close(); void downloadData(); }}>Download personal data</button>}
                      {personalData && <button className="danger" onClick={() => { close(); setErasing(true); }}>Erase this person</button>}
                      {me?.is_admin && !builtIn && <button className="danger" onClick={() => { close(); removeForGood(); }}>Delete permanently</button>}
                    </>
                  )
                  : (
                    <>
                      {canSignInAs && <button onClick={() => { close(); signInAs(); }}>Sign in as {name}</button>}
                      {canMerge && <button onClick={() => { close(); setMerging(true); }}>Merge</button>}
                      {canClone && <button onClick={() => { close(); void cloneRecord(); }}>Clone</button>}
                      {personalData && <button onClick={() => { close(); void downloadData(); }}>Download personal data</button>}
                      {personalData && <button className="danger" onClick={() => { close(); setErasing(true); }}>Erase this person</button>}
                      {archiveLocked
                        ? <button disabled title="Only a Super Admin can archive an accepted or signed quote">Archive (Super Admin only)</button>
                        : <button className="danger" onClick={() => { close(); archive(); }}>Archive</button>}
                    </>
                  )
              )}
            </Menu>
          </div>
          {record.record_status === 'archived' && (
            <div className="record-archived" role="status">
              <Archive size={15} strokeWidth={1.75} aria-hidden />
              <span>This record is archived.</span>
              {schema.permissions.delete && (
                <div className="record-archived-actions">
                  <button className="btn small" onClick={restore}>Restore</button>
                  {me?.is_admin && !builtIn && <button className="btn small danger-text" onClick={removeForGood}>Delete permanently</button>}
                </div>
              )}
            </div>
          )}
          {gone && (
            <div className="record-archived" role="status">
              <Archive size={15} strokeWidth={1.75} aria-hidden />
              <span>This record was deleted, or you can no longer see it. The page shows it as it was.</span>
            </div>
          )}
          <div className="record-identity">
            {object === 'views' ? <ViewIconAvatar record={record} onChanged={setRecord} /> : <span className="record-avatar">{initials(name)}</span>}
            <div className="record-title">
              {/* a very long name stops at three lines (record.css), the whole of it on hover */}
              <h1 title={name.length > 60 ? name : undefined}>{name}</h1>
              {((subtitle && subtitle !== name) || headerPhone?.href) && (
                <div className="record-subtitle">
                  {subtitle && subtitle !== name && (headerEmail ? <a className="contact-link header-email" href={headerEmail} title={`Email ${subtitle}`}>{subtitle}</a> : subtitle)}
                  {subtitle && subtitle !== name && headerPhone?.href && <span aria-hidden> · </span>}
                  {headerPhone?.href && (
                    <span className="with-call">
                      <a className="contact-link" href={headerPhone.href} title={`Call ${headerPhone.text}`}>{headerPhone.text}</a>
                      <CallIcon value={headerPhoneValue} object={object} id={record.id} />
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
          {composable.length > 0 && (
            <div className="record-quick-actions">
              {composable.map((o) => {
                const Icon = objectIcon(o);
                const label = objectByName.get(o)?.label_singular ?? o;
                // with a mailbox, Email writes one to send (logging stays on the Emails tab)
                const send = o === 'emails' && canSend;
                const verb = send ? 'Write' : COMPOSE_VERB[o];
                // phones, a record with a number: Call offers to dial it as well as to log a call
                if (o === 'calls' && (callable.length > 0 || (mobile && headerPhone?.href))) {
                  return (
                    <Menu key={o} trigger={(toggle) => (
                      <button onClick={toggle} aria-label={`Call or log a ${label.toLowerCase()}`} title={`Call or log a ${label.toLowerCase()}`}>
                        <span className="quick-icon"><Icon size={16} strokeWidth={1.75} /></span>
                        {label}
                      </button>
                    )}>
                      {(close) => (
                        <>
                          {callable.length > 0
                            ? callable.map((n) => <button key={n} onClick={() => { close(); callNumber(n); }}>Call {displayPhone(n)}</button>)
                            : <a className="menu-link" href={headerPhone!.href!} onClick={() => close()}>Call {headerPhone!.text}</a>}
                          <button onClick={() => { close(); void startCompose(o); }}>{verb} {label.toLowerCase()}</button>
                        </>
                      )}
                    </Menu>
                  );
                }
                return (
                  <button key={o} onClick={() => void startCompose(o, send ? 'send' : undefined)} aria-label={`${verb} ${label.toLowerCase()}`} title={`${verb} ${label.toLowerCase()}`}>
                    <span className="quick-icon"><Icon size={16} strokeWidth={1.75} /></span>
                    {label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        {!phoneTabbed && userRoles}
        {((assocTab && !tabbed) || editorTabbed) && <div className="record-right record-tab-panel">{ownCards}</div>}
        {!propsInTab && propertyList}
      </aside>

      {phoneTabbed || editorTabbed ? (
        <section className="record-middle">
          {callSound}
          {stageBar}
          <ActivityStream {...streamProps} panels={phoneTabbed ? phonePanels : editorPanels} bare={streamBare} />
        </section>
      ) : isUser ? (
        <section className="record-middle">
          <UserHistory object={object} id={record.id} schema={schema} />
        </section>
      ) : (
        <>
          <section className="record-middle">
            {callSound}
            {object === 'forms' ? (
              <ActivityStream {...streamProps} panels={formPanels} />
            ) : object === 'booking_pages' ? (
              <BookingPageEditor record={record} onSaved={setRecord} />
            ) : object === 'form_submissions' ? (
              <>
                <SubmissionAnswers record={record} />
                {commentThread}
              </>
            ) : object === 'email_campaigns' ? (
              record.record_status === 'archived'
                ? <div className="card muted">Archived campaigns are not sent. Restore this campaign to work on it.</div>
                : <EmailCampaignEditor record={record} onChanged={setRecord} />
            ) : isView ? (
              <ActivityStream {...streamProps} panels={viewPanels} bare />
            ) : (
              <>
                {stageBar}
                <ActivityStream {...streamProps} panels={panels} />
              </>
            )}
          </section>

          {!noRight && !assocTab && !phoneTabbed && <aside className="record-right">
            {ownCards}
            {associationCards}
          </aside>}
        </>
      )}
    </div>
    </SnippetRecordProvider>
    </LiveContext.Provider>
  );
}

const isHtml = (p: Property) => p.type === 'text' && p.options.display === 'html';
const isCode = (p: Property) => p.type === 'text' && p.options.display === 'code';

// A left-side value: code in a grey monospace box, anything else as text;
// both cut to six lines with Show more when longer.
// a refused save naming the record that already has the value
// ("x is already the email of another contact (0000000068). ..."): the id
// links to that record, in a new tab so the edit here stays put
function linkOtherRecord(message: string, object: string): ReactNode {
  const m = /^(.* of another [^(]+ \()([0-9a-z]+)(\).*)$/s.exec(message);
  if (!m) return message;
  return (
    <>
      {m[1]}
      <a href={`/objects/${object}/${m[2]}`} target="_blank" rel="noopener noreferrer">{m[2]}</a>
      {m[3]}
    </>
  );
}

// row: the record's values, so money reads in the record's own currency (display.tsx)
function propValue(p: Property, value: unknown, row?: Record<string, unknown>): ReactNode {
  if (isCode(p) && typeof value === 'string' && value) return <ShowMore as="pre" className="prop-code">{value}</ShowMore>;
  const shown = displayValue(p, value, row);
  if (!shown) return <EmptyValue />;
  return <ShowMore as="div">{shown}</ShowMore>;
}

// The stage bar across the top of a deal or ticket (or any object whose stage
// follows a pipeline): every stage of the record's pipeline as a step, the
// current one marked, a click moves the record there. Stages and their won and
// closed flags are the stage property's own options (Settings > Properties); the
// save is the same PATCH the property row makes. Closed stages read as won (green)
// or lost (red); a pipeline without a won stage (tickets) shows its closed
// stages as done, not lost.
const firstValue = (v: unknown) => (Array.isArray(v) ? v[0] : v);

function StageBar({ schema, record, lock, onSaved }: { schema: ObjectDef; record: CrmRecord; lock: RecordLock | null; onSaved: (r: CrmRecord) => void }) {
  const { toast } = useApp();
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stageProp = schema.properties.find((p) => p.api_name === 'stage' && p.type === 'dropdown' && p.record_status === 'active');
  if (!stageProp) return null;
  const parentName = typeof stageProp.options.parent_property === 'string' ? stageProp.options.parent_property : null;
  const pipelineProp = parentName ? schema.properties.find((p) => p.api_name === parentName && p.record_status === 'active') : undefined;
  const pipelines = (pipelineProp?.dropdown_options ?? []).filter((o) => o.record_status === 'active');
  const current = firstValue(record.properties.stage);
  let pipeline = pipelineProp ? firstValue(record.properties[pipelineProp.api_name]) as string | undefined : undefined;
  // no pipeline yet: the only one there is (and it is set along with the stage)
  const setsPipeline = !!pipelineProp && !pipeline && pipelines.length === 1;
  if (setsPipeline) pipeline = pipelines[0].api_value;
  const all = (stageProp.dropdown_options ?? []).filter((o) => o.record_status === 'active');
  // several pipelines and none picked: which stages apply is not known, so no bar
  if (pipelineProp && !pipeline && all.some((o) => o.parent_values?.length)) return null;
  const stages = all
    .filter((o) => !pipeline || !o.parent_values?.length || o.parent_values.includes(pipeline) || o.api_value === current)
    .sort((a, b) => a.display_order - b.display_order);
  if (stages.length < 2) return null;
  const hasWon = stages.some((o) => o.is_won);
  const at = stages.findIndex((o) => o.api_value === current);
  const canEdit = schema.permissions.edit && record.can_edit !== false && record.record_status !== 'archived'
    && isEditable(stageProp) && !(lock && (lock.props === 'all' || lock.props.includes('stage')));

  async function move(value: string) {
    if (!stageProp || value === current || saving) return;
    setSaving(value);
    setError(null);
    try {
      const properties: Record<string, unknown> = { stage: fromInput(stageProp, value) };
      if (setsPipeline && pipelineProp && pipeline) properties[pipelineProp.api_name] = fromInput(pipelineProp, pipeline);
      onSaved(await api<CrmRecord>('PATCH', `/v1/objects/${schema.api_name}/${record.id}`, { properties }));
      toast('Saved');
    } catch (err) {
      const raw = (err as Error).message;
      setError(raw.startsWith(`${stageProp.label}: `) ? raw.slice(stageProp.label.length + 2) : raw);
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="stage-bar-wrap">
      <ol className="stage-bar" aria-label={stageProp.label}>
        {stages.map((o, i) => {
          const outcome = o.is_won ? 'won' : o.is_closed ? (hasWon ? 'lost' : 'won') : null;
          const state = i === at ? 'current' : at >= 0 && i < at && !o.is_closed ? 'done' : '';
          return (
            <li key={o.api_value} className={`stage-step ${state}${outcome ? ` ${outcome}` : ''}`}>
              <button
                type="button"
                disabled={!canEdit || !!saving}
                aria-current={i === at ? 'step' : undefined}
                title={i === at ? `${stageProp.label}: ${o.label}` : canEdit ? `Move to ${o.label}` : o.label}
                onClick={() => void move(o.api_value)}
              >
                {state === 'done' && <Check size={13} aria-hidden />}
                <span className="stage-step-label">{o.label}</span>
                {saving === o.api_value && <Spinner />}
              </button>
            </li>
          );
        })}
      </ol>
      {error && <div className="error stage-bar-error" role="alert">{error}</div>}
    </div>
  );
}

// An email or phone property at rest: MultiValueTable's rows (value, Primary,
// label), with each address a mailto: link and each number a tel: link, so a
// tap on a phone writes or dials. The row's pencil, and a click anywhere else on
// the row, still open the editor (the row's press handler skips links).
// at: the record they are on, for the call icon beside each number
function ContactValues({ type, value, at }: { type: 'email' | 'phone'; value: unknown; at: { object: string; id: string } }) {
  const list = entriesOf(value);
  if (list.length === 0) return <MultiValueTable type={type} value={value} />;
  return (
    <table className="mv-table">
      <tbody>
        {list.map((e, i) => {
          const text = type === 'phone' ? displayPhone(e.value) : e.value;
          const href = type === 'phone' ? telHref(e.value) : mailtoHref(e.value);
          return (
            <tr key={e.value}>
              <td className="mv-value">
                {href
                  ? <a className="contact-link" href={href} onClick={(ev) => ev.stopPropagation()} title={type === 'phone' ? `Call ${text}` : `Email ${text}`}>{text}</a>
                  : <span>{text}</span>}
                {type === 'phone' && <CallIcon value={e.value} {...at} />}
                {i === 0 && list.length > 1 && <span className="mv-primary">Primary</span>}
              </td>
              <td className="mv-label">{labelText(e.label)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

const HTML_HINTS: Record<string, string> = {
  'users.email_signature': 'Added to the end of emails this user sends. Images must be public links: upload one to CRM files (its public link is turned on), choose a CRM file, or use a public web address. Scripts and forms are removed on save.'
};

// flash: properties someone else just changed; changedBy: who changed each (live updates)
export function PropertyList({ schema, record, lock, onSaved, flash = null, changedBy = {} }: {
  schema: ObjectDef; record: CrmRecord; lock: RecordLock | null; onSaved: (r: CrmRecord) => void;
  flash?: Set<string> | null; changedBy?: Record<string, string | null>;
}) {
  const { toast, objectByName } = useApp();
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  // the value when editing started: if it changes underneath (someone else
  // saved it), the box keeps what is being typed and says so
  const startValue = useRef('null');
  // the property whose edit Escape (or Cancel) just ended: a blur from its
  // closing box must not save what was typed
  const cancelled = useRef<string | null>(null);
  // false when the editor reopens after a refused save: it shows the text
  // without taking focus back from wherever the user went
  const [focusEditor, setFocusEditor] = useState(true);
  // a refused save, shown under that property; failed: the value refused;
  // retry: the CRM did not answer or broke, so the same value may be sent again
  const [error, setError] = useState<{ property: string; message: string; failed: string; retry?: boolean } | null>(null);
  // collapsed sections; System starts closed
  const [closed, setClosed] = useState<Record<string, boolean>>({ system: true });
  // an HTML property (display "html": email signatures, template bodies) open
  // in the editor with its preview
  const [htmlEditing, setHtmlEditing] = useState<Property | null>(null);
  const [historyOf, setHistoryOf] = useState<Property | null>(null);
  // dates being corrected in it, not saved yet
  const [datesDirty, setDatesDirty] = useState(false);
  // on a phone the row being edited sits at the top and the page holds still
  const listRef = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();
  usePinWhileEditing(isMobile, editing, listRef, '.prop-row.editing');
  // and taps outside the open editor do nothing: it closes with Save or Cancel
  useHoldTapsOutside(isMobile, editing, HOLD_KEEP);
  async function copyValue(p: Property) {
    const value = record.properties[p.api_name];
    // HTML and code copy as written; email and phone copy only the primary;
    // everything else as it reads on the page
    const text = isMultiType(p)
      ? primaryValue(value) ?? ''
      : typeof value === 'string' && (isHtml(p) || isCode(p)) ? value : formatValue(p, value, record.properties);
    try {
      await navigator.clipboard.writeText(text);
      toast(`${p.label} copied`);
    } catch {
      toast('Could not copy');
    }
  }
  const addressGroups = useAddressGroups(schema.api_name);
  // the address group a property belongs to (any of its parts)
  const groupOf = (p: Property) => addressGroups.find((g) => GROUP_ORDER.some((k) => g[k] === p.api_name));
  const fullAddress = (g: AddressGroup) => addressText(g, (name) => {
    const prop = schema.properties.find((x) => x.api_name === name);
    return prop ? formatValue(prop, record.properties[name]) : '';
  });
  async function copyAddress(g: AddressGroup) {
    try {
      await navigator.clipboard.writeText(fullAddress(g));
      toast('Address copied');
    } catch {
      toast('Could not copy');
    }
  }
  const shown = schema.properties.filter((p) => p.record_status === 'active' && !['object_type_id', 'merged_ids', ...(HIDDEN_PROPS[schema.api_name] ?? [])].includes(p.api_name));
  // each address group's properties together, in order (Settings → Address autocomplete)
  const extraSections = (PROP_SECTIONS[schema.api_name] ?? [])
    .map((sec) => ({ ...sec, list: sec.props.map((n) => shown.find((p) => p.api_name === n)).filter((p): p is Property => !!p) }))
    .filter((sec) => sec.list.length > 0);
  const inSection = new Set(extraSections.flatMap((sec) => sec.list.map((p) => p.api_name)));
  const mainAll = aboutOrder(schema.api_name, withAddressesTogether(shown.filter((p) => (!p.is_base || p.api_name === 'name') && !inSection.has(p.api_name)), addressGroups));
  // an address group with two or more parts here is one Address row, where
  // its first part was (components/AddressField.tsx)
  const addressRows = new Map<string, AddressGroup>();
  const otherParts = new Set<string>();
  for (const g of addressGroups) {
    const names = groupMembers(g).filter((n) => mainAll.some((p) => p.api_name === n));
    if (names.length < 2) continue;
    const first = mainAll.find((p) => names.includes(p.api_name))!.api_name;
    addressRows.set(first, g);
    for (const n of names) if (n !== first) otherParts.add(n);
  }
  const main = mainAll.filter((p) => !otherParts.has(p.api_name));
  const system = shown.filter((p) => p.is_base && p.api_name !== 'name');
  // without edit access (the role, or this record only through a read-only
  // sharing rule) every property is locked, like a calculation; a save's
  // reply has no can_edit, which counts as editable
  const canEdit = schema.permissions.edit && record.can_edit !== false;
  const locked = (p: Property) => !!lock && (lock.props === 'all' || lock.props.includes(p.api_name));
  // activity bodies written in the composer (plain text with @mention tokens)
  const richBody = (p: Property) => p.api_name === 'body' && p.type === 'text' && !isHtml(p) && !isCode(p) && ['notes', 'calls', 'tasks', 'comments'].includes(schema.api_name);
  const editable = (p: Property) => canEdit && isEditable(p) && !locked(p);

  function start(p: Property) {
    const g = addressRows.get(p.api_name);
    if (g) {
      startAddress(g);
      return;
    }
    if (!editable(p)) return;
    if (isHtml(p)) {
      setHtmlEditing(p);
      return;
    }
    cancelled.current = null;
    setEditing(p.api_name);
    setFocusEditor(true);
    startValue.current = JSON.stringify(record.properties[p.api_name] ?? null);
    // after a refused save, carry on from the refused text
    setDraft(error?.property === p.api_name ? error.failed : toInput(p, record.properties[p.api_name]));
    if (error?.property !== p.api_name) setError(null);
  }

  // A refused value stays in the box with the reason under it; it is not
  // saved, and leaving it unchanged does not try again (unless the CRM never
  // judged it: no answer, or a server error).
  async function commit(p: Property, final?: string) {
    if (editing !== p.api_name || cancelled.current === p.api_name) return;
    const text = final ?? draft;
    // a value the box itself refuses ("12abc" in a number) is never sent, by
    // any path (Save, a phone's Save, leaving the box): the editor stays open
    // and the box's own "Enter a number." shows under it (NumberInput, on blur)
    if (inputProblem(p, text)) {
      setDraft(text);
      return;
    }
    const value = fromInput(p, text);
    const before = JSON.stringify(record.properties[p.api_name] ?? null);
    setEditing(null);
    // unchanged here: nothing to save (and never put back a value someone else just changed)
    if (JSON.stringify(value) === before || JSON.stringify(value) === startValue.current) {
      setError(null);
      return;
    }
    if (error?.property === p.api_name && error.failed === text && !error.retry) {
      setEditing(p.api_name);
      setFocusEditor(false);
      return;
    }
    // a new primary address or number is confirmed first; No keeps the editor open
    if (isMultiType(p) && !(await confirmPrimaryChange(p.type, record.properties[p.api_name], value))) {
      setDraft(text);
      setEditing(p.api_name);
      setFocusEditor(false);
      return;
    }
    try {
      onSaved(await api<CrmRecord>('PATCH', `/v1/objects/${schema.api_name}/${record.id}`, { properties: { [p.api_name]: value } }));
      setError(null);
      toast('Saved');
      // a deal's, quote's or invoice's own discount (0104) changes what its amount should be
      if (DISCOUNT_PARENTS.includes(schema.api_name) && (p.api_name === 'discount_type' || p.api_name === 'discount_value')) {
        const updated = await offerAmountUpdates([{ object: schema.api_name, id: record.id }], (o) => objectByName.get(o)?.label_singular ?? o).catch(() => 0);
        if (updated) onSaved(await api<CrmRecord>('GET', `/v1/objects/${schema.api_name}/${record.id}`));
      }
    } catch (err) {
      // the message names the property; under the field that is redundant
      const raw = (err as Error).message;
      const message = raw.startsWith(`${p.label}: `) ? raw.slice(p.label.length + 2) : raw;
      setError({ property: p.api_name, message, failed: text, retry: !(err instanceof ApiError) || err.status >= 500 });
      setDraft(text);
      setEditing(p.api_name);
      // email and phone lists save only from their button, so focus can go
      // back into the box to fix the number; other boxes save on blur, and
      // focusing them again would only invite the same refused save
      setFocusEditor(isMultiType(p));
    }
  }

  // ---- an address group as one row ----
  const [addressDraft, setAddressDraft] = useState<Record<string, string>>({});
  const addressStart = useRef('');
  const addressKey = (g: AddressGroup) => `address:${g.street_1}`;
  const addressInputs = (g: AddressGroup) => Object.fromEntries(groupProperties(g, schema.properties).map((p) => [p.api_name, toInput(p, record.properties[p.api_name])]));
  function startAddress(g: AddressGroup) {
    const key = addressKey(g);
    if (editing === key || !groupProperties(g, schema.properties).some(editable)) return;
    const values = addressInputs(g);
    cancelled.current = null;
    setAddressDraft(values);
    addressStart.current = JSON.stringify(values);
    setEditing(key);
    setFocusEditor(true);
    setError(null);
  }
  // only the parts that changed are sent, in one save
  async function saveAddress(g: AddressGroup) {
    const key = addressKey(g);
    if (editing !== key) return;
    const properties: Record<string, unknown> = {};
    for (const p of groupProperties(g, schema.properties)) {
      if (!editable(p)) continue;
      const text = addressDraft[p.api_name] ?? '';
      const problem = inputProblem(p, text);
      if (problem) {
        setError({ property: key, message: `${p.label}: ${problem}`, failed: '' });
        return;
      }
      const v = fromInput(p, text);
      if (JSON.stringify(v) !== JSON.stringify(record.properties[p.api_name] ?? null)) properties[p.api_name] = v;
    }
    if (Object.keys(properties).length === 0) {
      setEditing(null);
      setError(null);
      return;
    }
    try {
      onSaved(await api<CrmRecord>('PATCH', `/v1/objects/${schema.api_name}/${record.id}`, { properties }));
      setEditing(null);
      setError(null);
      toast('Address saved');
    } catch (err) {
      setError({ property: key, message: (err as Error).message, failed: '' });
      setFocusEditor(false);
    }
  }
  const editingAddress = editing?.startsWith('address:') ? editing : null;
  useEffect(() => {
    if (!editingAddress) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        setEditing(null);
        setError(null);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [editingAddress]);

  // A picked address (Settings → Address autocomplete): the street and the
  // rest of its group are saved together.
  async function fill(p: Property, values: Record<string, string>) {
    if (editing !== p.api_name) return;
    setEditing(null);
    const properties: Record<string, unknown> = {};
    for (const [name, text] of Object.entries(values)) {
      const prop = schema.properties.find((x) => x.api_name === name);
      if (!prop || !editable(prop)) continue;
      const v = fromInput(prop, text);
      if (JSON.stringify(v) !== JSON.stringify(record.properties[name] ?? null)) properties[name] = v;
    }
    if (Object.keys(properties).length === 0) {
      setError(null);
      return;
    }
    try {
      onSaved(await api<CrmRecord>('PATCH', `/v1/objects/${schema.api_name}/${record.id}`, { properties }));
      setError(null);
      toast('Address saved');
    } catch (err) {
      const text = values[p.api_name] ?? '';
      setError({ property: p.api_name, message: (err as Error).message, failed: text });
      setDraft(text);
      setEditing(p.api_name);
      setFocusEditor(false);
    }
  }

  // email and phone lists and multi-choice dropdowns are saved with a button;
  // on a phone every property is (leaving the box or closing a list does not
  // save, and the editor has Cancel too)
  const savesWithButton = (p: Property) => isMobile || isMultiType(p) || (p.type === 'dropdown' && p.options.single_value !== true);
  const hasCancel = (p: Property) => isMobile || isMultiType(p);
  // on a phone a box's own commit (blur, a closing calendar or list) only
  // keeps the value; email and phone lists already save only from their button
  // or Enter, so they keep that
  const onInputCommit = (p: Property) => (v?: string) => {
    if (isMobile && !isMultiType(p)) {
      if (v !== undefined) setDraft(v);
      return;
    }
    void commit(p, v);
  };
  const cancel = (p: Property) => {
    if (editing !== p.api_name) return;
    // the box may still report a blur as it goes away: that is not a save
    cancelled.current = p.api_name;
    setEditing(null);
    setError(null);
  };

  // Escape always cancels: the editor closes and the old value stays, even when
  // something was typed (the box's own Escape, closing a list or a suggestion
  // menu, is left to it). Leaving the box still saves. An email or phone list
  // (saved with a button, not on leaving the box) also closes on a click
  // outside its box while unchanged; with changes it stays open for Save or
  // Cancel, so nothing typed is lost by a stray click.
  const editingProp = editing ? schema.properties.find((x) => x.api_name === editing) : undefined;
  const unchanged = !!editingProp && JSON.stringify(fromInput(editingProp, draft)) === startValue.current;
  useEffect(() => {
    if (!editingProp) return;
    const close = () => cancel(editingProp);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
  useEffect(() => {
    if (!editingProp || !unchanged) return;
    const close = () => cancel(editingProp);
    const onDown = (e: MouseEvent) => {
      if (isMobile || !isMultiType(editingProp)) return;
      const t = e.target as HTMLElement;
      // dropdown lists and dialogs are rendered on <body>
      if (t.closest?.('.prop-row.editing, .select-menu, .modal, [role="dialog"]')) return;
      close();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  });

  // A row opens for the row the mouse went down on, not the one it comes up
  // on: pressing on another row closes the open editor first (blur, or the
  // click-outside above), the list shrinks, and the row under the mouse moves
  // away before the button comes up, so a plain click would never reach it.
  const pressed = useRef<Property | null>(null);
  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => {
    const onUp = () => {
      const p = pressed.current;
      pressed.current = null;
      // dragging to select a value's text is not a request to edit it
      if (p && !window.getSelection()?.toString()) startRef.current(p);
    };
    document.addEventListener('mouseup', onUp);
    return () => document.removeEventListener('mouseup', onUp);
  }, []);
  const press = (p: Property) => (e: React.MouseEvent) => {
    if (e.button !== 0 || editing === p.api_name) return;
    if ((e.target as HTMLElement).closest('.prop-tools, button, a, input, textarea')) return;
    pressed.current = p;
  };

  const section = (key: string, title: string, props: Property[]) => {
    const open = !closed[key];
    const Chevron = open ? ChevronDown : ChevronRight;
    return (
      <section className={`prop-section ${key}`}>
        <button className="prop-section-head" aria-expanded={open} onClick={() => setClosed((c) => ({ ...c, [key]: open }))}>
          <Chevron size={16} />
          <h3>{title}</h3>
          {key === 'main' && !canEdit && <span className="push-right"><StatusPill tone="off">View only</StatusPill></span>}
          {key === 'main' && canEdit && lock?.props === 'all' && <span className="push-right" title={lock.reason}><StatusPill tone="off">Locked</StatusPill></span>}
          {!open && <span className="prop-section-count">{props.length}</span>}
        </button>
        {open && <div className="prop-section-body">{props.map((p) => {
          const g = addressRows.get(p.api_name);
          return g ? addressRow(g, p) : row(p, key === 'main' && canEdit);
        })}</div>}
      </section>
    );
  };

  const editActions = (p: Property) => (
    <div className="prop-edit-actions">
      {hasCancel(p) && <button className="btn small ghost" onClick={() => cancel(p)}>Cancel</button>}
      {(() => {
        // primary once something changed, greyed out until then
        const unchanged = JSON.stringify(fromInput(p, draft)) === startValue.current;
        return <button className={`btn small${unchanged ? '' : ' primary'}`} onClick={() => commit(p)} disabled={unchanged}>Save</button>;
      })()}
    </div>
  );

  const addressRow = (g: AddressGroup, first: Property) => {
    const key = addressKey(g);
    const label = groupLabel(g);
    const parts = groupProperties(g, schema.properties);
    const canChange = parts.some(editable);
    const isEditing = editing === key;
    const read = (name: string) => {
      const prop = parts.find((x) => x.api_name === name);
      return prop ? formatValue(prop, record.properties[name]) : '';
    };
    const unchanged = JSON.stringify(addressDraft) === addressStart.current;
    // Clear empties every part this person may change (saved with Save)
    const cleared = Object.fromEntries(Object.entries(addressDraft).map(([n, v]) => [n, parts.some((x) => x.api_name === n && editable(x)) ? '' : v]));
    const actions = (
      <div className="prop-edit-actions">
        <button className="btn small ghost" onClick={() => { setAddressDraft(cleared); if (error?.property === key) setError(null); }}
          disabled={JSON.stringify(cleared) === JSON.stringify(addressDraft)}>Clear</button>
        <button className="btn small ghost" onClick={() => { setEditing(null); setError(null); }}>Cancel</button>
        <button className={`btn small${unchanged ? '' : ' primary'}`} onClick={() => void saveAddress(g)} disabled={unchanged}>Save</button>
      </div>
    );
    return (
      <div key={key} className={`prop-row address-row${canChange ? ' editable' : ''}${isEditing ? ' editing' : ''}${parts.some((p) => flash?.has(p.api_name)) && !isEditing ? ' live-changed' : ''}`} onMouseDown={press(first)}>
        <div className="prop-label">
          <span>{label}</span>
          {!isEditing && (
            <span className="prop-tools" onClick={(e) => e.stopPropagation()}>
              {canChange && (
                <button type="button" className="prop-tool" onClick={() => startAddress(g)} aria-label={`Edit ${label}`} title="Edit"><Pencil size={13} /></button>
              )}
              {fullAddress(g) !== '' && (
                <button type="button" className="prop-tool" onClick={() => void copyAddress(g)} aria-label={`Copy ${label}`} title="Copy"><Copy size={13} /></button>
              )}
            </span>
          )}
          {isMobile && isEditing && actions}
          {!canChange && canEdit && <Lock className="prop-lock" size={12} aria-label="Read only" />}
        </div>
        {isEditing ? (
          <div className="prop-edit" onClick={(e) => e.stopPropagation()}>
            <AddressEditor object={schema.api_name} group={g} properties={schema.properties} values={addressDraft} autoFocus={focusEditor} canEdit={editable}
              onChange={(v) => { setAddressDraft(v); if (error?.property === key) setError(null); }}
              onEnter={() => void saveAddress(g)} />
            {!isMobile && actions}
          </div>
        ) : (
          <div className="prop-value"><AddressView group={g} read={read} empty={<EmptyValue />} /></div>
        )}
        {error?.property === key && <div className="error prop-error" role="alert">{linkOtherRecord(error.message, schema.api_name)}</div>}
      </div>
    );
  };

  // showLock: mark properties nobody can edit here (calculations, read-only),
  // in the main section only; System is all set by the CRM
  const row = (p: Property, showLock: boolean) => (
    <div key={p.api_name} className={`prop-row${editable(p) ? ' editable' : ''}${editing === p.api_name ? ' editing' : ''}${isHtml(p) ? ' html' : ''}${flash?.has(p.api_name) && editing !== p.api_name ? ' live-changed' : ''}`} onMouseDown={press(p)}
      {...(p.options.phi === true ? PHI_HOVER : {})}>
      <div className="prop-label">
        <span title={p.description || undefined}>{p.label}</span>
        {editing !== p.api_name && (
          <span className="prop-tools" onClick={(e) => e.stopPropagation()}>
            {editable(p) && (
              <button type="button" className="prop-tool" onClick={() => start(p)} aria-label={`Edit ${p.label}`} title="Edit"><Pencil size={13} /></button>
            )}
            <button type="button" className="prop-tool" onClick={() => setHistoryOf(p)} aria-label={`History of ${p.label}`} title="History"><History size={13} /></button>
            {formatValue(p, record.properties[p.api_name]) !== '' && (
              <button type="button" className="prop-tool" onClick={() => void copyValue(p)} aria-label={`Copy ${p.label}`} title="Copy"><Copy size={13} /></button>
            )}
            {(() => {
              const g = groupOf(p);
              return g && fullAddress(g) !== '' && (
                <button type="button" className="prop-tool" onClick={() => void copyAddress(g)} aria-label="Copy full address" title="Copy full address"><MapPin size={13} /></button>
              );
            })()}
          </span>
        )}
        {/* on a phone Cancel and Save sit on the title line, above the box, so
            its dropdown list or address suggestions never cover them */}
        {isMobile && editing === p.api_name && editActions(p)}
        {showLock && !editable(p) && p.type !== 'file' && (
          locked(p)
            ? <span className="prop-lock" title={lock!.reason}><Lock size={12} aria-label={lock!.reason} /></span>
            : <Lock className="prop-lock" size={12} aria-label="Read only" />
        )}
      </div>
      {editing === p.api_name ? (
        <div className="prop-edit" onClick={(e) => e.stopPropagation()}>
          <PropertyInput property={p} object={schema.api_name} value={draft} autoFocus={focusEditor} onCommit={onInputCommit(p)} onFill={(values) => fill(p, values)}
            onChange={(v) => {
              setDraft(v);
              // a refused save's message goes once the value is changed (it was about the old one)
              if (error?.property === p.api_name && v !== error.failed) setError(null);
              // a single-choice dropdown is saved the moment a choice is picked, as in the table
              // (it used to wait for the box to lose focus, so a reload lost the pick); phones save with the button
              if (!isMobile && p.type === 'dropdown' && p.options.single_value === true) void commit(p, v);
            }} />
          {!isMobile && savesWithButton(p) && editActions(p)}
        </div>
      ) : p.type === 'file' ? (
        <div className="prop-value">
          <FileField object={schema.api_name} record={record} property={p} canEdit={canEdit && p.record_status === 'active' && !p.read_only} onSaved={onSaved} />
        </div>
      ) : isHtml(p) && typeof record.properties[p.api_name] === 'string' && record.properties[p.api_name] ? (
        <div className="prop-value">
          <HtmlValue html={record.properties[p.api_name] as string} title={p.label} onEdit={editable(p) ? () => start(p) : undefined} />
        </div>
      ) : isMultiType(p) ? (
        <div className="prop-value">
          <ContactValues type={p.type} value={record.properties[p.api_name]} at={{ object: schema.api_name, id: record.id }} />
        </div>
      ) : richBody(p) && typeof record.properties[p.api_name] === 'string' && record.properties[p.api_name] ? (
        // a note's (call's, task's) body reads as in the activity stream: @mentions and simple Markdown
        <div className="prop-value"><ShowMore as="div"><MentionText text={record.properties[p.api_name] as string} /></ShowMore></div>
      ) : schema.api_name === 'lists' && p.api_name === 'list_object' && typeof record.properties[p.api_name] === 'string' ? (
        // a list's object is stored by its api name ("contacts"): show its label ("Contacts")
        <div className="prop-value">{objectByName.get(record.properties[p.api_name] as string)?.label_plural ?? (record.properties[p.api_name] as string)}</div>
      ) : (
        <div className="prop-value">{isNumberText(schema.api_name, p.api_name) && record.properties[p.api_name]
          ? displayPhone(String(record.properties[p.api_name]))
          : propValue(p, record.properties[p.api_name], record.properties)}</div>
      )}
      {editing === p.api_name && JSON.stringify(record.properties[p.api_name] ?? null) !== startValue.current && (
        <div className="prop-conflict" role="status">
          {changedBy[p.api_name] ?? 'Someone else'} changed this to {displayValue(p, record.properties[p.api_name]) || 'nothing'} while you were editing. Saving replaces it.
        </div>
      )}
      {error?.property === p.api_name && <div className="error prop-error" role="alert">{linkOtherRecord(error.message, schema.api_name)}</div>}
    </div>
  );

  return (
    <div className="props" ref={listRef}>
      {schema.properties.some((p) => p.options.phi === true) && <div className="phi-reveal-row"><PhiRevealButton /></div>}
      {section('main', `About this ${schema.label_singular.toLowerCase()}`, main)}
      {extraSections.map((sec) => <Fragment key={sec.key}>{section(sec.key, sec.title, sec.list)}</Fragment>)}
      {section('system', 'System', system)}
      {historyOf && (
        <Modal title={`${historyOf.label} history`} onClose={() => { setHistoryOf(null); setDatesDirty(false); }} wide dirty={datesDirty}>
          {historyOf.type === 'dropdown' && historyOf.record_status === 'active' && (
            <DropdownDates object={schema.api_name} id={record.id} property={historyOf} renderValue={(v) => historyValue(historyOf, [v])} onDirty={setDatesDirty} />
          )}
          <ChangeHistory object={schema.api_name} id={record.id} schema={schema} fixedProperty={historyOf.api_name} />
        </Modal>
      )}
      {htmlEditing && (
        <HtmlEditorModal
          title={`Edit ${htmlEditing.label.toLowerCase()}`}
          value={typeof record.properties[htmlEditing.api_name] === 'string' ? record.properties[htmlEditing.api_name] as string : ''}
          hint={HTML_HINTS[`${schema.api_name}.${htmlEditing.api_name}`]}
          onClose={() => setHtmlEditing(null)}
          onSave={async (html) => {
            onSaved(await api<CrmRecord>('PATCH', `/v1/objects/${schema.api_name}/${record.id}`, { properties: { [htmlEditing.api_name]: html.trim() ? html : null } }));
            setHtmlEditing(null);
            toast('Saved');
          }}
        />
      )}
    </div>
  );
}

// what still takes taps while a property is edited on a phone: the editor and
// the lists, calendars and dialogs it opens on <body>
const HOLD_KEEP = '.prop-row.editing, .menu, .select-menu, .modal, [role="dialog"], .flatpickr-calendar';

export type ActivityTab = (typeof ACTIVITY_OBJECTS)[number];
type Tab = 'preview' | PanelTab | 'activity' | (typeof ACTIVITY_OBJECTS)[number] | 'page_views' | 'automations' | 'changes';
// On phones the properties and the right column are tabs of the stream (RecordPage passes them in)
type PanelTab = 'comments' | 'properties' | 'associations' | 'code' | 'editor' | 'results' | 'sign-ins';
interface StreamPanel { key: PanelTab; label: string; count?: number; content: ReactNode }

type HistoryVia = 'crm_ui' | 'api' | 'mcp' | 'calculation' | 'automation' | 'other';

interface HistoryRow {
  property: string;
  old_value: unknown;
  new_value: unknown;
  changed_at: string;
  changed_by: string;
  source: string;
  via: HistoryVia;
  changed_by_name: string | null;
  api_key_id: string | null;
  api_key_name: string | null;
  // the automation and run that made it (migration 0179)
  automation_id?: string | null;
  automation_run_id?: string | null;
  automation_name?: string | null;
  // the API's readable name for any actor, system ones included (absent from older APIs)
  changed_by_label?: string | null;
}

interface HistoryFacets {
  properties: string[];
  // label: the API's readable name for the actor (absent from older APIs)
  changed_by: { changed_by: string; name: string | null; label?: string | null }[];
  via: HistoryVia[];
}

const TASK_TONES: Record<string, Tone> = { not_started: 'off', in_progress: 'info', waiting: 'pending', completed: 'on' };

const VIA_LABELS: Record<HistoryVia, string> = { crm_ui: 'CRM UI', api: 'API', mcp: 'MCP', calculation: 'Calculation', automation: 'Automation', other: 'Other' };

// the Activity tab's Created entry (StreamItem.object), never a real object name
const CREATED_EVENT = '__created';

// How a record came to be, from its history's sources (the setters of
// crm.source in the API) and, failing those, the channel.
const CREATED_FROM: Record<string, string> = {
  public_form: 'from a form submission',
  booking_page: 'from a booking page',
  card_scanner: 'with the card scanner',
  clone: 'by copying another record',
  import: 'by an import',
  mailbox_send: 'when an email was sent',
  mailbox_sync: 'from a synced mailbox',
  email: 'from an email',
  postmark_inbound: 'from an email',
  calendar_sync: 'from a synced calendar',
  migration: 'when the CRM was set up',
  setup: 'when the CRM was set up',
  public_page: 'from a public page',
  landing_page: 'from a landing page',
  payments: 'from a payment',
  stripe_webhook: 'from Stripe',
  stripe_sync: 'from Stripe'
};

// "This contact was created by Ana Li in the CRM." Without a history row, the sentence says only that it was created.
function createdSentence(label: string, row: HistoryRow | null): string {
  const what = `This ${label.toLowerCase()} was created`;
  if (!row) return `${what}.`;
  if (row.via === 'automation') return `${what} by the ${row.automation_name ? `${row.automation_name} ` : ''}automation.`;
  const how = CREATED_FROM[row.source]
    ?? (row.via === 'crm_ui' ? 'in the CRM'
      : row.via === 'api' ? `through the API${row.api_key_name ? ` (${row.api_key_name})` : ''}`
        : row.via === 'mcp' ? 'through an AI app (MCP)'
          : null);
  const who = row.changed_by_name ? ` by ${row.changed_by_name}` : '';
  return `${what}${who}${how ? ` ${how}` : ''}.`;
}

function activityTime(object: string, r: CrmRecord): string {
  const p = r.properties;
  const t = object === 'calls' ? p.started_at : object === 'emails' || object === 'sms_messages' ? p.sent_at : object === 'tasks' ? p.due_at : object === 'signing_requests' ? p.sent_at : object === 'form_submissions' ? p.submitted_at : null;
  return String(t ?? p.created_at ?? '');
}

// What the activity search looks through: title, body, people and answers.
function searchText(object: string, r: CrmRecord): string {
  const p = r.properties;
  const answers = object === 'form_submissions' ? answersOf(r).map((a) => `${a.label} ${a.value}`).join(' ') : '';
  return [p.name, p.subject, mentionsAsText(plain(p.body)), p.from_address, p.to_addresses, p.from_number, p.to_number, p.responder_name, p.responder_email, answers]
    .filter((v) => v !== null && v !== undefined).map(String).join(' ');
}

const firstOf = (v: unknown) => (Array.isArray(v) ? v[0] : v);
// a text's name is only its first words, which show under the title anyway
const smsTitle = (p: Record<string, unknown>) => {
  const channel = channelOf(p.channel);
  return `${channel === 'sms' ? 'Text' : messageWord(channel)} ${firstOf(p.direction) === 'inbound' ? 'received' : 'sent'}`;
};
// "Text", "WhatsApp" or "Signal", and "Message" when there are several
const conversationName = (texts: { record: CrmRecord }[]) => {
  const all = new Set(texts.map((x) => channelOf(x.record.properties.channel)));
  const [only] = all;
  return all.size > 1 || !only ? 'Message' : only === 'sms' ? 'Text' : CHANNEL_NAMES[only];
};
const SMS_NO_WORDS = 'No words. Pictures and files show on the SMS tab.';
const smsText = (p: Record<string, unknown>) => (typeof p.body === 'string' && p.body.trim()) || SMS_NO_WORDS;

function plain(text: unknown): string {
  if (typeof text !== 'string') return '';
  // email bodies are HTML; show text only (never inject it as markup)
  const stripped = text
    .replace(/<(style|script|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  // invisible characters go first: newsletters pad their hidden preview text with
  // "&nbsp;&zwnj;" over and over, and a zero-width character between the spaces
  // kept them from collapsing into one (a long gap in the excerpt)
  return decodeEntities(stripped).replace(/[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u206A-\u206F\u3164\uFEFF\uFFA0]/g, '').replace(/\s+/g, ' ').trim();
}

// An email's text for a one-line preview, without the quoted earlier conversation.
function emailSnippet(body: unknown): string {
  if (typeof body !== 'string' || !body.trim()) return '';
  const text = /<[a-z][\s\S]*>/i.test(body) ? plain(readEmailHtml(body).trimmed) : plain(trimEmailText(body).trimmed);
  // the stream sends a flattened excerpt, one line: cut at the reply header wherever it falls
  // ("On" with a capital and a date after it: "is on its way. On Tue, Dec 22 ... wrote:" is cut at the second)
  const at = text.search(/\s(?:On\s(?=[^]{0,40}?\d)[^]{4,200}?\s[Ww]rote:|-{2,}\s*(?:Original Message|ORIGINAL MESSAGE)|From:\s[^]{1,200}?\sSent:)/);
  return at > 0 ? text.slice(0, at).trim() : text;
}

// &gt;, &amp;, &nbsp;, &#39; and the rest back to characters. The tags are
// already gone, and DOMParser runs no scripts and loads nothing; the result
// is only ever used as text.
function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return new DOMParser().parseFromString(text, 'text/html').documentElement.textContent ?? text;
}

// The tab is in ?tab= and an opened activity in ?pc_<object code>=<record id>,
// so a copied link brings back both. File records open on Preview and other
// records on phones on Properties (lead), unless the link opens an activity
// (then Activity); the default tab is left out.
// The texts' tab is ?tab=sms; links from before with tab=sms_messages still open it.
const tabInUrl = (tab: string) => (tab === 'sms_messages' ? 'sms' : tab);
const tabFromUrl = (tab: string | null) => (tab === 'sms' ? 'sms_messages' : tab) as Tab | null;
function activitySearch(params: URLSearchParams, tab: Tab, open: { code: string; id: string } | null, codes: string[], lead: Tab | null = null): string {
  const next = new URLSearchParams(params);
  if (tab === (lead && !open ? lead : 'activity')) next.delete('tab');
  else next.set('tab', tabInUrl(tab));
  // an automation's open run (?run=) belongs to its Automation tab: left
  // behind, a ?run= with no tab would send phones straight back there
  if (tab !== 'editor' && tab !== 'preview') next.delete('run');
  for (const c of codes) next.delete(c);
  if (open) next.set(open.code, open.id);
  const q = next.toString();
  return q ? `?${q}` : '';
}

export function ActivityStream({ preview, object, id, record, associated, onChanged, onLoaded, onSmsContacts, schema, compose, onCompose, onComposeDirty, canSend, onEmailSigning = null, composeOn = null, callFrom = null, onReply = null, panels = [], bare = false, only, onCounts }: {
  // the Preview tab's content (landing pages, quotes); files show the file
  preview?: ReactNode;
  object: string; id: string; record: CrmRecord; associated: Associated[]; onChanged: () => Promise<void>; schema: ObjectDef;
  compose: Compose | null; onCompose: (o: ComposeObject | null, mode?: 'send') => void; onComposeDirty: (dirty: boolean) => void;
  canSend: boolean; panels?: StreamPanel[];
  // starts a signing link's email in this page's composer (the Signing requests tab's send dialog)
  onEmailSigning?: EmailStarter;
  // the record emails written here are saved on, when it is not this one (a signing request's contact)
  composeOn?: { object: string; id: string } | null;
  // the Calls tab's Call button: the record's numbers called from the CRM, else (phones) its tel: link
  callFrom?: { numbers: string[]; dial: (to: string) => void; href: string | null } | null;
  // starts a reply or forward in the composer; null when the user cannot send
  onReply?: ((to: string[], start: ComposeStart) => void) | null;
  // told which activities are loaded (object:id, newest first), for live updates
  onLoaded?: (keys: string[]) => void;
  // told which contacts the SMS tab can show, for live updates
  onSmsContacts?: (ids: string[]) => void;
  // only the panels and Changes: no activity tabs (custom views)
  bare?: boolean;
  // just these activity tabs, without a strip when there is one: the record tabs
  // inside a custom view (components/ViewRecordTabs.tsx), whose address is not the record's
  only?: ActivityTab[];
  // told how many of each activity the record has
  onCounts?: (counts: Record<string, number>) => void;
}) {
  const { objectByName, toast, me } = useApp();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const liveStamp = useLiveStamp();
  const recordStamp = useLiveStamp('record');
  const activitiesStamp = useLiveStamp('activities');
  const embedded = !!only;
  const associatesWith = objectByName.get(object)?.associates_with ?? [];
  // file records lead with a Preview tab holding the file itself, landing pages
  // and quotes with theirs (preview)
  const previewFirst = object === 'files' || !!preview;
  // phones (a Properties panel is passed in): Properties stays first and is where the page
  // opens, the preview (a quote as the customer sees it, a file) comes right after it
  const propsLead = panels.some((p) => p.key === 'properties');
  // which automations changed this record or have it enrolled (left of Changes)
  const showAutomations = object !== 'automations' && !only;
  const [automationCount, setAutomationCount] = useState(0);
  // companies, deals and others show their contacts' texts (SmsRecordTab)
  const smsOfContacts = !bare && object !== 'contacts' && schema.activity_types.includes('sms_messages') && objectByName.has('sms_messages') && objectByName.has('contacts');
  // "Calls, emails, notes and tasks": what the Activity tab can have here
  const streamWords = (() => {
    const w = ([['calls', 'calls'], ['emails', 'emails'], ['sms_messages', 'texts'], ['notes', 'notes'], ['tasks', 'tasks']] as const)
      .filter(([o]) => schema.activity_types.includes(o) && (o !== 'sms_messages' || (object === 'contacts' && objectByName.has(o)))).map(([, word]) => word);
    const all = w.length > 1 ? `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}` : w[0] ?? 'activities';
    return all[0]!.toUpperCase() + all.slice(1);
  })();
  // a call, email, text, note, task, signing request or submission: an activity on other records, with none of its own
  const isActivity = (ACTIVITY_OBJECTS as readonly string[]).includes(object);
  // a form: its panels with Submissions right after the Form (editor) tab, no Activity tab
  const formSubs: Tab[] = object === 'forms' && objectByName.has('form_submissions') && associatesWith.includes('form_submissions') ? ['form_submissions'] : [];
  const hasActivityTab = (o: ActivityTab) => (o === 'sms_messages' && smsOfContacts) || (objectByName.has(o) && associatesWith.includes(o) && schema.activity_types.includes(o));
  const tabs: Tab[] = only
    ? only.filter(hasActivityTab)
    : bare
    ? [...panels.map((p) => p.key), ...(showAutomations ? ['automations' as const] : []), 'changes']
    : object === 'forms'
    ? [...panels.flatMap((p): Tab[] => (p.key === 'editor' ? [p.key, ...formSubs] : [p.key])), ...(showAutomations ? ['automations' as const] : []), 'changes']
    // automations have no activity (their runs are on the Automation tab), nor do activities themselves
    : [...(previewFirst && !propsLead ? ['preview' as const] : []), ...panels.flatMap((p) => (propsLead && previewFirst && p.key === 'properties' ? [p.key, 'preview' as const] : [p.key])), ...(object === 'automations' || isActivity ? [] : ['activity' as const, ...ACTIVITY_OBJECTS.filter(hasActivityTab)]), ...(object === 'contacts' ? ['page_views' as const] : []), ...(showAutomations ? ['automations' as const] : []), 'changes'];
  const codeOf = (o: string) => objectByName.get(o)?.object_type_id ?? '';
  const codes = ACTIVITY_OBJECTS.map(codeOf).filter(Boolean);
  const opened = ACTIVITY_OBJECTS.map((o) => ({ object: o, id: codeOf(o) ? params.get(codeOf(o)) : null })).find((x) => x.id) as { object: string; id: string } | undefined;
  const tabParam = tabFromUrl(params.get('tab'));
  // a bare stream has no preview tab (its preview is one of the panels): it opens on its first panel
  const lead: Tab | null = only ? tabs[0] ?? null : previewFirst && !bare && !propsLead ? 'preview' : panels[0]?.key ?? (isActivity ? 'changes' : null);
  // a link to an automation run (?run=, from a record's Automations tab) opens on the Automation tab on phones
  const runLink: Tab | null = object === 'automations' && params.has('run') && tabs.includes('editor') ? 'editor' : null;
  const tab: Tab = tabParam && tabs.includes(tabParam) ? tabParam : runLink ?? (lead && (!opened || bare || only || isActivity) ? lead : object === 'forms' ? 'form_submissions' : 'activity');
  const panel = panels.find((p) => p.key === tab);
  const searchFor = (t: Tab, o: string | null, rid?: string) => activitySearch(params, t, o ? { code: codeOf(o), id: rid ?? '' } : null, codes, lead);
  // opening/closing an activity replaces the history entry; tab clicks push one
  // (below) so the back button returns to the tab you came from
  const go = (search: string) => navigate({ search }, { replace: true });
  const textKeys = useRef(new Map<string, string>());
  // the box (StreamSearch) hands its text over once typing pauses, so nothing here waits again
  const [search, setSearch] = useUrlSearch('s', 0);
  const [searchBox, setSearchBox] = useState(0);
  const [kind, setKind] = useState('');
  const [days, setDays] = useState('');
  // the Calls tab's switcher: '' all, 'call' or 'meeting'
  const [callType, setCallType] = useState('');
  // not offered to a role that cannot see a call's Type
  const [hasCallType, setHasCallType] = useState(false);

  // A customer accepting, signing or declining a quote (on the quote's page
  // and on the pages of records associated with it), taken from the quote's
  // responded_* values, or customer_signed_at while it awaits a countersignature.
  const quotes = [
    ...(object === 'quotes' ? [record] : []),
    ...(associated.find((a) => a.object === 'quotes')?.records.map((r) => r.record) ?? [])
  ];
  const quoteEvents = tab !== 'activity' ? [] : quotes.flatMap((q) => {
    const status = String(q.properties.status);
    const at = status === 'pending_countersign' ? q.properties.customer_signed_at : ['accepted', 'rejected'].includes(status) ? q.properties.responded_at : null;
    return typeof at === 'string' ? [{ object: 'quotes', record: q, at, quoteResponse: true }] : [];
  });
  // a contact's website visits (page views grouped by session), Activity tab only
  // (the Page views tab lists them one by one, and its count is the total)
  const [visits, setVisits] = useState<Visit[]>([]);
  const [pageViewTotal, setPageViewTotal] = useState(0);
  useEffect(() => {
    setVisits([]);
    setPageViewTotal(0);
    if (object !== 'contacts' || embedded) return;
    let live = true;
    api<PageViews>('GET', `/v1/objects/contacts/${encodeURIComponent(id)}/page-views?limit=200`)
      .then((r) => { if (live) { setVisits(groupVisits(r.results)); setPageViewTotal(r.total); } })
      .catch(() => undefined);
    return () => { live = false; };
  }, [object, id, recordStamp, embedded]);
  const visitById = new Map(visits.map((v) => [v.id, v]));
  const visitEvents = tab !== 'activity' ? [] : visits.map((v) => ({
    object: 'page_views',
    record: { id: v.id, object_type_id: '', record_status: 'active', properties: { name: v.text } } as CrmRecord,
    at: v.at,
    quoteResponse: false
  }));

  // The record's creation, at the bottom of the Activity tab: when (its
  // created_at), who and how (the history's first created_at row, which the
  // history endpoint returns as the <code>_id row). Records made with history
  // off have no such row and say only when.
  const [creation, setCreation] = useState<{ key: string; row: HistoryRow | null } | null>(null);
  const idProperty = `${record.object_type_id}_id`;
  useEffect(() => {
    if (!record.object_type_id || embedded) return;
    let live = true;
    const key = `${object}/${id}`;
    api<{ results: HistoryRow[] }>('GET', `/v1/objects/${object}/${encodeURIComponent(id)}/history?property=${idProperty}&limit=1`)
      .then((r) => { if (live) setCreation({ key, row: r.results[0] ?? null }); })
      .catch(() => { if (live) setCreation({ key, row: null }); });
    return () => { live = false; };
  }, [object, id, idProperty, record.object_type_id, embedded]);
  const createdAt = typeof record.properties.created_at === 'string' ? record.properties.created_at : creation?.row?.changed_at ?? null;
  const creationNow = creation && creation.key === `${object}/${id}` ? creation : null;
  const createdEvents = tab !== 'activity' || !createdAt || !creationNow ? [] : [{
    object: CREATED_EVENT,
    record,
    at: createdAt,
    quoteResponse: false,
    text: createdSentence(schema.label_singular, creationNow.row)
  }];

  // The calls, emails, notes, tasks and submissions come a page at a time from
  // the server (GET .../activities, api/src/activities.ts), filtered there:
  // the tab's type (or the Activity tab's type filter), the search words and
  // the time. Quote responses and visits are few and stay here.
  // text: the sentence of a Created entry
  type StreamItem = { object: string; record: CrmRecord; at: string; quoteResponse: boolean; text?: string } & EmailExtras;
  // the SMS tab is a conversation (SmsThread), not a list
  const smsTab = tab === 'sms_messages';
  const isStreamTab = !smsTab && (tab === 'activity' || (ACTIVITY_OBJECTS as readonly string[]).includes(tab));
  // the type filter is for the Activity tab; the other tabs are one type already
  const kindFilter = tab === 'activity' ? kind : '';
  // the server's types: this tab's, or the type filter's; none when the filter
  // is quote responses or visits (the counts still come back); off the stream
  // tabs every type, for the tab counts
  const serverTypes = !isStreamTab ? '' : tab !== 'activity' ? tab : kindFilter === 'quotes' || kindFilter === 'page_views' ? 'none' : kindFilter;
  const serverQ = isStreamTab ? search.trim() : '';
  const serverDays = isStreamTab ? days : '';
  const serverCallType = tab === 'calls' && hasCallType ? callType : '';
  const feedKey = `${object}/${id}|${serverTypes}|${serverCallType}|${serverQ}|${serverDays}`;
  const [feed, setFeed] = useState<{ key: string; items: StreamItem[]; next: string | null; loading: boolean; error: string | null }>(
    { key: '', items: [], next: null, loading: true, error: null }
  );
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [threadSizeMap, setThreadSizeMap] = useState<Record<string, number>>({});
  const [loadingMore, setLoadingMore] = useState(false);
  // bumped after this page adds or changes an activity
  const [reloadKey, setReloadKey] = useState(0);
  const changed = useCallback(async () => {
    await onChanged();
    setReloadKey((n) => n + 1);
  }, [onChanged]);
  const sms = useSmsContacts(object, id, smsOfContacts, `${liveStamp}-${reloadKey}`);
  // the newest conversations first, so these are the ones likely to change
  const smsIds = sms.list?.results.filter((c, i) => i < 50 || c.id === params.get('sms_contact')).map((c) => c.id).join(',') ?? '';
  useEffect(() => { onSmsContacts?.(smsIds ? smsIds.split(',') : []); }, [smsIds, onSmsContacts]);
  // how many the feed holds, so a live update reloads as many
  const loaded = useRef({ key: '', n: 0 });
  const fetchActivities = (after: string | null, limit: number) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (serverTypes && serverTypes !== 'none') q.set('types', serverTypes);
    if (serverCallType) q.set('call_type', serverCallType);
    if (serverQ) q.set('q', serverQ);
    if (serverDays) q.set('since', new Date(Date.now() - Number(serverDays) * 86400000).toISOString());
    if (after) q.set('after', after);
    return api<ActivityPageResponse>('GET', `/v1/objects/${object}/${encodeURIComponent(id)}/activities?${q.toString()}`);
  };
  const toItems = (r: ActivityPageResponse): StreamItem[] => (serverTypes === 'none' ? [] : r.results.map((x) => ({ object: x.object, record: x.record, at: x.at, quoteResponse: false, unread: x.unread, from_user_id: x.from_user_id, attachments: x.attachments })));
  useEffect(() => {
    let live = true;
    const same = loaded.current.key === feedKey;
    const limit = same ? Math.min(200, Math.max(STREAM_PAGE, loaded.current.n)) : STREAM_PAGE;
    if (!same) setFeed({ key: feedKey, items: [], next: null, loading: true, error: null });
    fetchActivities(null, limit)
      .then((r) => {
        if (!live) return;
        const items = toItems(r);
        loaded.current = { key: feedKey, n: items.length };
        setFeed({ key: feedKey, items, next: serverTypes === 'none' ? null : r.next, loading: false, error: null });
        setCounts(r.counts);
        setHasCallType(r.call_type_filter);
        setThreadSizeMap(r.thread_sizes);
      })
      .catch((err) => { if (live) setFeed((f) => ({ ...f, key: feedKey, loading: false, error: (err as Error).message })); });
    return () => { live = false; };
    // fetchActivities reads what feedKey is made of
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feedKey, activitiesStamp, reloadKey]);
  async function loadMore() {
    const { key, next } = feed;
    if (!next || loadingMore || key !== feedKey) return;
    setLoadingMore(true);
    try {
      const r = await fetchActivities(next, STREAM_PAGE);
      setFeed((f) => {
        if (f.key !== key) return f;
        const have = new Set(f.items.map((x) => `${x.object}-${x.record.id}`));
        const items = [...f.items, ...toItems(r).filter((x) => !have.has(`${x.object}-${x.record.id}`))];
        loaded.current = { key, n: items.length };
        return { ...f, items, next: r.next };
      });
      setThreadSizeMap((m) => ({ ...m, ...r.thread_sizes }));
    } catch (err) {
      toast((err as Error).message);
    } finally {
      setLoadingMore(false);
    }
  }
  const feedItems = feed.key === feedKey ? feed.items : [];
  const feedLoading = feed.key !== feedKey || feed.loading;
  const loadedKeys = feedItems.map((x) => `${x.object}:${x.record.id}`).join(',');
  useEffect(() => { onLoaded?.(loadedKeys ? loadedKeys.split(',') : []); }, [loadedKeys, onLoaded]);
  // the next page loads as the end of the stream scrolls into view
  const moreRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef(loadMore);
  loadMoreRef.current = loadMore;
  useEffect(() => {
    const el = moreRef.current;
    if (!el || !feed.next || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) void loadMoreRef.current(); }, { rootMargin: '400px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [feed.next, tab, feedLoading]);

  const filtered = !!(search.trim() || kindFilter || days);
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const since = days ? Date.now() - Number(days) * 86400000 : null;
  // quote responses and visits: filtered here, and only down to the oldest
  // activity loaded while more are still to come (so they fall in order)
  const oldestLoaded = feed.next ? feedItems[feedItems.length - 1]?.at ?? null : null;
  const localItems: StreamItem[] = [...quoteEvents, ...visitEvents, ...createdEvents].filter((x: StreamItem) => {
    if (kindFilter && (x.quoteResponse ? 'quotes' : x.object) !== kindFilter) return false;
    if (oldestLoaded && x.at < oldestLoaded) return false;
    if (since !== null && !(x.at && localDate(x.at).getTime() >= since)) return false;
    if (words.length === 0) return true;
    const text = (x.text ?? searchText(x.object, x.record)).toLowerCase();
    return words.every((w) => text.includes(w));
  });
  // how many there are on this tab, whatever the filters (empty states, the filter row)
  const tabTotal = tab === 'activity'
    ? Object.values(counts).reduce((n, c) => n + c, 0) + quoteEvents.length + visitEvents.length + createdEvents.length
    : counts[tab] ?? 0;
  const hasAny = tabTotal > 0;
  const kinds = [
    ...ACTIVITY_OBJECTS.filter((o) => (counts[o] ?? 0) > 0),
    ...(quoteEvents.length ? ['quotes'] : []),
    ...(visitEvents.length ? ['page_views'] : [])
  ];
  const clearFilters = () => { setSearch(''); setSearchBox((n) => n + 1); setKind(''); setDays(''); };

  // An activity opened from a link that is not on the loaded pages: read on
  // its own and pinned above the stream (kept out of the list while pinned).
  // One the role cannot read (an @mention opened it) shows restricted.
  const [pinned, setPinned] = useState<{ key: string; item: StreamItem | null } | null>(null);
  const openedKey = opened ? `${opened.object}-${opened.id}` : null;
  const openedOnTab = !!opened && (tab === 'activity' || tab === opened.object);
  const openedLoaded = !!openedKey && feedItems.some((x) => `${x.object}-${x.record.id}` === openedKey);
  const pinnedNow = pinned && pinned.key === openedKey ? pinned : null;
  useEffect(() => {
    if (!opened || !openedKey || !openedOnTab || feedLoading || openedLoaded || pinned?.key === openedKey) return;
    let live = true;
    const key = openedKey;
    api<CrmRecord>('GET', `/v1/objects/${opened.object}/${encodeURIComponent(opened.id)}`)
      .then((r) => {
        if (!live) return;
        setPinned({ key, item: r.via_mention ? null : { object: opened.object, record: r, at: activityTime(opened.object, r), quoteResponse: false } });
      })
      .catch(() => { if (live) setPinned({ key, item: null }); });
    return () => { live = false; };
    // opened is a new object every render; openedKey stands for it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openedKey, openedOnTab, feedLoading, openedLoaded, pinned?.key]);
  const openedHidden = !!pinnedNow && openedOnTab && !pinnedNow.item;

  const items: StreamItem[] = [...feedItems.filter((x) => !pinnedNow || `${x.object}-${x.record.id}` !== pinnedNow.key), ...localItems]
    .sort((x, y) => y.at.localeCompare(x.at));

  // Email threads: emails sharing thread_id (the id of the thread's first
  // email, which has none of its own). The Emails tab groups them; elsewhere each email
  // says how many its thread has here (the server counts each loaded thread).
  const threadSizes = new Map(Object.entries(threadSizeMap));
  // Clicking an email or a thread goes into it, like the Gmail app: its own
  // screen (EmailScreen) in place of the Emails tab's list, in the URL as an
  // opened activity (?pc_0031=), with its own history entry, so the browser's
  // and the phone's back return to the list. seed: the row that was clicked,
  // shown until this tab's own feed has it (opened from the Activity tab).
  const seed = useRef<StreamItem | null>(null);
  const openedEmail = opened?.object !== 'emails' ? undefined
    : [...feedItems, ...(pinnedNow?.item ? [pinnedNow.item] : []), ...(seed.current ? [seed.current] : [])].find((x) => x.object === 'emails' && x.record.id === opened.id);
  const emailScreen = tab === 'emails' && opened?.object === 'emails' && !openedHidden;
  const stream = useRef<HTMLDivElement>(null);
  const listScroll = useRef(0);
  const openEmail = (item: StreamItem) => {
    seed.current = item;
    listScroll.current = scrollerOf(stream.current).scrollTop;
    navigate({ search: searchFor('emails', 'emails', item.record.id) }, { state: { fromList: true } });
  };
  const closeEmail = () => {
    if ((location.state as { fromList?: boolean } | null)?.fromList) navigate(-1);
    else go(searchFor('emails', null));
  };
  // the screen starts at its top; back, the list is where it was
  const screenShown = useRef(emailScreen);
  useLayoutEffect(() => {
    if (screenShown.current === emailScreen) return;
    screenShown.current = emailScreen;
    scrollerOf(stream.current).scrollTop = emailScreen ? 0 : listScroll.current;
  }, [emailScreen]);
  const threadGroups = (() => {
    if (tab !== 'emails') return [];
    const map = new Map<string, typeof items>();
    for (const x of items) {
      const k = threadOf(x.record);
      map.set(k, [...(map.get(k) ?? []), x]);
    }
    // newest email first, as the stream is
    return [...map.entries()].map(([thread, rows]) => ({ thread, rows, at: rows[0]!.at }));
  })();

  // each call, email, note and task tab has its own button; the box shows on that tab only
  const composeTab = (COMPOSE_OBJECTS as readonly string[]).includes(tab) && record.record_status !== 'archived' ? tab as ComposeObject : null;
  // a reply is written on its email's screen, anything else over the list
  const replying = compose?.start?.reply;
  const composing = composeOn ? !!compose && tab === 'preview' : !!composeTab && compose?.object === composeTab
    && (replying ? emailScreen && !!openedEmail && threadOf(openedEmail.record) === replying.threadId : !emailScreen);
  // the Signing requests tab sends a document for signature from contacts, companies and deals
  const [sendingSignature, setSendingSignature] = useState(false);
  const signingFrom = SIGNING_FROM.find((o) => o === object) ?? null;
  const signButton = tab === 'signing_requests' && signingFrom && record.record_status !== 'archived' && (
    <span className="activity-create">
      <button className="btn small" onClick={() => setSendingSignature(true)}><Plus size={14} /> Send for signature</button>
    </span>
  );
  const createButton = signButton || composeTab && !composing && (
    <span className="activity-create">
      {composeTab === 'emails' && canSend && (
        <button className="btn small" onClick={() => onCompose('emails', 'send')}><Plus size={14} /> Write email</button>
      )}
      {composeTab === 'calls' && callFrom && (callFrom.numbers.length > 1 ? (
        <Menu align="right" trigger={(toggle) => <button className="btn small" onClick={toggle}><Phone size={14} /> Call</button>}>
          {(close) => callFrom.numbers.map((n) => <button key={n} onClick={() => { close(); callFrom.dial(n); }}>Call {displayPhone(n)}</button>)}
        </Menu>
      ) : callFrom.numbers[0] ? (
        <button className="btn small" title={`Call ${displayPhone(callFrom.numbers[0])}`} onClick={() => callFrom.dial(callFrom.numbers[0]!)}><Phone size={14} /> Call</button>
      ) : callFrom.href ? (
        <a className="btn small" href={callFrom.href}><Phone size={14} /> Call</a>
      ) : null)}
      <button className="btn small" onClick={() => onCompose(composeTab)}>
        <Plus size={14} /> {COMPOSE_VERB[composeTab]} {(objectByName.get(composeTab)?.label_singular ?? composeTab).toLowerCase()}
      </button>
    </span>
  );
  // an email is read once it is opened here, in its thread's screen (which
  // says which ones) or in the Activity tab, or on its own page
  const [readHere, setReadHere] = useState<Set<string>>(new Set());
  const isUnread = (x: StreamItem) => !!x.unread && !readHere.has(x.record.id);
  const markRead = useCallback((ids: string[]) => {
    if (!ids.length) return;
    setReadHere((s) => new Set([...s, ...ids]));
    api('POST', '/v1/emails/read', { ids: ids.slice(0, 200) }).catch(() => undefined);
  }, []);
  const readNow = items.find((x) => `emails-${x.record.id}` === openedKey && x.object === 'emails' && isUnread(x))?.record.id;
  useEffect(() => { if (readNow) markRead([readNow]); }, [readNow, markRead]);
  useEffect(() => {
    if (object === 'emails') api('POST', '/v1/emails/read', { ids: [id] }).catch(() => undefined);
  }, [object, id]);

  // who to suggest in To, Cc and Bcc, and which files to offer as attachments
  // every address of a contact is offered; the primary is the one filled in
  const addressesOf = (r: CrmRecord): Recipient[] => {
    const name = displayName(r.properties, r.id) || null;
    return entriesOf(r.properties.email).map((e) => ({ email: e.value.trim().toLowerCase(), name }));
  };
  const pageContact = object === 'contacts' ? addressesOf(record)[0] ?? null : null;
  const recipients = [
    ...(object === 'contacts' ? addressesOf(record) : []),
    ...(associated.find((a) => a.object === 'contacts')?.records.flatMap((r) => addressesOf(r.record)) ?? [])
  ].filter((c, i, all) => all.findIndex((x) => x.email === c.email) === i);
  const attachable: Attachable[] = (associated.find((a) => a.object === 'files')?.records ?? []).map((r) => ({
    id: r.record.id, name: displayName(r.record.properties, r.record.id), size_bytes: typeof r.record.properties.size_bytes === 'number' ? r.record.properties.size_bytes : null
  }));

  const smsCount = smsOfContacts ? sms.list?.results[0]?.texts ?? 0 : counts.sms_messages ?? 0;
  const countsKey = feedLoading || feed.error ? '' : JSON.stringify({ ...counts, sms_messages: smsCount });
  useEffect(() => { if (countsKey) onCounts?.(JSON.parse(countsKey) as Record<string, number>); }, [countsKey, onCounts]);
  const tabCount = (t: Tab) => {
    const p = panels.find((x) => x.key === t);
    if (p) return p.count ?? 0;
    if (t === 'page_views') return pageViewTotal;
    if (t === 'automations') return automationCount;
    // the last texted contact's, whoever the switcher shows
    if (t === 'sms_messages') return smsCount;
    return t === 'preview' || t === 'activity' || t === 'changes' ? 0 : counts[t] ?? 0;
  };

  // comments on each loaded activity, for the count on collapsed entries
  const [commentCounts, setCommentCounts] = useState<Record<string, number>>({});
  const activityIds = (() => {
    const byObject = new Map<string, string[]>();
    for (const x of [...feedItems, ...(pinnedNow?.item ? [pinnedNow.item] : [])]) {
      if (!COMMENT_TARGETS.includes(x.object)) continue;
      byObject.set(x.object, [...(byObject.get(x.object) ?? []), x.record.id]);
    }
    return [...byObject].map(([o, ids]) => `${o}:${ids.join(',')}`).join('|');
  })();
  useEffect(() => {
    let cancelled = false;
    const next: Record<string, number> = {};
    Promise.all(activityIds.split('|').filter(Boolean).map(async (part) => {
      const [o, list] = part.split(':') as [string, string];
      const ids = list.split(',').filter(Boolean);
      for (let i = 0; i < ids.length; i += 100) {
        const r = await api<{ counts: Record<string, number> }>('POST', '/v1/comments/counts', { object: o, ids: ids.slice(i, i + 100) });
        for (const [rid, n] of Object.entries(r.counts)) next[`${o}-${rid}`] = n;
      }
    }))
      .then(() => { if (!cancelled) setCommentCounts(next); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [activityIds, activitiesStamp]);

  // a link to an activity scrolls to it once it has loaded
  const scrolledTo = useRef<string | null>(null);
  const openedListed = items.some((x) => !x.quoteResponse && `${x.object}-${x.record.id}` === openedKey);
  useEffect(() => {
    // (an email's screen scrolls by itself)
    if (!openedKey || !openedListed || emailScreen || scrolledTo.current === openedKey) return;
    scrolledTo.current = openedKey;
    document.getElementById(`activity-${openedKey}`)?.scrollIntoView({ block: 'center' });
  }, [openedKey, openedListed, emailScreen]);

  // the tab strip scrolls sideways on narrow screens: keep the open tab in view
  // (a Call, Email, Note or Task button can open one that is off to the right)
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = tabsRef.current;
    const active = bar?.querySelector<HTMLElement>('.tab.active');
    if (!bar || !active || bar.scrollWidth <= bar.clientWidth) return;
    const b = bar.getBoundingClientRect();
    const a = active.getBoundingClientRect();
    if (a.left < b.left) bar.scrollBy({ left: a.left - b.left - 16 });
    else if (a.right > b.right) bar.scrollBy({ left: a.right - b.right + 16 });
  }, [tab]);
  // tabs cut off at either end: that side fades, and a chevron on it scrolls
  // the strip, so tabs past the edge (Changes, last) are seen to be there
  const [cut, setCut] = useState<{ left: boolean; right: boolean }>({ left: false, right: false });
  const measureTabs = useCallback(() => {
    const bar = tabsRef.current;
    if (!bar) return;
    const left = bar.scrollLeft > 1;
    const right = bar.scrollLeft + bar.clientWidth < bar.scrollWidth - 1;
    setCut((c) => (c.left === left && c.right === right ? c : { left, right }));
  }, []);
  // after every render too: tabs come and go and their counts change their width
  useEffect(() => { measureTabs(); });
  useEffect(() => {
    const bar = tabsRef.current;
    if (!bar) return;
    const measure = measureTabs;
    bar.addEventListener('scroll', measure, { passive: true });
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    ro?.observe(bar);
    return () => {
      bar.removeEventListener('scroll', measure);
      ro?.disconnect();
    };
  }, [measureTabs]);
  const scrollTabs = (dir: 1 | -1) => {
    const bar = tabsRef.current;
    if (bar) bar.scrollBy({ left: dir * Math.max(120, bar.clientWidth * 0.6), behavior: 'smooth' });
  };

  // One click completes a task in the stream (or, ticked already, opens it
  // again as Not started): the same PATCH its Status property makes. The
  // toast's Undo puts back the status it had before (In progress stays so).
  const [completing, setCompleting] = useState<string | null>(null);
  async function completeTask(taskId: string, complete: boolean, previous?: unknown) {
    setCompleting(taskId);
    try {
      const s = await getSchema('tasks');
      const status = s.properties.find((x) => x.api_name === 'status');
      const value = complete ? 'completed' : 'not_started';
      const url = `/v1/objects/tasks/${encodeURIComponent(taskId)}`;
      await api('PATCH', url, { properties: { status: status ? fromInput(status, value) : value } });
      const undo = async () => {
        try {
          await api('PATCH', url, { properties: { status: previous ?? null } });
          toast('Undone');
          await changed();
        } catch (err) {
          await alertDialog((err as Error).message, { title: 'Could not change the task' });
        }
      };
      toast(complete ? 'Task completed' : 'Task opened again', { action: { label: 'Undo', run: () => void undo() } });
      await changed();
    } catch (err) {
      await alertDialog((err as Error).message, { title: 'Could not change the task' });
    } finally {
      setCompleting(null);
    }
  }

  // a copied link opens the activity in its own tab, whichever tab it was copied from
  // a text opens in the Activity tab: the SMS tab starts at the newest texts, which may not reach it
  async function copyLink(o: string, rid: string) {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${embedded ? `/objects/${object}/${id}` : window.location.pathname}${searchFor(o === 'sms_messages' ? 'activity' : o as Tab, o, rid)}`);
      toast('Link copied');
    } catch {
      toast('Could not copy the link');
    }
  }

  // what an open thread's email cards need from the stream
  const threadCards: ThreadCardProps = {
    page: { object, id },
    openedId: opened?.object === 'emails' ? opened.id : null,
    onChanged: changed,
    onCopyLink: (rid) => void copyLink('emails', rid)
  };

  // texts in a row are one conversation, drawn as on the SMS tab. One opened
  // from a copied link stays an entry of its own, with its comments
  // A conversation keeps its key while texts are added at either end (new ones,
  // older ones loaded): drawn anew, an open picture would close and a voice
  // note stop.
  const keysTaken = new Set<string>();
  const textsKey = (texts: StreamItem[]) => {
    const known = texts.map((x) => textKeys.current.get(x.record.id)).find((k) => k && !keysTaken.has(k));
    const key = known ?? `texts-${texts[0]!.record.id}`;
    keysTaken.add(key);
    texts.forEach((x) => textKeys.current.set(x.record.id, key));
    return key;
  };
  const renderTexts = (texts: StreamItem[]) => {
    const Icon = objectIcon('sms_messages');
    const showText = (rid: string, smsTop: boolean) => navigate({ search: searchFor('sms_messages', 'sms_messages', rid) }, { state: { smsTop } });
    // An older conversation opens the SMS tab where it starts. The newest one
    // opens it at its end, or at the text clicked.
    const newest = !search && items.find((x) => x.object === 'sms_messages')?.record.id === texts[0]!.record.id;
    const openStart = async () => {
      let first = texts[texts.length - 1]!;
      // the last of what is loaded: the conversation may go on in what is not
      let next = feedItems.at(-1) === first ? feed.next : null;
      try {
        for (let pages = 0; next && pages < 10; pages++) {
          const r = await fetchActivities(next, 100);
          const older = toItems(r);
          const end = older.findIndex((x) => x.object !== 'sms_messages' || localDate(x.at).toDateString() !== localDate(first.at).toDateString());
          first = older[(end < 0 ? older.length : end) - 1] ?? first;
          next = end < 0 ? r.next : null;
        }
      } catch { /* the first one loaded, then */ }
      showText(first.record.id, true);
    };
    const openAt = (rid?: string) => {
      if (!newest) void openStart();
      else if (rid) showText(rid, false);
      else navigate({ search: searchFor('sms_messages', null) });
    };
    return (
      <div key={textsKey(texts)} className="activity-item sms-group" onClick={() => { if (!window.getSelection()?.toString()) openAt(); }}>
        <span className="activity-icon"><Icon size={15} strokeWidth={1.75} /></span>
        <div className="activity-body">
          <div className="activity-head">
            <button type="button" className="activity-toggle" onClick={(e) => { e.stopPropagation(); openAt(); }}><strong>{texts.length > 1 ? `${conversationName(texts)} conversation` : smsTitle(texts[0]!.record.properties)}</strong></button>
            <span className="activity-kind push-right">{texts.length > 1 ? `${texts.length} ${conversationName(texts) === 'Text' ? 'texts' : 'messages'}` : messageWord(channelOf(texts[0]!.record.properties.channel))}</span>
            <time className="ledger-time" dateTime={texts[0]!.at}>{timeOf(texts[0]!.at)}</time>
          </div>
          <SmsConversation texts={texts} contactName={displayName(record.properties, id)} timeOf={timeOf} onOpen={openAt} onOpenStart={() => void openStart()} />
        </div>
      </div>
    );
  };

  const renderItem = (item: StreamItem) => {
    const { object: o, record: r, at, quoteResponse, text } = item;
    const visit = o === 'page_views' ? visitById.get(r.id) : undefined;
    if (visit) return <VisitItem key={visit.id} visit={visit} />;
    if (o === CREATED_EVENT) {
      const PageIcon = objectIcon(object);
      return (
        <div key="created" className="activity-item created-item">
          <span className="activity-icon"><PageIcon size={15} strokeWidth={1.75} /></span>
          <div className="activity-body">
            <div className="activity-head">
              <strong>Created</strong>
              <span className="activity-kind push-right">{schema.label_singular}</span>
              <time className="ledger-time" dateTime={at}>{timeOf(at)}</time>
            </div>
            <div className="activity-text">{text}</div>
          </div>
        </div>
      );
    }
    const Icon = objectIcon(o);
    const p = r.properties;
    if (o === 'signing_requests') {
      const status = Array.isArray(p.status) ? String(p.status[0] ?? '') : String(p.status ?? '');
      const ended = typeof p.completed_at === 'string' ? `Completed ${timeOf(p.completed_at)}`
        : typeof p.ended_at === 'string' ? `Ended ${timeOf(p.ended_at)}` : null;
      return (
        <Link key={`signing_requests-${r.id}`} id={`activity-signing_requests-${r.id}`} to={`/objects/signing_requests/${r.id}`} className="activity-item">
          <span className={`activity-icon${status === 'completed' ? ' good' : status === 'declined' || status === 'voided' || status === 'expired' ? ' bad' : ''}`}><Icon size={15} strokeWidth={1.75} /></span>
          <div className="activity-body">
            <div className="activity-head">
              <strong>{recordName(r)}</strong>
              <span className="push-right"><SigningStatusPill status={status} /></span>
              <time className="ledger-time" dateTime={at}>{timeOf(at)}</time>
            </div>
            <div className="activity-text">{typeof p.sent_at === 'string' ? 'Sent for signature' : 'Not sent yet'}{ended ? `. ${ended}` : ''}</div>
            {(status === 'declined' || status === 'voided') && p.decline_reason ? <div className="small muted">Reason: {String(p.decline_reason)}</div> : null}
          </div>
        </Link>
      );
    }
    if (quoteResponse) {
      const pending = p.status === 'pending_countersign';
      const accepted = pending || p.status === 'accepted';
      const verb = pending ? 'signed' : accepted ? 'accepted' : 'declined';
      const amount = p.amount === null || p.amount === undefined || p.amount === '' ? null
        : Number(p.amount).toLocaleString(undefined, { style: 'currency', currency: typeof p.currency === 'string' && p.currency ? p.currency : 'USD' });
      return (
        <Link key={`quote-response-${r.id}`} to={`/objects/quotes/${r.id}`} className="activity-item">
          <span className={`activity-icon${accepted ? ' good' : ' bad'}`}><Icon size={15} strokeWidth={1.75} /></span>
          <div className="activity-body">
            <div className="activity-head">
              <strong>Quote {verb}</strong>
              {amount && <span className={accepted ? 'money push-right' : 'num push-right muted'}>{amount}</span>}
              <time className="ledger-time" dateTime={at}>{timeOf(at)}</time>
            </div>
            <div className="activity-text">
              {recordName(r)} {verb} by {String(p.responder_name ?? 'the customer')}
              {p.responder_email ? ` (${String(p.responder_email)})` : ''}
            </div>
            {pending ? <div className="small muted">Awaiting countersignature</div> : null}
            {!pending && accepted && p.countersigner_name ? <div className="small muted">Countersigned by {String(p.countersigner_name)}</div> : null}
            {!accepted && p.decline_reason ? <div className="small muted">Reason: {String(p.decline_reason)}</div> : null}
          </div>
        </Link>
      );
    }
    const title = o === 'emails' ? (p.subject as string) || 'Email' : o === 'sms_messages' ? smsTitle(p) : o === 'notes' ? 'Note' : displayName(p, r.id);
    const body = o === 'emails' ? emailSnippet(p.body) : o === 'sms_messages' ? smsText(p) : plain(p.body) || (o === 'calls' ? plain(p.ai_summary) : '');
    const key = `${o}-${r.id}`;
    const open = openedKey === key;
    // an email opens on its own screen, whichever tab it was clicked on
    const toggle = () => (o === 'emails' && !open && tabs.includes('emails') ? openEmail(item) : go(open ? searchFor(tab, null) : searchFor(tab, o, r.id)));
    if (o === 'emails' && tab === 'emails' && !open) {
      const from = fromOf(r);
      return (
        <EmailRow key={key} id={`activity-${key}`} avatar={from} userId={item.from_user_id} from={from} subject={title} snippet={body}
          direction={p.direction} at={at} unread={isUnread(item)} attachments={item.attachments} comments={commentCounts[key] ?? 0} tracked={p} onOpen={toggle}>
          {EMAIL_SEND_STATES.includes(String(p.status)) && <EmailSendState emailId={r.id} status={String(p.status)} scheduledAt={p.scheduled_at as string | null} onChanged={changed} />}
        </EmailRow>
      );
    }
    return (
      // collapsed, the whole entry opens it (unless text is being selected); open, only the head closes it
      <div key={key} id={`activity-${key}`} className={`activity-item${open ? ' open' : ''}`}
        onClick={open ? undefined : () => { if (!window.getSelection()?.toString()) toggle(); }}>
        <span className="activity-icon"><Icon size={15} strokeWidth={1.75} /></span>
        <div className="activity-body">
          <div className="activity-head">
            {o === 'tasks' && record.record_status !== 'archived' && (() => {
              const done = p.status === 'completed' || (Array.isArray(p.status) && p.status[0] === 'completed');
              return (
                <button type="button" className={`task-check${done ? ' done' : ''}`} aria-pressed={done}
                  aria-label={done ? `Mark ${title} not done` : `Complete ${title}`} title={done ? 'Mark not done' : 'Complete'}
                  disabled={completing === r.id}
                  onClick={(e) => { e.stopPropagation(); void completeTask(r.id, !done, p.status); }}>
                  <Check size={12} strokeWidth={2.5} aria-hidden />
                </button>
              );
            })()}
            <button className="activity-toggle" aria-expanded={open} onClick={(e) => { e.stopPropagation(); toggle(); }}>
              <ChevronRight size={14} className="activity-chevron" aria-hidden="true" />
              <strong>{title}</strong>
              {(commentCounts[key] ?? 0) > 0 && (
                <span className="activity-comment-count" title={`${commentCounts[key]} comment${commentCounts[key] === 1 ? '' : 's'}`}>
                  <MessageSquare size={13} strokeWidth={1.75} aria-hidden /> {commentCounts[key]}
                </span>
              )}
            </button>
            {(o === 'emails' || o === 'sms_messages') && <EmailDirection value={p.direction} />}
            {open ? (
              <span className="activity-actions push-right">
                {o === 'emails' && p.logged_via === 'autolog' && (threadSizes.get(threadOf(r)) ?? 0) <= 1 && <ThreadIgnoreButton threadId={threadOf(r)} onArchived={() => void changed()} />}
                <button className="btn small" onClick={() => copyLink(o, r.id)} aria-label="Copy link" title="Copy link"><Link2 size={14} /><span className="btn-label"> Copy link</span></button>
                <Link className="btn small" to={`/objects/${o}/${r.id}`} aria-label={`Open ${(objectByName.get(o)?.label_singular ?? o).toLowerCase()}`} title={`Open ${(objectByName.get(o)?.label_singular ?? o).toLowerCase()}`}>
                  <ArrowRight size={14} />
                </Link>
              </span>
            ) : (
              <span className="activity-kind push-right">
                {o === 'emails' && (threadSizes.get(threadOf(r)) ?? 0) > 1 && (
                  <button type="button" className="email-thread-tag" title="Show the whole thread"
                    onClick={(e) => { e.stopPropagation(); toggle(); }}>
                    <Mails size={12} strokeWidth={1.75} aria-hidden /> Thread ({threadSizes.get(threadOf(r))})
                  </button>
                )}
                {/* emails: dropped on phones, where the envelope icon and the direction already say it */}
                <span className={o === 'emails' ? 'kind-email' : undefined}>{objectByName.get(o)?.label_singular}</span>
              </span>
            )}
            {at && <time className="ledger-time" dateTime={at}>{open ? when(at) : timeOf(at)}</time>}
          </div>
          {open ? (
            <ActivityExpanded object={o} id={r.id} initial={r} page={{ object, id }} onPageAssociationChanged={changed}
              onCommentCount={(n) => setCommentCounts((m) => ({ ...m, [key]: n }))} highlightComment={params.get('comment')} />
          ) : (
            <>
              {o === 'tasks' && p.status ? <div className="activity-status"><StatusPill tone={TASK_TONES[String(p.status)] ?? 'off'}>{String(p.status).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())}</StatusPill></div> : null}
              {o === 'emails' && EMAIL_SEND_STATES.includes(String(p.status)) && <EmailSendState emailId={r.id} status={String(p.status)} scheduledAt={p.scheduled_at as string | null} onChanged={changed} />}
              {o === 'calls' && CALL_TONES[String(firstOf(p.call_outcome))] && (
                <div className="activity-status"><StatusPill tone={CALL_TONES[String(firstOf(p.call_outcome))]!}>{CALL_WORDS[String(firstOf(p.call_outcome))]}</StatusPill></div>
              )}
              {body && <div className="activity-text"><MentionText text={body.length > 400 ? `${body.slice(0, 400)}…` : body} /></div>}
              {o === 'sms_messages' && firstOf(p.status) === 'failed' && (
                <div className="activity-status"><StatusPill tone="failed">Not delivered</StatusPill>{p.error ? <span className="small muted"> {String(p.error)}</span> : null}</div>
              )}
              {o === 'form_submissions' && <Answers record={r} limit={6} />}
              {o === 'emails' && <EmailTracking p={p} />}
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <div ref={stream} className={`activity${smsTab ? ' sms-tab' : ''}${emailScreen ? ' email-open' : ''}`}>
      {(!only || tabs.length > 1) && <div className={`tabs-scroll${cut.left ? ' cut-left' : ''}${cut.right ? ' cut-right' : ''}`}>
        <div className="tabs" ref={tabsRef}>
          {tabs.map((t) => (
            <div key={t} className={`tab${tab === t ? ' active' : ''}`}>
              <button onClick={() => {
                // out of an email's screen: its own tab goes back to the list, another tab does not keep it open
                if (emailScreen && t === tab) closeEmail();
                else if (t !== tab) navigate({ search: emailScreen ? searchFor(t, null) : searchFor(t, opened?.object ?? null, opened?.id) });
              }}>
                {panels.find((p) => p.key === t)?.label ?? (t === 'preview' ? (object === 'automations' ? 'Automation' : object === 'signing_flows' ? 'Signing flow' : 'Preview') : t === 'activity' ? 'Activity' : t === 'page_views' ? 'Page views' : t === 'automations' ? 'Automations' : t === 'changes' ? 'Changes' : object === 'forms' && t === 'form_submissions' ? 'Submissions' : t === 'sms_messages' && me.message_channels?.some((c) => c !== 'sms') ? 'Messages' : ACTIVITY_TAB_LABELS[t] ?? objectByName.get(t)?.label_plural)}
                {tabCount(t) > 0 && <span className="tab-count">{tabCount(t)}</span>}
              </button>
            </div>
          ))}
        </div>
        {/* mouse users' way to the hidden tabs; the keyboard reaches them with Tab, touch by swiping */}
        {cut.left && <button type="button" className="tabs-more left" tabIndex={-1} aria-hidden onClick={() => scrollTabs(-1)}><ChevronLeft size={16} /></button>}
        {cut.right && <button type="button" className="tabs-more right" tabIndex={-1} aria-hidden onClick={() => scrollTabs(1)}><ChevronRight size={16} /></button>}
      </div>}
      {/* kept (hidden) on the other tabs, so a draft survives a look around */}
      {compose && record.record_status !== 'archived' && (compose.mode === 'send' ? (
        <EmailComposer key={compose.start ? `send-${compose.key}` : 'send'} hidden={!composing} page={composeOn ?? { object, id }} pageLabel={(composeOn && objectByName.get(composeOn.object)?.label_singular) || schema.label_singular} focusKey={compose.key} onDirty={onComposeDirty}
          recipients={recipients} prefill={compose.to ?? (pageContact ? [pageContact.email] : [])} start={compose.start} attachable={attachable}
          onSent={async () => { onCompose(null); await changed(); }} onCancel={() => onCompose(null)} />
      ) : (
        <ActivityComposer key={compose.object} hidden={!composing} object={compose.object} page={{ object, id }} pageLabel={schema.label_singular} focusKey={compose.key} onDirty={onComposeDirty}
          onSaved={async () => { onCompose(null); await changed(); }} onCancel={() => onCompose(null)} />
      ))}
      {showAutomations && <RecordAutomationCount object={object} id={id} onCount={setAutomationCount} />}
      {openedHidden && opened && !smsTab && tab !== 'changes' && tab !== 'automations' && tab !== 'page_views' && tab !== 'preview' && !panel && (
        <MentionedActivity object={opened.object} id={opened.id} highlight={params.get('comment')} quiet pinned />
      )}
      {panel ? (
        <div className="stream-panel">{panel.content}</div>
      ) : tab === 'preview' ? (
        preview ?? <FileViewer fileId={id} />
      ) : smsTab && smsOfContacts ? (
        <SmsRecordTab key={`${object}/${id}`} object={object} id={id} label={schema.label_singular.toLowerCase()} archived={record.record_status === 'archived'}
          list={sms.list} error={sms.error} onSent={() => setReloadKey((n) => n + 1)} onChanged={changed} />
      ) : smsTab ? (
        <SmsThread key={id} contactId={id} contactName={displayName(record.properties, id)} archived={record.record_status === 'archived'}
          highlight={opened?.object === 'sms_messages' ? opened.id : null} highlightTop={!!(location.state as { smsTop?: boolean } | null)?.smsTop} onSent={() => setReloadKey((n) => n + 1)} />
      ) : tab === 'page_views' ? (
        <PageViewsCard contactId={id} bare />
      ) : tab === 'automations' ? (
        <RecordAutomations object={object} id={id} />
      ) : tab === 'changes' ? (
        <>
          <ChangeHistory object={object} id={id} schema={schema} />
          <RecordAccessLog object={object} id={id} />
        </>
      ) : emailScreen ? (
        openedEmail ? (
          <EmailScreen key={threadOf(openedEmail.record)} threadId={threadOf(openedEmail.record)} opened={openedEmail} loaded={feedItems.filter((x) => x.object === 'emails' && threadOf(x.record) === threadOf(openedEmail.record))}
            refresh={`${activitiesStamp}-${reloadKey}`} onBack={closeEmail} onRead={markRead} cards={threadCards} highlightComment={params.get('comment')}
            onComments={(ids, n) => setCommentCounts((m) => ({ ...m, ...Object.fromEntries(ids.map((x, i) => [`emails-${x}`, i === 0 ? n : 0])) }))} onReply={composing ? null : onReply} />
        ) : (
          <div className="email-screen">
            <div className="email-screen-bar"><button type="button" className="email-screen-back" onClick={closeEmail} aria-label="Back to emails" title="Back to emails"><ChevronLeft size={20} /></button></div>
            <Loading />
          </div>
        )
      ) : (
        <div className="timeline">
          {!hasAny && createButton && <div className="field-row history-filters">{createButton}</div>}
          {hasAny && (
            <div className="field-row history-filters">
              {tab === 'calls' && hasCallType && (
                <div className="segmented" role="group" aria-label="Calls or meetings">
                  {[['', 'All'], ['call', 'Calls'], ['meeting', 'Meetings']].map(([v, label]) => (
                    <button key={v} type="button" aria-pressed={callType === v} onClick={() => setCallType(v!)}>{label}</button>
                  ))}
                </div>
              )}
              <StreamSearch key={searchBox} value={search} onSearch={setSearch} />
              {tab === 'activity' && kinds.length > 1 && (
                <Select value={kind} onChange={(v) => setKind(v)} aria-label="Type">
                  <option value="">Every type</option>
                  {kinds.map((k) => <option key={k} value={k}>{k === 'quotes' ? 'Quote responses' : k === 'page_views' ? 'Page views' : objectByName.get(k)?.label_plural ?? k}</option>)}
                </Select>
              )}
              <Select value={days} onChange={(v) => setDays(v)} aria-label="Time">
                <option value="">Any time</option>
                <option value="7">Last 7 days</option>
                <option value="30">Last 30 days</option>
                <option value="90">Last 90 days</option>
                <option value="365">Last 12 months</option>
              </Select>
              {filtered && <button className="btn small" onClick={clearFilters}>Clear</button>}
              {createButton}
            </div>
          )}
          {pinnedNow?.item && openedOnTab && renderItem(pinnedNow.item)}
          {feed.error && feed.key === feedKey && <div className="error">{feed.error}</div>}
          {feedLoading && items.length === 0 && !feed.error && <Loading />}
          {!feedLoading && items.length === 0 && filtered && hasAny && (
            <EmptyState icon={<Inbox size={18} />} title="Nothing matches these filters" action={<button className="btn small" onClick={clearFilters}>Clear filters</button>}>
              Try other words, another type or a longer time.
            </EmptyState>
          )}
          {!feedLoading && items.length === 0 && !filtered && serverCallType && hasAny && !openedHidden && !pinnedNow?.item && !feed.error && (
            <EmptyState icon={<Inbox size={18} />} title={serverCallType === 'meeting' ? 'No meetings yet' : 'No calls yet'}>
              {`${serverCallType === 'meeting' ? 'Meetings' : 'Calls'} associated with this ${schema.label_singular.toLowerCase()} show here.`}
            </EmptyState>
          )}
          {/* under a pinned activity the big empty state would contradict it */}
          {!feedLoading && !hasAny && openedHidden && (
            <p className="stream-none-else">
              {tab === 'activity'
                ? `No other activity on this ${schema.label_singular.toLowerCase()} that you can see.`
                : `No other ${(objectByName.get(tab)?.label_plural ?? '').toLowerCase()} on this ${schema.label_singular.toLowerCase()} that you can see.`}
            </p>
          )}
          {!feedLoading && !hasAny && !openedHidden && !feed.error && (
            <EmptyState icon={<Inbox size={18} />} title={tab === 'activity' ? 'No activity yet' : `No ${(objectByName.get(tab)?.label_plural ?? '').toLowerCase()} yet`}>
              {tab === 'activity'
                ? `${streamWords} associated with this ${schema.label_singular.toLowerCase()} show here, newest first.`
                : tab === 'signing_requests' && signingFrom
                  ? `Documents sent for signature from this ${schema.label_singular.toLowerCase()} show here. Use Send for signature to send one.`
                  : `${objectByName.get(tab)?.label_plural} associated with this ${schema.label_singular.toLowerCase()} show here.`}
            </EmptyState>
          )}
          {/* the Emails tab is an inbox like Gmail's: no day headings, each row says its day */}
          {tab === 'emails' ? items.length > 0 && (
            <div className="mail-list">
              {threadGroups.map((g) => (g.rows.length === 1 && (threadSizes.get(g.thread) ?? 0) <= 1
                ? renderItem(g.rows[0]!)
                : <EmailThreadRow key={`thread-${g.thread}`} threadId={g.thread} rows={g.rows.map((x) => ({ ...x, unread: isUnread(x) }))} myId={me?.user?.id ?? null}
                    comments={g.rows.reduce((n, x) => n + (commentCounts[`emails-${x.record.id}`] ?? 0), 0)}
                    onOpen={() => openEmail(g.rows[0]!)} onChanged={changed} />))}
            </div>
          ) : byDay(items, (x) => x.at).map(({ day, rows }) => (
            <LedgerDay key={day} day={day}>
              {object === 'contacts' ? withConversations(rows, (x) => x.object === 'sms_messages' && openedKey !== `sms_messages-${x.record.id}`)
                .map((x) => (Array.isArray(x) ? renderTexts(x) : renderItem(x))) : rows.map(renderItem)}
            </LedgerDay>
          ))}
          {/* the next page loads when this comes near the screen; the button is for keyboards and old browsers */}
          {feed.next && !feedLoading && (
            <div ref={moreRef} className="stream-more">
              {loadingMore ? <Loading /> : <button className="btn small" onClick={() => void loadMore()}>Show older activity</button>}
            </div>
          )}
        </div>
      )}
      {sendingSignature && signingFrom && (
        <SendSignatureModal object={signingFrom} record={record} onEmail={onEmailSigning} onClose={() => setSendingSignature(false)} onSent={() => void changed()} />
      )}
    </div>
  );
}

// The stream's search box. It keeps what is being typed to itself and hands it
// over when typing pauses (or the box is left), so a key does not redraw the stream.
function StreamSearch({ value, onSearch }: { value: string; onSearch: (text: string) => void }) {
  const [text, setText] = useState(value);
  const handed = useRef(value);
  const hand = useCallback((next: string) => {
    if (next === handed.current) return;
    handed.current = next;
    onSearch(next);
  }, [onSearch]);
  useEffect(() => {
    const t = window.setTimeout(() => hand(text), 300);
    return () => window.clearTimeout(t);
  }, [text, hand]);
  // changed from outside (the back button)
  useEffect(() => {
    if (value === handed.current) return;
    handed.current = value;
    setText(value);
  }, [value]);
  return (
    <input type="search" className="activity-search" placeholder="Search…" value={text} aria-label="Search activity"
      onChange={(e) => setText(e.target.value)} onBlur={() => hand(text)} />
  );
}

// The element that scrolls around el: the record page's middle column, or on phones the page.
function scrollerOf(el: HTMLElement | null): Element {
  for (let n = el?.parentElement ?? null; n; n = n.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(n).overflowY)) return n;
  }
  return document.scrollingElement ?? document.documentElement;
}

// Items in their order, with each run of the ones that belong together as a list
function withConversations<T>(rows: T[], belongs: (row: T) => boolean): (T | T[])[] {
  const out: (T | T[])[] = [];
  for (const row of rows) {
    const last = out[out.length - 1];
    if (!belongs(row)) out.push(row);
    else if (Array.isArray(last)) last.push(row);
    else out.push([row]);
  }
  return out;
}

// The thread an email belongs to: its thread_id, or itself when it started one.
function threadOf(r: CrmRecord): string {
  const t = r.properties.thread_id;
  return typeof t === 'string' && t ? t : r.id;
}

const stripReplyPrefix = (s: string) => s.replace(/^\s*((re|fw|fwd|aw|sv|tr)\s*:\s*)+/i, '').trim();
// Incoming (green, arrow in) or outgoing (blue, arrow out), so an email's
// direction shows at a glance next to its subject.
function EmailDirection({ value }: { value: unknown }) {
  const d = Array.isArray(value) ? value[0] : value;
  if (d !== 'inbound' && d !== 'outbound') return null;
  const Arrow = d === 'inbound' ? ArrowDownLeft : ArrowUpRight;
  return (
    <span className={`email-direction ${d}`} title={d === 'inbound' ? 'Incoming' : 'Outgoing'}>
      <Arrow size={12} strokeWidth={2} aria-hidden /> <span className="email-direction-text">{d === 'inbound' ? 'Incoming' : 'Outgoing'}</span>
    </span>
  );
}

// who an email is from, by name when it has one (one logged by hand has no sender)
const fromOf = (r: CrmRecord) => {
  const from = parseAddresses(r.properties.from_address)[0];
  return from ? personLabel(from) : 'Logged email';
};

// When an email came, like Gmail's list: the time today, the day this year
// ("Dec 17"), else the whole date ("12/17/25").
const mailTime = (iso: string) => {
  const d = localDate(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return timeOf(iso) || 'Today';
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return d.toLocaleDateString(undefined, { dateStyle: 'short' });
};

// One closed email or thread on the Emails tab, like a row of the Gmail app's
// inbox: avatar, then sender, subject and text on a line each, the time and a
// dot (and bold) while unread, and chips for the attachments. The whole row
// opens it. children: tags and states under the text.
function EmailRow({ id, avatar, userId, from, count, subject, snippet, direction, at, unread, attachments = [], comments, tracked, onOpen, children }: {
  id: string; avatar: string; userId?: string; from: ReactNode; count?: number; subject: string; snippet: string; direction: unknown; at: string;
  unread: boolean; attachments?: string[]; comments: number; onOpen: () => void; children?: ReactNode;
  // the sent email whose opens and clicks show at the bottom right
  tracked?: Record<string, unknown>;
}) {
  return (
    <div id={id} className={`mail-row${unread ? ' unread' : ''}`} onClick={() => { if (!window.getSelection()?.toString()) onOpen(); }}>
      <EmailAvatar label={avatar} userId={userId} />
      <div className="mail-row-body">
        <button type="button" className="mail-row-main" aria-expanded={false} onClick={(e) => { e.stopPropagation(); onOpen(); }}>
          <span className="mail-row-top">
            <span className="mail-row-from">{from}</span>
            {count !== undefined && <span className="mail-row-count" title={`${count} emails in this thread`}>{count}</span>}
            <span className="mail-row-side">
              <EmailDirection value={direction} />
              {at && <time dateTime={at} title={when(at)}>{mailTime(at)}</time>}
              {unread && <span className="mail-row-dot" role="img" aria-label="Unread" title="Unread" />}
            </span>
          </span>
          <span className="mail-row-subject">{subject}</span>
          <span className="mail-row-line">
            <span className="mail-row-snippet">{snippet || 'No body'}</span>
            {comments > 0 && (
              <span className="activity-comment-count" title={`${comments} comment${comments === 1 ? '' : 's'}`}>
                <MessageSquare size={13} strokeWidth={1.75} aria-hidden /> {comments}
              </span>
            )}
            {/* phones: the tag sits here, where Gmail has its star, so the names keep their room */}
            <span className="mail-row-tag"><EmailDirection value={direction} /></span>
            {tracked && <EmailTracking p={tracked} />}
          </span>
        </button>
        {attachments.length > 0 && (
          <div className="mail-row-files">
            {attachments.slice(0, 2).map((name, i) => (
              <span key={i} className="mail-row-file" title={name}><Paperclip size={12} strokeWidth={1.75} aria-hidden /><span>{name}</span></span>
            ))}
            {attachments.length > 2 && <span className="mail-row-file" title={attachments.slice(2).join(', ')}>+{attachments.length - 2}</span>}
          </div>
        )}
        <div className="mail-row-extra">{children}</div>
      </div>
    </div>
  );
}

interface ThreadEmail extends EmailExtras {
  id: string; subject: string | null; from_address: string | null; to_addresses: string | null; cc_addresses: string | null; reply_to?: string | null;
  sent_at: string | null; created_at: string; direction: string | null; status: string | null; logged_via: string | null; body: string | null;
}
type ThreadRow = { record: CrmRecord; at: string } & EmailExtras;
const threadRow = ({ id, unread, from_user_id, attachments, ...p }: ThreadEmail): ThreadRow => ({
  record: { id, object_type_id: 'pc_0031', record_status: 'active', properties: { ...p, thread_id: null } } as CrmRecord,
  at: p.sent_at ?? p.created_at, unread, from_user_id, attachments
});

// "Stop logging this thread": new emails of the thread are no longer logged
// automatically, from any mailbox (auth.email_thread_ignores). Emails
// already logged stay, or are archived with it for those who may archive emails.
// onArchived: after they were, and after Undo brought them back.
function ThreadIgnoreButton({ threadId, ignored: known, onChange, onArchived }: { threadId: string; ignored?: boolean; onChange?: (ignored: boolean) => void; onArchived: (undone: boolean) => void }) {
  const { toast } = useApp();
  const [ignored, setIgnored] = useState<boolean | null>(known ?? null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (known !== undefined) {
      setIgnored(known);
      return;
    }
    let cancelled = false;
    api<{ ignored: boolean }>('GET', `/v1/emails/threads/${threadId}`)
      .then((r) => { if (!cancelled) setIgnored(r.ignored); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [threadId, known]);
  if (ignored === null) return null;
  async function flip(e: React.MouseEvent) {
    e.stopPropagation();
    let archive = false;
    if (!ignored) {
      const canArchive = await getSchema('emails').then((s) => s.permissions.delete, () => false);
      const stop = 'New emails in it are no longer logged from anyone\'s mailbox.';
      const opts = { title: 'Stop logging this thread?', confirmLabel: 'Stop logging' };
      const answer = canArchive
        ? await chooseDialog(`${stop} Emails already logged stay, unless you archive them too. Archived emails can be restored.`, { ...opts, other: 'Stop logging & archive thread' })
        : await confirmDialog(`${stop} Emails already logged stay.`, opts);
      if (!answer) return;
      archive = answer === 'other';
    }
    setBusy(true);
    try {
      const r = await api<{ ignored: boolean; archived?: string[] }>(ignored ? 'DELETE' : 'POST', `/v1/emails/threads/${threadId}/ignore`, archive ? { archive } : undefined);
      if (archive) {
        const ids = r.archived ?? [];
        onArchived(false);
        toast('Thread archived and no longer logged', {
          action: {
            label: 'Undo',
            run: () => {
              (async () => {
                for (let i = 0; i < ids.length; i += 500) await api('POST', '/v1/objects/emails/bulk/restore', { ids: ids.slice(i, i + 500) });
                await api('DELETE', `/v1/emails/threads/${threadId}/ignore`);
                toast('Restored');
                onArchived(true);
              })().catch((err) => alertDialog((err as Error).message, { title: 'Could not restore this thread' }));
            }
          }
        });
        return;
      }
      setIgnored(r.ignored);
      onChange?.(r.ignored);
      toast(r.ignored ? 'This thread is no longer logged.' : 'This thread is logged again.');
    } catch (err) {
      toast((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <button className="btn small" disabled={busy} onClick={flip} title={ignored ? 'Log new emails in this thread again' : 'Stop logging new emails in this thread'}
      aria-label={ignored ? 'Resume logging' : 'Stop logging thread'}>
      <BellOff size={14} /> <span className="btn-label">{ignored ? 'Resume logging' : 'Stop logging thread'}</span>
    </button>
  );
}

// What the emails on an email's screen need from the stream.
interface ThreadCardProps {
  page: { object: string; id: string };
  openedId: string | null;
  onChanged: () => Promise<void>;
  onCopyLink: (id: string) => void;
}
// Several emails of one thread, as one row of the Emails tab: who wrote, the
// subject, the newest email's text and direction, and a count.
function EmailThreadRow({ threadId, rows, myId, comments, onOpen, onChanged }: {
  threadId: string; rows: ThreadRow[]; myId: string | null; comments: number; onOpen: () => void; onChanged: () => Promise<void>;
}) {
  const latest = rows[0]!;
  const oldest = rows[rows.length - 1]!;
  const subject = stripReplyPrefix(String(oldest.record.properties.subject ?? latest.record.properties.subject ?? '')) || 'Email thread';
  // who wrote in the thread, oldest first, like Gmail: "Darrin, me, Darrin" (full name when
  // it is one person), in bold while something they wrote is unread
  const writers: { name: string; full: string; unread: boolean }[] = [];
  for (const x of [...rows].reverse()) {
    const from = parseAddresses(x.record.properties.from_address)[0];
    const full = fromOf(x.record);
    const name = myId && x.from_user_id === myId ? 'me' : from ? shortLabel(from) : full;
    const last = writers[writers.length - 1];
    if (last && last.full === full) last.unread ||= !!x.unread;
    else writers.push({ name, full, unread: !!x.unread });
  }
  const named = writers.length > 3 ? [writers[0]!, null, ...writers.slice(-2)] : writers;
  // the newest email sent in it, also when an answer came after; not one still waiting to go out
  const lastSent = rows.find((x) => firstOf(x.record.properties.direction) === 'outbound' && !EMAIL_SEND_STATES.includes(String(firstOf(x.record.properties.status))));
  // the face of the thread: the newest incoming email's sender, else the newest email's
  const face = rows.find((x) => firstOf(x.record.properties.direction) === 'inbound') ?? rows[0]!;
  return (
    <EmailRow id={`thread-${threadId}`} avatar={fromOf(face.record)} userId={face.from_user_id} count={rows.length} subject={subject} snippet={emailSnippet(latest.record.properties.body)}
      from={writers.length === 1 ? writers[0]!.full : named.map((w, i) => (w === null ? ' .. ' : (
        <Fragment key={i}>{i > 0 && named[i - 1] !== null && ', '}<span className={w.unread ? 'mail-row-new' : undefined}>{w.name}</span></Fragment>
      )))}
      direction={latest.record.properties.direction} at={latest.at} unread={rows.some((x) => x.unread)} comments={comments} tracked={lastSent?.record.properties} onOpen={onOpen}
      attachments={[...new Set(rows.flatMap((x) => x.attachments ?? []))]}>
      {EMAIL_SEND_STATES.includes(String(latest.record.properties.status)) && <EmailSendState emailId={latest.record.id} status={String(latest.record.properties.status)}
        scheduledAt={latest.record.properties.scheduled_at as string | null} onChanged={onChanged} />}
    </EmailRow>
  );
}

const addressesIn = (v: unknown) => parseAddresses(v).map((x) => x.email.toLowerCase()).filter((a) => a.includes('@'));
// more than one person besides the sender: Reply all differs from Reply
const manyOn = (x: ThreadRow) => new Set([...addressesIn(x.record.properties.to_addresses), ...addressesIn(x.record.properties.cc_addresses)]).size > 1;

// Who a reply goes to, its subject and address, or a forward with the email's
// files. Replying to an email of one's own writes to the people it went to.
async function beginReply(x: ThreadRow, kind: 'reply' | 'all' | 'forward', threadId: string): Promise<{ to: string[]; start: ComposeStart; note?: string }> {
  const p = x.record.properties;
  const subject = String(p.subject ?? '').trim();
  const sent = [...addressesIn(p.to_addresses), ...addressesIn(p.cc_addresses)];
  const author = addressesIn(p.from_address);
  const outbound = firstOf(p.direction) === 'outbound';
  const { senders } = await loadSenders();
  const mine = new Set(senders.filter((s) => s.kind === 'own').flatMap((s) => [s.mailbox, ...s.aliases.map((a) => a.address)]).map((a) => a.toLowerCase()));
  const shared = new Set(senders.filter((s) => s.kind === 'shared').flatMap((s) => [s.mailbox, ...s.aliases.map((a) => a.address)]).map((a) => a.toLowerCase()));
  // sent from the address the email came to (or was sent from)
  const from = outbound ? author : [...sent.filter((a) => mine.has(a)), ...sent.filter((a) => shared.has(a))];
  const base = { from, reply: { emailId: x.record.id, threadId, mode: kind === 'forward' ? 'forward' as const : 'reply' as const } };
  if (kind === 'forward') {
    const { files, note } = await filesOf(x.record.id);
    return { to: [], start: { ...base, subject: /^\s*fwd?\s*:/i.test(subject) ? subject : `Fwd: ${subject}`, files }, note };
  }
  const answer = addressesIn(p.reply_to);
  const main = outbound ? addressesIn(p.to_addresses) : answer.length ? answer : author;
  const self = (a: string) => mine.has(a) || a === from[0];
  let to = main;
  let cc: string[] = [];
  if (kind === 'all') {
    to = [...new Set([...main, ...addressesIn(p.to_addresses)])];
    cc = [...new Set(addressesIn(p.cc_addresses))].filter((a) => !self(a) && !to.includes(a));
  }
  const others = to.filter((a) => !self(a));
  return { to: others.length ? others : main, start: { ...base, cc, subject: /^\s*re\s*:/i.test(subject) ? subject : `Re: ${subject}` } };
}

// A forward's files: the email's, fetched from the mailbox first when they were not yet.
async function filesOf(emailId: string): Promise<{ files: NonNullable<ComposeStart['files']>; note?: string }> {
  let note: string | undefined;
  const { source } = await api<{ source: MailboxSource | null }>('GET', `/v1/emails/${emailId}/mailbox-source`).catch(() => ({ source: null }));
  if (source?.attachments.length && !source.fetched_at) {
    if (!source.can_fetch) note = 'This email\'s attachments are not in the CRM, so they are not attached.';
    else await api('POST', `/v1/emails/${emailId}/fetch-attachments`).catch((err) => { note = `The attachments could not be fetched, so they are not attached: ${(err as Error).message}`; });
  }
  const r = await api<CrmRecord>('GET', `/v1/objects/emails/${emailId}?properties=name&associations=files&association_properties=files:name,files:size_bytes`);
  const files = (r.associations?.files ?? []).map((f) => ({ id: f.id, name: typeof f.properties?.name === 'string' ? f.properties.name : 'File', size: f.properties?.size_bytes == null ? null : Number(f.properties.size_bytes) }));
  return { files, note };
}

// An email's own screen, like the Gmail app: back, the subject, then the
// thread's emails oldest at the top, the newest (or the one a link opened)
// expanded, the others one line each. More than four: the first, how many
// are hidden in a circle on a double line (a click shows them), the last two. Every email of the thread the user may read
// is here, also ones the list's search left out or that are associated with other records only.
function EmailScreen({ threadId, opened, loaded, refresh, onBack, onRead, cards, highlightComment, onComments, onReply }: {
  threadId: string; opened: ThreadRow; loaded: ThreadRow[]; refresh: string; onBack: () => void; onRead: (ids: string[]) => void; cards: ThreadCardProps;
  // a comment to scroll to; onComments: how many the thread has, with its emails' ids
  highlightComment: string | null; onComments: (ids: string[], n: number) => void;
  onReply: ((to: string[], start: ComposeStart) => void) | null;
}) {
  const [thread, setThread] = useState<{ ignored: boolean; rows: ThreadRow[] } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    api<{ ignored: boolean; results: ThreadEmail[] }>('GET', `/v1/emails/threads/${threadId}`)
      .then((r) => { if (!cancelled) setThread({ ignored: r.ignored, rows: r.results.map(threadRow) }); })
      // an archived email has no thread to read: what the page has is shown
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [threadId, refresh]);
  // until the thread is read, what the list had of it
  const known = [...(loaded.length ? loaded : [opened])].sort((a, b) => a.at.localeCompare(b.at));
  const rows = thread?.rows.length ? thread.rows : known;
  const ready = !!thread || failed;
  const unread = (thread?.rows ?? []).filter((x) => x.unread).map((x) => x.record.id).join(',');
  useEffect(() => { if (unread) onRead(unread.split(',')); }, [unread, onRead]);

  // The emails show once everything that gives them their height is there (the
  // message, its files, its associations), so nothing moves as the screen opens.
  // Those parts carry data-settling until then. Never waits longer than 0.4 s.
  const screen = useRef<HTMLDivElement>(null);
  const [settling, setSettling] = useState(true);
  useEffect(() => {
    const start = performance.now();
    let frame = 0;
    const look = () => {
      const el = screen.current;
      if (el && performance.now() - start < 400 && (el.matches('[data-settling]') || el.querySelector('[data-settling]'))) frame = requestAnimationFrame(look);
      else setSettling(false);
    };
    frame = requestAnimationFrame(look);
    return () => cancelAnimationFrame(frame);
  }, []);

  const last = rows[rows.length - 1]!.record.id;
  const subject = stripReplyPrefix(String(rows[0]!.record.properties.subject || opened.record.properties.subject || '')) || 'No subject';
  const { openedId } = cards;
  // which emails are expanded and which show their "to ... ⌄" box
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set([opened.record.id]));
  const [details, setDetails] = useState<Set<string>>(new Set());
  const [unfolded, setUnfolded] = useState(false);
  // a new email in the thread opens, as Gmail shows the newest
  useEffect(() => { setExpanded((s) => (s.has(last) ? s : new Set(s).add(last))); }, [last]);
  // an email a link opened further up the thread is unfolded and scrolled to, once
  const scrolled = useRef(false);
  useEffect(() => {
    if (!ready || scrolled.current) return;
    scrolled.current = true;
    if (!openedId || openedId === last || !rows.some((x) => x.record.id === openedId)) return;
    setUnfolded(true);
    // (a link to a comment goes to the comment)
    if (highlightComment) return;
    window.requestAnimationFrame(() => document.getElementById(`activity-emails-${openedId}`)?.scrollIntoView({ block: 'start' }));
  }, [ready, openedId, last, rows, highlightComment]);
  const flip = (set: React.Dispatch<React.SetStateAction<Set<string>>>, rid: string) =>
    set((s) => { const n = new Set(s); if (n.has(rid)) n.delete(rid); else n.add(rid); return n; });

  // Reply, Reply all and Forward start an email in the composer under the thread
  const { toast } = useApp();
  const [starting, setStarting] = useState(false);
  const newest = rows[rows.length - 1]!;
  const start = async (x: ThreadRow, kind: 'reply' | 'all' | 'forward') => {
    if (!onReply || starting) return;
    setStarting(true);
    try {
      const begun = await beginReply(x, kind, threadId);
      onReply(begun.to, begun.start);
      if (begun.note) toast(begun.note);
    } catch (err) {
      toast((err as Error).message);
    } finally {
      setStarting(false);
    }
  };
  const folded = !unfolded && rows.length > 4;
  const shown: (ThreadRow | 'fold')[] = folded ? [rows[0]!, 'fold', ...rows.slice(-2)] : rows;
  return (
    <>
    <div className={`email-screen${settling ? ' settling' : ''}`} ref={screen} data-settling={ready ? undefined : ''}>
      <div className="email-screen-bar">
        <button type="button" className="email-screen-back" onClick={onBack} aria-label="Back to emails" title="Back to emails"><ChevronLeft size={20} /></button>
        {thread && rows.some((x) => firstOf(x.record.properties.logged_via) === 'autolog') && (
          <ThreadIgnoreButton threadId={threadId} ignored={thread.ignored} onChange={(ignored) => setThread((t) => (t ? { ...t, ignored } : t))}
            onArchived={(undone) => { if (!undone) onBack(); void cards.onChanged(); }} />
        )}
      </div>
      <h2 className="email-screen-subject">{subject}</h2>
      <div className="mail-list">
        {shown.map((x) => (x === 'fold' ? (
          <button key="fold" type="button" className="email-thread-fold" onClick={() => setUnfolded(true)}
            aria-label={`Show ${rows.length - 3} older messages`} title={`Show ${rows.length - 3} older messages`}>
            <span>{rows.length - 3}</span>
          </button>
        ) : (
          <EmailCard key={x.record.id} record={x.record} at={x.at} userId={x.from_user_id} expanded={expanded.has(x.record.id)} detailsOpen={details.has(x.record.id)}
            onToggle={() => flip(setExpanded, x.record.id)} onDetails={() => flip(setDetails, x.record.id)} {...cards}
            onReply={onReply && !starting && ready ? () => void start(x, manyOn(x) ? 'all' : 'reply') : null} />
        )))}
      </div>
      {onReply && ready && (
        <div className="email-screen-reply">
          {manyOn(newest) && <button type="button" className="wide" disabled={starting} onClick={() => void start(newest, 'all')}><ReplyAll size={18} aria-hidden /> Reply all</button>}
          <button type="button" className={manyOn(newest) ? 'round' : 'wide'} disabled={starting} onClick={() => void start(newest, 'reply')} aria-label="Reply" title="Reply">
            <Reply size={18} aria-hidden />{!manyOn(newest) && ' Reply'}
          </button>
          <button type="button" className="wide" disabled={starting} onClick={() => void start(newest, 'forward')}><Forward size={18} aria-hidden /> Forward</button>
        </div>
      )}
    </div>
    {/* one set of comments for the whole thread, after the reply being written; a new one goes on the newest email */}
    {ready && (
      <div className="email-thread-comments">
        <Comments object="emails" id={rows[0]!.record.id} postTo={last} refresh={refresh} readOnly={opened.record.record_status === 'archived'}
          highlight={highlightComment} onCount={(n) => onComments(rows.map((x) => x.record.id), n)} />
      </div>
    )}
    </>
  );
}

// The sender's profile photo when they are a CRM user with one, else their letter.
function EmailAvatar({ label, userId }: { label: string; userId?: string }) {
  const { letter, color } = avatarOf(label);
  const photo = useUserPhotos()[userId ?? ''];
  const [failed, setFailed] = useState<string | null>(null);
  if (photo && failed !== photo) return <span className="email-avatar" aria-hidden><img src={photo} alt="" onError={() => setFailed(photo)} /></span>;
  return <span className="email-avatar" style={{ background: color }} aria-hidden>{letter}</span>;
}

// An opened email's sender line, like Gmail: avatar, sender (in a thread's
// card a click collapses it) and "to Dave, Kim ⌄", which opens EmailPeopleBox.
function EmailPeopleHead({ record: r, at, userId, detailsOpen, onDetails, onCollapse, tools }: {
  record: CrmRecord; at?: string; userId?: string; detailsOpen: boolean; onDetails: () => void; onCollapse?: () => void; tools?: ReactNode;
}) {
  const p = r.properties;
  const from = parseAddresses(p.from_address)[0] ?? null;
  const fromLabel = from ? personLabel(from) : 'Unknown sender';
  const toLine = [...parseAddresses(p.to_addresses), ...parseAddresses(p.cc_addresses)].map(shortLabel);
  return (
    <div className={`email-card-head${tools ? '' : ' no-tools'}`}>
      <EmailAvatar label={fromLabel} userId={userId} />
      {onCollapse ? (
        <button type="button" className="email-card-from" aria-expanded onClick={onCollapse} title="Collapse">
          <span>{fromLabel}</span>
          {at && <time dateTime={at} title={when(at)}>{mailTime(at)}</time>}
        </button>
      ) : <span className="email-card-from"><strong>{fromLabel}</strong></span>}
      {tools}
      <button type="button" className="email-card-to" aria-expanded={detailsOpen} onClick={(e) => { e.stopPropagation(); onDetails(); }}>
        <span>to {toLine.length ? toLine.join(', ') : 'no one'}</span>
        <ChevronDown size={14} className={`email-card-caret${detailsOpen ? ' up' : ''}`} aria-hidden />
      </button>
    </div>
  );
}

// The box "to ... ⌄" opens: From, To and Cc (name and address on a line each) and Date.
function EmailPeopleBox({ record: r, at }: { record: CrmRecord; at: string | null }) {
  const p = r.properties;
  const from = parseAddresses(p.from_address)[0] ?? null;
  const personRows = (label: string, list: Person[]) => list.length > 0 && (
    <div>
      <dt>{label}</dt>
      <dd>{list.map((x, i) => (
        <span key={i} className="email-person">{x.name && <strong>{x.name}</strong>}<span className="muted">{x.name ? ` <${x.email}>` : x.email}</span></span>
      ))}</dd>
    </div>
  );
  return (
    <dl className="email-card-people">
      {personRows('From', from ? [from] : [])}
      {personRows('To', parseAddresses(p.to_addresses))}
      {personRows('Cc', parseAddresses(p.cc_addresses))}
      {at && <div><dt>Date</dt><dd>{when(at)}</dd></div>}
    </dl>
  );
}

// One email on an email's screen, a tile like the list's rows. Collapsed: avatar,
// sender, date and a line of its text. Expanded: the sender line (a click collapses it), "to ... ⌄"
// (its From, To, Cc and Date box), the body with the quote behind "•••",
// then the email's associations as anywhere else (comments are the thread's).
function EmailCard({ record: r, at, userId, onReply, expanded, detailsOpen, onToggle, onDetails, page, onChanged, onCopyLink }: {
  record: CrmRecord; at: string; userId?: string; onReply: (() => void) | null; expanded: boolean; detailsOpen: boolean; onToggle: () => void; onDetails: () => void;
} & ThreadCardProps) {
  const p = r.properties;
  const fromLabel = fromOf(r);
  const preview = emailSnippet(p.body);
  const key = `emails-${r.id}`;
  if (!expanded) {
    return (
      <div id={`activity-${key}`} className="email-card">
        <button type="button" className="email-card-row" aria-expanded={false} onClick={onToggle}>
          <EmailAvatar label={fromLabel} userId={userId} />
          <span className="email-card-main">
            <span className="email-card-top">
              <span className="email-card-name">{fromLabel}</span>
              {at && <time dateTime={at} title={when(at)}>{mailTime(at)}</time>}
            </span>
            <span className="email-card-preview">{preview || 'No body'}</span>
          </span>
        </button>
      </div>
    );
  }
  const box = detailsOpen ? <EmailPeopleBox record={r} at={at} /> : null;
  return (
    <div id={`activity-${key}`} className="email-card open">
      <EmailPeopleHead record={r} at={at} userId={userId} detailsOpen={detailsOpen} onDetails={onDetails} onCollapse={onToggle} tools={(
        <span className="email-card-tools">
          <EmailDirection value={p.direction} />
          {onReply && <button className="icon-btn email-card-reply" onClick={onReply} aria-label="Reply" title="Reply">{manyOn({ record: r, at }) ? <ReplyAll size={17} /> : <Reply size={17} />}</button>}
          <button className="icon-btn email-card-copy" onClick={() => onCopyLink(r.id)} aria-label="Copy link" title="Copy link"><Link2 size={16} /></button>
          <Link className="icon-btn" to={`/objects/emails/${r.id}`} aria-label="Open email" title="Open email"><ArrowRight size={16} /></Link>
        </span>
      )} />
      {EMAIL_SEND_STATES.includes(String(p.status)) && <EmailSendState emailId={r.id} status={String(p.status)} scheduledAt={p.scheduled_at as string | null} onChanged={onChanged} />}
      <ActivityExpanded object="emails" id={r.id} initial={r} page={page} onPageAssociationChanged={onChanged} card={{ details: box }} />
    </div>
  );
}

// A record the user may not open, reached through an @mention: only its ID
// and the activities they were tagged in (a note's body or a comment), each
// with its comments. Nothing else about the record, and no associations from the
// activities to other records (the API opens the activities alone).
function MentionedOnly({ object, id, items, back }: { object: string; id: string; items: { object: string; id: string }[]; back: RecordBack['back'] | null }) {
  const { objectByName } = useApp();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const label = objectByName.get(object)?.label_singular ?? object;
  const self = items.length === 1 && items[0]!.object === object && items[0]!.id === id;
  const lower = label.toLowerCase();
  // live updates for the tagged activities and their comments
  const [versions, setVersions] = useState<Map<string, number>>(new Map());
  const [stamps, setStamps] = useState(NO_STAMPS);
  const watch = useMemo(() => items.map((it) => `${it.object}:${it.id}`), [items]);
  useLiveRecords(watch, (events) => {
    setVersions((prev) => bumpVersions(prev, events, watch));
    setStamps((prev) => bumpStamps(prev, events, object, id));
  });
  const live = useMemo(() => ({ versions, ...stamps }), [versions, stamps]);
  return (
    <LiveContext.Provider value={live}>
    <div className="record-mentioned">
      {back
        ? <Link to={back.to} state={BACK_TRAIL} className="back"><ChevronLeft size={16} /> {back.label}</Link>
        : <button className="back link-btn" onClick={() => navigate(-1)}><ChevronLeft size={16} /> Back</button>}
      <div className="record-mentioned-head">
        <span className="record-avatar" aria-hidden><Lock size={18} strokeWidth={1.75} /></span>
        <div>
          <h1>{label} {id}</h1>
          <p className="muted">
            {self
              ? `You were tagged in this ${lower}, so you can see it and its comments, though your role does not give you access.`
              : `You don't have access to this ${lower}. You were tagged in ${items.length === 1 ? 'the activity' : 'the activities'} below, so you can see ${items.length === 1 ? 'it' : 'them'} and the comments.`}
          </p>
        </div>
      </div>
      {items.map((it) => <MentionedActivity key={`${it.object}-${it.id}`} object={it.object} id={it.id} highlight={params.get('comment')} />)}
    </div>
    </LiveContext.Provider>
  );
}

// quiet: shows nothing when it cannot be read (a stale link on a page the user can open).
// pinned: shown above a record's stream that cannot list it, with a line saying why.
function MentionedActivity({ object, id, highlight, quiet = false, pinned = false }: { object: string; id: string; highlight: string | null; quiet?: boolean; pinned?: boolean }) {
  const { objectByName } = useApp();
  const [record, setRecord] = useState<CrmRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const version = useLiveVersion(object, id);
  useEffect(() => {
    let cancelled = false;
    api<CrmRecord>('GET', `/v1/objects/${object}/${id}`)
      .then((r) => !cancelled && setRecord(r))
      .catch((err) => !cancelled && setError((err as Error).message));
    return () => { cancelled = true; };
  }, [object, id, version]);
  if (error) return quiet ? null : <div className="error">{error}</div>;
  if (!record) return quiet ? null : <div className="card muted small"><Loading /></div>;
  const Icon = objectIcon(object);
  const p = record.properties;
  const title = object === 'emails' ? (p.subject as string) || 'Email' : object === 'sms_messages' ? smsTitle(p) : object === 'notes' ? 'Note' : displayName(p, record.id);
  const at = activityTime(object, record);
  const kindLabel = (objectByName.get(object)?.label_singular ?? object).toLowerCase();
  const card = (
    <div className="activity-item open mentioned-activity">
      <span className="activity-icon"><Icon size={15} strokeWidth={1.75} /></span>
      <div className="activity-body">
        <div className="activity-head">
          <strong>{title}</strong>
          <span className="activity-kind push-right">{objectByName.get(object)?.label_singular ?? object}</span>
          {at && <time className="ledger-time" dateTime={at}>{when(at)}</time>}
        </div>
        <ActivityExpanded object={object} id={record.id} initial={record} page={{ object, id: record.id }} onPageAssociationChanged={async () => undefined}
          highlightComment={highlight} restricted />
      </div>
    </div>
  );
  if (!pinned) return card;
  return (
    <div className="pinned-activity">
      <div className="pinned-activity-why">
        <AtSign size={13} strokeWidth={2} aria-hidden />
        {record.via_mention ? `You were tagged in this ${kindLabel}` : `Opened from a link`}
      </div>
      {card}
    </div>
  );
}

// An email sent from a mailbox that has not simply gone out: scheduled (with
// Cancel), sending, failed (with the reason and Send again) or cancelled.
const EMAIL_SEND_STATES = ['scheduled', 'sending', 'failed', 'cancelled'];
const EMAIL_SEND_TONES: Record<string, Tone> = { scheduled: 'pending', sending: 'info', failed: 'failed', cancelled: 'off' };

function EmailSendState({ emailId, status, scheduledAt, onChanged }: { emailId: string; status: string; scheduledAt: string | null; onChanged: () => Promise<void> }) {
  const { toast } = useApp();
  const [info, setInfo] = useState<SendStatus | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (status !== 'failed' && status !== 'scheduled') return;
    let cancelled = false;
    api<SendStatus>('GET', `/v1/mailboxes/sends/${emailId}`).then((s) => !cancelled && setInfo(s)).catch(() => undefined);
    return () => { cancelled = true; };
  }, [emailId, status]);

  async function act(action: 'cancel' | 'retry') {
    if (action === 'cancel' && !(await confirmDialog('The email will not be sent. It stays on the record as cancelled.', { title: 'Cancel this scheduled email?', confirmLabel: 'Cancel email', cancelLabel: 'Keep it', danger: true }))) return;
    setBusy(true);
    try {
      const r = await api<{ ok: boolean; error?: string | null }>('POST', `/v1/mailboxes/sends/${emailId}/${action}`);
      toast(action === 'cancel' ? 'Email cancelled' : r.ok ? 'Email sent' : `Not sent: ${r.error ?? 'the provider refused it'}`);
      await onChanged();
    } catch (err) {
      toast((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const label = status === 'scheduled' && scheduledAt ? `Scheduled for ${new Date(scheduledAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : status.replace(/^./, (c) => c.toUpperCase());
  return (
    <div className="activity-status email-send-state" onClick={(e) => e.stopPropagation()}>
      <StatusPill tone={EMAIL_SEND_TONES[status] ?? 'off'}>{label}</StatusPill>
      {status === 'scheduled' && info?.next_attempt_at && <span className="small muted">Retrying after a problem: {info.last_error}</span>}
      {status === 'failed' && info?.last_error && <span className="small muted">{info.last_error}</span>}
      {info?.can_manage && status === 'scheduled' && <button className="btn small" disabled={busy} onClick={() => act('cancel')}>Cancel</button>}
      {info?.can_manage && status === 'failed' && <button className="btn small" disabled={busy} onClick={() => act('retry')}>{busy ? 'Sending…' : 'Send again'}</button>}
    </div>
  );
}

const DETAIL_SKIP = new Set(['name', 'subject', 'body', 'summary', 'ai_summary', 'submission_values', 'created_at', 'recording_sid']);
// an email card's header already shows these (EmailCard)
const CARD_HEAD = new Set(['from_address', 'to_addresses', 'cc_addresses', 'sent_at', 'direction', 'thread_id']);
// fields an activity card leaves out when they are empty (a form without routing)
const HIDE_WHEN_EMPTY = new Set(['routed_territory', 'routed_owner', 'routed_booking_page_id', 'delivered_at', 'error', 'call_outcome', 'from_number', 'to_number']);

// A booking page by its ID, as a link with its name (a submission's routed
// booking page); the ID alone when the page cannot be read.
function BookingPageLink({ id }: { id: string }) {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    api<CrmRecord>('GET', `/v1/objects/booking_pages/${encodeURIComponent(id)}`)
      .then((r) => { if (!cancelled) setName(recordName(r)); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [id]);
  return <Link to={`/objects/booking_pages/${encodeURIComponent(id)}`}>{name ?? id}</Link>;
}

// Email and note bodies are HTML from outside: render them in a sandboxed
// frame with scripts, forms and plugins off. allow-same-origin (without
// allow-scripts) only lets this page read the frame's height.
// Whether the page is dark, as it changes (a phone turning dark in the evening).
function useDarkMode(): boolean {
  const [dark, setDark] = useState(() => document.documentElement.dataset.mode === 'dark');
  useEffect(() => {
    const root = document.documentElement;
    const watch = new MutationObserver(() => setDark(root.dataset.mode === 'dark'));
    watch.observe(root, { attributes: true, attributeFilter: ['data-mode'] });
    return () => watch.disconnect();
  }, []);
  return dark;
}

// seamless: on an email's screen, no box and no height limit, on the page's own
// colours. A designed document (a campaign) keeps the white it was made for.
function HtmlBody({ html, email = false, seamless = false }: { html: string; email?: boolean; seamless?: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(80);
  const [fitted, setFitted] = useState(false);
  const dark = useDarkMode();
  // an email's quoted reply is hidden behind "•••", as in Gmail
  const read = useMemo(() => (email ? readEmailHtml(html) : null), [email, html]);
  const [showQuote, setShowQuote] = useState(false);
  const shown = read ? (showQuote ? read.full : read.trimmed) : html;
  const fit = () => {
    const doc = frame.current?.contentDocument;
    if (!doc?.body) return;
    // the content's own height: the <html> box, which also holds the last
    // paragraph's margin when that is larger than the body's own. scrollHeight
    // never drops below the frame's current height (the frame could not shrink
    // back when "•••" hides the quote again), so it only counts when the content
    // is taller than the frame. A sideways scrollbar needs its own room. Capped at
    // 500px in the stream, a longer body scrolls inside the frame
    const page = doc.scrollingElement ?? doc.documentElement;
    const bar = Math.max(0, (doc.defaultView?.innerHeight ?? 0) - page.clientHeight);
    const content = bar + (page.scrollHeight > page.clientHeight ? page.scrollHeight : Math.ceil(doc.documentElement.getBoundingClientRect().height));
    setHeight(Math.min(seamless ? 20000 : 500, Math.max(seamless ? 20 : 40, content)));
  };
  // as soon as the message is in, without waiting for its pictures
  useEffect(() => {
    let at = 0;
    const look = () => {
      const doc = frame.current?.contentDocument;
      if (doc?.URL === 'about:srcdoc' && doc.readyState !== 'loading') fit();
      else at = requestAnimationFrame(look);
    };
    look();
    return () => cancelAnimationFrame(at);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // a narrower or wider frame wraps the text differently: fit again (on its width
  // only, as fitting changes its height)
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    let width = el.clientWidth;
    const watch = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      if (width) fit();
    });
    watch.observe(el);
    return () => watch.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(read?.cut)]);
  const loaded = () => {
    fit();
    setFitted(true);
    // pictures load after the frame does: fit again as each one arrives
    frame.current?.contentDocument?.querySelectorAll('img').forEach((img) => { if (!img.complete) img.addEventListener('load', fit, { once: true }); });
  };
  // a whole document (a campaign email as sent) is shown as it is, with links
  // still opening in a new tab; a fragment gets the reading styles, and so does
  // a document with no design of its own (plain paragraphs in <html><body>)
  const whole = /^\s*(<!doctype|<html)/i.test(shown) && /<(?:style|link|table|img|font)\b|<[^>]*\b(?:color|background|bgcolor)[\w-]*\s*[:=]/i.test(shown);
  const blend = seamless && !whole;
  // dark mode: a message with colours of its own is turned dark, like Gmail does (hues and pictures keep theirs)
  const flip = blend && dark && /color|background|<font|<img/i.test(shown);
  // The frame and its page are both "light" in dark mode too (record.css): a frame
  // starts out as an empty light page, and a browser paints white behind a page
  // whose scheme is not its frame's. Its colours are all set here instead.
  const css = blend ? getComputedStyle(document.documentElement) : null;
  const doc = whole
    ? (/<head\b[^>]*>/i.test(shown) ? shown.replace(/<head\b[^>]*>/i, (m) => `${m}<base target="_blank">`) : `<base target="_blank">${shown}`)
    : `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>
    html, body { margin: 0; } body { padding: 14px 16px; font: 14px/1.55 Inter, system-ui, sans-serif; color: #1f2328; background: #fff; overflow-wrap: anywhere; }${css ? `
    html { color-scheme: light; } body { padding: 2px 0; font-size: 15px; color: ${flip ? '#1f2328' : css.getPropertyValue('--text')}; background: transparent; } ${flip ? 'body, img, video { filter: invert(1) hue-rotate(180deg); }' : `a { color: ${css.getPropertyValue('--primary')}; }`}` : ''}
    img { max-width: 100%; height: auto; } table { max-width: 100%; } pre { white-space: pre-wrap; }
  </style></head><body>${shown}</body></html>`;
  return (
    <>
      {read && read.missingImages > 0 && (
        <div className="email-missing-images small muted">
          {read.missingImages === 1 ? '1 inline picture was not synced and is left out.' : `${read.missingImages} inline pictures were not synced and are left out.`}
        </div>
      )}
      {read?.cut ? (
        // "•••" sits inside the message's white box, under the text, as in Gmail
        <div className={`activity-html activity-html-box${seamless ? ' seamless' : ''}${blend ? ' blend' : ''}`}>
          <iframe ref={frame} title="Message body" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
            srcDoc={doc} style={{ height }} onLoad={loaded} data-settling={fitted ? undefined : ''} />
          <QuoteToggle open={showQuote} onToggle={() => setShowQuote((v) => !v)} />
        </div>
      ) : (
        <iframe ref={frame} className={`activity-html${seamless ? ' seamless' : ''}${blend ? ' blend' : ''}`} title="Message body" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
          srcDoc={doc} style={{ height }} onLoad={loaded} data-settling={fitted ? undefined : ''} />
      )}
    </>
  );
}

// Gmail's "show trimmed content": a small pill under the body.
function QuoteToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="email-quote-toggle" aria-expanded={open} onClick={(e) => { e.stopPropagation(); onToggle(); }}
      title={open ? 'Hide the quoted text' : 'Show the quoted text'} aria-label={open ? 'Hide the quoted text' : 'Show the quoted text'}>
      <Ellipsis size={16} aria-hidden />
    </button>
  );
}

// A plain-text email body with its quoted reply behind "•••".
function PlainEmailText({ text, editable, onEdit }: { text: string; editable: boolean; onEdit: () => void }) {
  const { trimmed, cut } = useMemo(() => trimEmailText(text), [text]);
  const [showQuote, setShowQuote] = useState(false);
  const shown = cut && !showQuote ? trimmed : text;
  return (
    <>
      {editable ? (
        <div className="activity-plain editable" role="button" tabIndex={0} title="Click to edit"
          onClick={() => { if (!window.getSelection()?.toString()) onEdit(); }}
          onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); onEdit(); } }}>
          <MentionText text={shown} />
        </div>
      ) : <div className="activity-plain"><MentionText text={shown} /></div>}
      {cut && <QuoteToggle open={showQuote} onToggle={() => setShowQuote((v) => !v)} />}
    </>
  );
}

// How a phone call ended, on its row (answered ones say nothing)
const CALL_TONES: Record<string, Tone> = { in_progress: 'info', missed: 'failed', voicemail: 'info', no_answer: 'off', busy: 'off', failed: 'failed' };
const CALL_WORDS: Record<string, string> = { in_progress: 'In progress', missed: 'Missed', voicemail: 'Voicemail', no_answer: 'No answer', busy: 'Busy', failed: 'Failed' };

// Fields of an opened call that are changed right there
const CALL_CHOICES = new Set(['call_outcome', 'status']);

// A field of an opened activity as a dropdown that looks like its value
function ChoiceField({ property, value, onSave }: { property: Property; value: string; onSave: (v: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  // In progress is for the CRM to say
  const options = (property.dropdown_options ?? []).filter((o) => o.api_value === value || (o.record_status === 'active' && o.api_value !== 'in_progress'))
    .sort((a, b) => a.display_order - b.display_order).map((o) => ({ value: o.api_value, label: o.label }));
  return (
    <Select className="activity-choice" value={value} options={options} disabled={busy} aria-label={property.label} title={`Change ${property.label.toLowerCase()}`}
      face={value ? displayValue(property, [value]) : <EmptyValue />}
      onChange={(v) => { setBusy(true); void onSave(v).finally(() => setBusy(false)); }} />
  );
}

// An activity opened in place in the stream: the whole body, its fields and
// what it is associated with.
function ActivityExpanded({ object, id, initial, page, onPageAssociationChanged, onCommentCount, highlightComment, restricted = false, card }: {
  object: string; id: string; initial: CrmRecord; page: { object: string; id: string }; onPageAssociationChanged: () => Promise<void>;
  onCommentCount?: (n: number) => void; highlightComment?: string | null;
  // an email card in a thread (EmailCard): its fields go in the card's
  // "to ... ⌄" box, shown only while that is open, under the card's own people lines
  card?: { details: ReactNode | null };
  // opened through an @mention (MentionedOnly): no associations with other records
  restricted?: boolean;
}) {
  const [record, setRecord] = useState<CrmRecord>(initial);
  const [props, setProps] = useState<Property[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [canDelete, setCanDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const version = useLiveVersion(object, id);
  useEffect(() => {
    let cancelled = false;
    Promise.all([getSchema(object), api<CrmRecord>('GET', `/v1/objects/${object}/${id}`)])
      .then(([s, r]) => {
        if (cancelled) return;
        setProps(s.properties);
        setCanEdit(s.permissions.edit && r.can_edit !== false && r.record_status !== 'archived');
        setCanDelete(s.permissions.delete);
        setRecord(r);
      })
      .catch((err) => !cancelled && setError((err as Error).message));
    return () => {
      cancelled = true;
    };
  }, [object, id, version]);

  const p = record.properties;
  const body = typeof p.body === 'string' ? p.body.trim() : '';
  // an email opened on its own (not a thread's card) gets the same sender
  // line and "to ... ⌄" box as a card; its fields move into that box
  const ownHead = object === 'emails' && !card;
  const [peopleOpen, setPeopleOpen] = useState(false);
  const details = card ? card.details : ownHead && peopleOpen ? <EmailPeopleBox record={record} at={activityTime('emails', record) || null} /> : null;
  const boxed = !!card || ownHead;
  const fields = (ACTIVITY_PROPS[object] ?? [])
    .filter((name) => !DETAIL_SKIP.has(name) && !(boxed && CARD_HEAD.has(name)))
    .map((name) => props.find((x) => x.api_name === name))
    .filter((x): x is Property => !!x);
  const empty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
  // a plain-text body (notes, call notes, task notes) is edited in place; HTML
  // bodies (emails from outside) are not
  const bodyProp = props.find((x) => x.api_name === 'body');
  // (a text message is never HTML, whatever someone typed in it)
  const isHtmlBody = object !== 'sms_messages' && /<[a-z][\s\S]*>/i.test(body);
  const bodyEditable = canEdit && !!bodyProp && isEditable(bodyProp) && !isHtmlBody && object !== 'form_submissions';
  // an auto-logged email's attachments show as tiles under the body, in place
  // of the line naming them that the log wrote into the body
  const showAttachments = object === 'emails' && p.logged_via === 'autolog' && !restricted;
  const [editing, setEditing] = useState(false);
  // bumped when fetched attachments add associations, so the associations list reloads
  const [associationsKey, setAssociationsKey] = useState(0);

  async function saveBody(text: string) {
    const r = await api<CrmRecord>('PATCH', `/v1/objects/${object}/${id}`, { properties: { body: text || null } });
    setRecord((old) => ({ ...old, ...r, properties: { ...old.properties, ...r.properties } }));
    setEditing(false);
    // the stream's collapsed excerpt reads the page's copy
    await onPageAssociationChanged();
  }

  async function saveChoice(name: string, value: string) {
    setError(null);
    try {
      const r = await api<CrmRecord>('PATCH', `/v1/objects/${object}/${id}`, { properties: { [name]: value } });
      setRecord((old) => ({ ...old, ...r, properties: { ...old.properties, ...r.properties } }));
      // the row's own copy of the outcome
      await onPageAssociationChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  // not while the call goes on: how it ends is written over it
  const choosable = (f: Property) => object === 'calls' && CALL_CHOICES.has(f.api_name) && canEdit && isEditable(f) && firstOf(p.call_outcome) !== 'in_progress';

  const fieldList = fields.length > 0 && (
    <dl className="activity-fields">
      {fields.filter((f) => !(HIDE_WHEN_EMPTY.has(f.api_name) && empty(p[f.api_name])) && !(boxed && empty(p[f.api_name]))).map((f) => (
        <div key={f.api_name}>
          <dt>{f.label}</dt>
          <dd>{choosable(f) ? <ChoiceField property={f} value={String(firstOf(p[f.api_name]) ?? '')} onSave={(v) => saveChoice(f.api_name, v)} />
            : empty(p[f.api_name]) ? <EmptyValue />
            : f.api_name === 'routed_booking_page_id' && typeof p[f.api_name] === 'string' ? <BookingPageLink id={p[f.api_name] as string} />
            : isNumberText(object, f.api_name) ? displayPhone(String(p[f.api_name]))
            : displayValue(f, p[f.api_name])}</dd>
        </div>
      ))}
    </dl>
  );
  return (
    <div className="activity-expanded">
      {ownHead && <EmailPeopleHead record={record} detailsOpen={peopleOpen} onDetails={() => setPeopleOpen((v) => !v)} />}
      {details && <div className="email-card-details" onClick={(e) => e.stopPropagation()}>{details}{fieldList}</div>}
      {error && <div className="error">{error}</div>}
      {object === 'calls' && <CallRecording id={id} recordingSid={p.recording_sid} voicemail={firstOf(p.call_outcome) === 'voicemail' && firstOf(p.direction) === 'inbound'} canDelete={canDelete} transcript={p.transcript} summary={p.ai_summary} />}
      {object === 'form_submissions' ? (
        <Answers record={record} />
      ) : editing ? (
        <BodyEditor initial={body} mentions={object === 'notes'} placeholder={object === 'calls' ? 'Call notes…' : object === 'notes' ? 'Write a note…' : 'Notes…'}
          onSave={saveBody} onCancel={() => setEditing(false)} />
      ) : body ? (
        isHtmlBody ? <HtmlBody email={object === 'emails'} seamless={!!card} html={showAttachments ? body.replace(ATTACHMENTS_LINE, '') : mentionsAsText(body)} />
          : object === 'emails' ? <PlainEmailText text={body} editable={bodyEditable} onEdit={() => setEditing(true)} />
          : bodyEditable ? (
            <div className="activity-plain editable" role="button" tabIndex={0} title="Click to edit"
              onClick={() => { if (!window.getSelection()?.toString()) setEditing(true); }}
              onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); setEditing(true); } }}>
              <MentionText text={body} />
            </div>
          ) : <div className="activity-plain"><MentionText text={body} /></div>
      ) : bodyEditable ? (
        <button className="btn small" onClick={() => setEditing(true)}><Pencil size={13} /> {object === 'calls' ? 'Add call notes' : 'Add notes'}</button>
      ) : (
        <div className="muted small">{object === 'calls' ? 'No call notes' : object === 'sms_messages' ? SMS_NO_WORDS : 'No body'}</div>
      )}
      {showAttachments && (
        <LoggedAttachments emailId={id} onFetched={async () => { setAssociationsKey((n) => n + 1); await onPageAssociationChanged(); }} />
      )}
      {object === 'emails' && !showAttachments && !restricted && <EmailFiles emailId={id} reloadKey={associationsKey} />}
      {!boxed && fieldList}
      {/* an email on its thread's screen: the comments are under the thread (EmailScreen) */}
      {COMMENT_TARGETS.includes(object) && !card && (
        <Comments object={object} id={id} readOnly={record.record_status === 'archived'} onCount={onCommentCount} highlight={highlightComment} />
      )}
      {!restricted && (
        <div className="activity-foot">
          <ActivityAssociations key={associationsKey} object={object} id={id} page={page} onPageAssociationChanged={onPageAssociationChanged} />
        </div>
      )}
    </div>
  );
}

// The line the mailbox log appends to an email's body naming its attachments
// (api/src/mailbox/sync.ts emailBody); the tiles below the body replace it.
const ATTACHMENTS_LINE = /<p class="pc-email-attachments">[\s\S]*?<\/p>/;

// An auto-logged email's attachments as tiles under its body. Once fetched
// from the mailbox each tile shows its file in a popup (FilePreviewModal);
// before that, a click fetches them (only on request, once), saving them as
// files associated with the email and its records, and shows the one clicked.
interface MailboxSource {
  attachments: string[];
  fetched_at: string | null;
  files: { id: string; name: string | null; size_bytes: number | null }[];
  can_fetch: boolean;
}

function LoggedAttachments({ emailId, onFetched }: { emailId: string; onFetched: () => Promise<void> }) {
  const { toast } = useApp();
  const [source, setSource] = useState<MailboxSource | null>(null);
  const [read, setRead] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // the file shown in the popup
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    api<{ source: MailboxSource | null }>('GET', `/v1/emails/${emailId}/mailbox-source`)
      .then((r) => { if (!cancelled) setSource(r.source); })
      .catch(() => undefined)
      .finally(() => { if (!cancelled) setRead(true); });
    return () => { cancelled = true; };
  }, [emailId]);
  if (!read) return <span hidden data-settling="" />;
  if (!source || (!source.attachments.length && !source.fetched_at)) return null;

  async function fetchAndOpen(name: string) {
    setBusy(name);
    setError(null);
    try {
      const r = await api<{ source: MailboxSource }>('POST', `/v1/emails/${emailId}/fetch-attachments`);
      setSource(r.source);
      await onFetched();
      const file = r.source.files.find((f) => f.name === name);
      if (file) {
        setPreview(file.id);
      } else {
        toast(r.source.files.length ? `${r.source.files.length} attachment${r.source.files.length === 1 ? '' : 's'} saved` : 'No attachments found in the mailbox');
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const tile = (key: string, name: string, meta: string, onClick: (() => void) | null, title: string) => (
    <button key={key} type="button" className="attachment-tile" disabled={!onClick || busy !== null} title={title}
      onClick={onClick ?? undefined}>
      <span className="attachment-tile-icon">{busy === name ? <Spinner /> : <FileIcon size={18} aria-hidden />}</span>
      <span className="attachment-tile-text">
        <span className="attachment-tile-name">{name}</span>
        {meta && <span className="attachment-tile-meta">{meta}</span>}
      </span>
    </button>
  );

  return (
    <div className="email-attachments">
      <div className="email-attachments-label">Attachments in the original email</div>
      {source.fetched_at && !source.files.length ? (
        <div className="small muted">No attachments were found in the mailbox.</div>
      ) : (
        <div className="attachment-tiles">
          {source.fetched_at
            ? source.files.map((f) => tile(f.id, f.name ?? f.id, formatBytes(f.size_bytes), () => setPreview(f.id), 'Preview'))
            : source.attachments.map((name, i) => tile(`${i}:${name}`, name, source.can_fetch ? 'Click to fetch' : 'Not fetched',
              source.can_fetch ? () => void fetchAndOpen(name) : null,
              source.can_fetch ? 'Fetch from the mailbox and preview' : 'Only the mailbox owner can fetch attachments'))}
        </div>
      )}
      {error && <div className="error">{error}</div>}
      {preview && <FilePreviewModal fileId={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}

// The files associated with an email that was not auto-logged (one sent from the
// CRM associates its attachments with itself), as the same tiles under the body.
function EmailFiles({ emailId, reloadKey }: { emailId: string; reloadKey: number }) {
  const [files, setFiles] = useState<{ id: string; name: string | null; size: number | null }[]>([]);
  const [read, setRead] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const version = useLiveVersion('emails', emailId);
  useEffect(() => {
    let cancelled = false;
    api<CrmRecord>('GET', `/v1/objects/emails/${emailId}?properties=name&associations=files&association_properties=files:name,files:size_bytes`)
      .then((r) => {
        if (cancelled) return;
        setFiles((r.associations?.files ?? []).map((f) => ({
          id: f.id,
          name: typeof f.properties?.name === 'string' ? f.properties.name : null,
          size: typeof f.properties?.size_bytes === 'number' ? f.properties.size_bytes : f.properties?.size_bytes != null ? Number(f.properties.size_bytes) : null
        })));
      })
      .catch(() => undefined)
      .finally(() => { if (!cancelled) setRead(true); });
    return () => { cancelled = true; };
  }, [emailId, reloadKey, version]);
  if (!read) return <span hidden data-settling="" />;
  if (!files.length) return null;
  return (
    <div className="email-attachments">
      <div className="email-attachments-label">Attachments</div>
      <div className="attachment-tiles">
        {files.map((f) => (
          <button key={f.id} type="button" className="attachment-tile" title="Preview" onClick={() => setPreview(f.id)}>
            <span className="attachment-tile-icon"><FileIcon size={18} aria-hidden /></span>
            <span className="attachment-tile-text">
              <span className="attachment-tile-name">{f.name ?? f.id}</span>
              {f.size != null && <span className="attachment-tile-meta">{formatBytes(f.size)}</span>}
            </span>
          </button>
        ))}
      </div>
      {preview && <FilePreviewModal fileId={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}

// An activity's body edited in place: grows with the text, @mentions on notes
// (the ones already in the body are kept), Cmd/Ctrl+Enter saves, Escape cancels.
function BodyEditor({ initial, mentions, placeholder, onSave, onCancel }: {
  initial: string; mentions: boolean; placeholder: string; onSave: (text: string) => Promise<void>; onCancel: () => void;
}) {
  const [text, setText] = useState(() => mentionsAsText(initial));
  const [mentioned, setMentioned] = useState<MentionUser[]>(() => [...initial.matchAll(MENTION_TOKEN)].map((m) => ({ name: m[1]!, id: m[2]! })));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const changed = text.trim() !== mentionsAsText(initial).trim();

  async function save() {
    if (saving) return;
    if (!changed) { onCancel(); return; }
    setSaving(true);
    setError(null);
    try {
      await onSave(mentions ? encodeMentions(text.trim(), mentioned) : text.trim());
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  }
  async function cancel() {
    if (changed && !(await confirmDialog('Your changes are not saved.', { title: 'Discard your changes?', confirmLabel: 'Discard', danger: true }))) return;
    onCancel();
  }

  return (
    <div className="activity-body-edit" onClick={(e) => e.stopPropagation()}>
      <TextArea ref={box} grow rows={3} value={text} placeholder={placeholder} aria-label="Body" onChange={(e) => setText(e.target.value)}
        onMention={mentions ? (u) => setMentioned((m) => [...m, u]) : undefined}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); }
          else if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); cancel(); }
        }} />
      {error && <div className="error">{error}</div>}
      <div className="activity-body-edit-foot">
        <button className="btn small" onClick={cancel} disabled={saving}>Cancel</button>
        <button className="btn primary small" onClick={save} disabled={saving || !changed}>{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </div>
  );
}

// "N associations": a popover listing every record the activity is associated with.
// Selected shows the current associations; each object searches its records, and a
// checkbox associates or disassociates one. Associations the system makes cannot be changed here.
function ActivityAssociations({ object, id, page, onPageAssociationChanged }: { object: string; id: string; page: { object: string; id: string }; onPageAssociationChanged: () => Promise<void> }) {
  const { objectByName } = useApp();
  const [groups, setGroups] = useState<Associated[] | null>(null);
  const [open, setOpen] = useState(false);
  // opens upward when the room below the trigger can't fit it (the last activity on the page)
  const [up, setUp] = useState(false);
  const [only, setOnly] = useState('');
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<CrmRecord[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const reload = useCallback(() => loadAllAssociated(object, id).then(setGroups), [object, id]);
  useEffect(() => {
    reload().catch(() => setGroups([]));
  }, [reload]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // an object picked on the left: search its records
  useEffect(() => {
    setResults(null);
    if (!open || !only) return;
    let cancelled = false;
    const h = setTimeout(async () => {
      try {
        const s = await getSchema(only);
        const res = await api<SearchResult>('QUERY', `/v1/objects/${only}/search`, { query: search.trim() || undefined, limit: 20, properties: nameProperties(s.properties) });
        if (!cancelled) setResults(res.results);
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(h);
    };
  }, [open, only, search]);

  const meta = objectByName.get(object);
  const systemAssociations = meta?.system_associations ?? [];
  const associable = (meta?.associates_with ?? [])
    .filter((o) => objectByName.has(o) && o !== 'comments')
    .map((o) => ({ object: o, label: objectByName.get(o)?.label_plural ?? o }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const associatedOf = (o: string) => groups?.find((g) => g.object === o)?.records.map((r) => r.record) ?? [];
  const total = (groups ?? []).reduce((n, g) => n + g.records.length, 0);
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const secondary = (r: CrmRecord) => {
    const v = primaryValue(r.properties.email) ?? r.properties.domain;
    return typeof v === 'string' && v && v !== recordName(r) ? v : null;
  };
  const matches = (r: CrmRecord) => words.every((w) => `${recordName(r)} ${secondary(r) ?? ''}`.toLowerCase().includes(w));

  // Selected: the current associations by object. An object: its associated records that
  // match first, then search results not yet associated.
  const shown = only
    ? [{
        object: only,
        label: objectByName.get(only)?.label_plural ?? only,
        records: [...associatedOf(only).filter(matches), ...(results ?? []).filter((r) => !associatedOf(only).some((l) => l.id === r.id) && !(only === object && r.id === id))]
      }]
    : associable
        .map((l) => ({ ...l, records: associatedOf(l.object).filter(matches) }))
        .filter((g) => g.records.length > 0);

  async function toggle(other: string, targetId: string, isAssociated: boolean) {
    const key = `${other}-${targetId}`;
    setBusy(key);
    setError(null);
    try {
      await api(isAssociated ? 'DELETE' : 'PUT', `/v1/objects/${object}/${id}/associations/${other}/${targetId}`, isAssociated ? undefined : {});
      await reload();
      // the stream on this page lists the activity only while it is associated here
      if (other === page.object && targetId === page.id) await onPageAssociationChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (groups === null) return <span data-settling=""><Loading inline className="muted small" label="Loading associations…" /></span>;
  return (
    <div className="activity-associations" ref={ref}>
      <button className="activity-associations-trigger" aria-expanded={open} onClick={() => {
        if (!open && ref.current) {
          const r = ref.current.getBoundingClientRect();
          const below = window.innerHeight - r.bottom - 8;
          const above = r.top - 8;
          setUp(below < 346 && above > below);
        }
        setOpen((v) => !v);
      }}>
        {total} association{total === 1 ? '' : 's'} <ChevronDown size={14} />
      </button>
      {open && (
        <div className={`activity-associations-pop${up ? ' up' : ''}`} role="dialog" aria-label="Associations">
          <nav className="activity-associations-nav">
            <button className={only === '' ? 'active' : ''} onClick={() => setOnly('')}><span>Selected</span><span className="num">{total}</span></button>
            {associable.map((l) => (
              <button key={l.object} className={only === l.object ? 'active' : ''} onClick={() => setOnly(l.object)}>
                <span>{l.label}</span><span className="num">{associatedOf(l.object).length}</span>
              </button>
            ))}
          </nav>
          <div className="activity-associations-list">
            <input type="search" placeholder={only ? `Search ${(objectByName.get(only)?.label_plural ?? only).toLowerCase()}` : 'Search current associations'}
              value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search associations" />
            {error && <div className="error">{error}</div>}
            {only && results === null && <TableSkeleton rows={3} />}
            {shown.length === 0 || (only && results !== null && shown[0].records.length === 0) ? (
              <div className="muted small">{!only && total === 0 && !words.length ? 'No associations yet. Pick an object to associate one.' : 'No matches.'}</div>
            ) : shown.map((g) => {
              const editable = !systemAssociations.includes(g.object);
              return (
                <div key={g.object} className="activity-associations-group">
                  <div className="activity-associations-head">{g.label}</div>
                  {g.records.map((r) => {
                    const isAssociated = associatedOf(g.object).some((l) => l.id === r.id);
                    return (
                      <div key={r.id} className="activity-associations-row">
                        <input type="checkbox" checked={isAssociated} disabled={!editable || busy === `${g.object}-${r.id}`}
                          onChange={() => toggle(g.object, r.id, isAssociated)}
                          aria-label={`${isAssociated ? 'Disassociate' : 'Associate'} ${recordName(r)}`}
                          title={editable ? undefined : 'Set by the system'} />
                        <Link to={`/objects/${g.object}/${r.id}`}>{recordName(r)}</Link>
                        {secondary(r) && <span className="muted small">{secondary(r)}</span>}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

// Date-only values (YYYY-MM-DD) have no time and count as that local day.
const localDate = (iso: string) => new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
const timeOf = (iso: string) => (iso.length === 10 ? '' : localDate(iso).toLocaleTimeString(undefined, { timeStyle: 'short' }));

function dayLabel(d: Date): string {
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(d.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) });
}

// Groups rows (already sorted newest first) under day headings.
export function byDay<T>(rows: T[], at: (row: T) => string | null | undefined): { day: string; rows: T[] }[] {
  const groups: { day: string; rows: T[] }[] = [];
  for (const row of rows) {
    const iso = at(row);
    const day = iso ? dayLabel(localDate(iso)) : 'Undated';
    if (groups.at(-1)?.day === day) groups.at(-1)!.rows.push(row);
    else groups.push({ day, rows: [row] });
  }
  return groups;
}

export function LedgerDay({ day, children }: { day: string; children: ReactNode }) {
  return (
    <>
      <div className="ledger-day">{day}</div>
      <div className="ledger-entries">{children}</div>
    </>
  );
}

// ISO 8601 in the viewer's time zone, with its offset (2026-11-03T14:05:09-08:00),
// so the time matches the day heading above it.
export function isoLocal(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(Math.abs(n)).padStart(2, '0');
  const offset = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${offset >= 0 ? '+' : '-'}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
}

// What an association history value holds (meta.record_history, property 'association').
interface AssociationValue {
  label_id: string;
  record_id: string;
  association_id: string;
  object_type_id: string;
}

const isAssociationValue = (v: unknown): v is AssociationValue =>
  !!v && typeof v === 'object' && typeof (v as AssociationValue).record_id === 'string' && typeof (v as AssociationValue).object_type_id === 'string';

// One entry on the Changes tab: a property change, or associations (or disassociations) with
// one object made together by one actor in the same second.
type ChangeEntry =
  | { kind: 'property'; row: HistoryRow }
  | { kind: 'association'; row: HistoryRow; associated: boolean; objectType: string; associations: AssociationValue[] };

function changeEntries(rows: HistoryRow[]): ChangeEntry[] {
  const out: ChangeEntry[] = [];
  for (const row of rows) {
    const value = row.new_value ?? row.old_value;
    if (row.property !== 'association' || !isAssociationValue(value)) {
      out.push({ kind: 'property', row });
      continue;
    }
    const associated = row.old_value === null;
    const prev = out.at(-1);
    if (prev?.kind === 'association' && prev.associated === associated && prev.objectType === value.object_type_id && prev.row.changed_by === row.changed_by &&
      prev.row.via === row.via && prev.row.changed_at.slice(0, 19) === row.changed_at.slice(0, 19)) prev.associations.push(value);
    else out.push({ kind: 'association', row, associated, objectType: value.object_type_id, associations: [value] });
  }
  return out;
}

// Entries made in the same second by the same actor, the same way, share one
// who-how-when line.
function changeBatches(entries: ChangeEntry[]): ChangeEntry[][] {
  const out: ChangeEntry[][] = [];
  for (const e of entries) {
    const first = out.at(-1)?.[0].row;
    const h = e.row;
    if (first && first.changed_at.slice(0, 19) === h.changed_at.slice(0, 19) && first.changed_by === h.changed_by &&
      first.via === h.via && first.source === h.source && first.api_key_id === h.api_key_id) out.at(-1)!.push(e);
    else out.push([e]);
  }
  return out;
}

// A value as the property shows it elsewhere; JSON only for shapes no property type explains.
// Health information (option phi) stays hidden until pointed at, as everywhere.
function historyValue(p: Property | undefined, value: unknown): ReactNode {
  const shown = historyValueShown(p, value);
  return p?.options.phi === true && shown !== '' && value !== null && value !== undefined ? <PhiValue>{shown}</PhiValue> : shown;
}

function historyValueShown(p: Property | undefined, value: unknown): ReactNode {
  if (p) {
    // date and datetime history reads as the page shows dates ("Dec 2, 2026, 1:29 AM"),
    // the stored value (timestamptz) on hover
    const dateLike = (t: string | undefined) => t === 'date' || t === 'datetime';
    if (typeof value === 'string' && (dateLike(p.type) || (p.type === 'calculation' && dateLike(p.calc_output_type)))) {
      const pretty = plainDisplayValue(p, value);
      const text = typeof pretty === 'string' && pretty ? pretty : value;
      return <span title={text !== value ? value : undefined}>{text}</span>;
    }
    // a button or link property's history shows the address as plain text, not a link
    // email and phone lists: every entry
    const shown = isButton(p) || isUrlDisplay(p) || isMultiType(p) ? formatValue(p, value) : plainDisplayValue(p, value);
    if (shown !== '') return shown;
  }
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return JSON.stringify(value);
}

// A correction of a dropdown's dates (components/DropdownDates.tsx) is in the
// history as "<property>__dates": every value with when it was set, in order.
const DATES = '__dates';
function datesValue(p: Property | undefined, value: unknown): ReactNode {
  const periods = Object.entries(value as Record<string, [string | null, (string | null)?][]>)
    .flatMap(([v, list]) => list.map(([from, to]) => ({ v, from, at: from ?? to ?? '~' })))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const label = (v: string) => p?.dropdown_options?.find((o) => o.api_value === v)?.label ?? v;
  const text = periods.map((x) => `${label(x.v)}: ${x.from ? friendlyDate(x.from, true) : 'start not known'}`).join('; ');
  return p?.options.phi === true ? <PhiValue>{text}</PhiValue> : text;
}

// Who made a change: the user's or API key's name, the raw actor on hover.
function actorName(h: HistoryRow): { name: string; key: boolean } {
  if (h.changed_by_name) return { name: h.changed_by_name, key: false };
  if (h.api_key_name) return { name: h.api_key_name, key: true };
  // the API names every other actor (automations, the public page, removed users)
  if (h.changed_by_label) return { name: h.changed_by_label, key: false };
  // older APIs: the CRM's own work ("system:calculation") reads as words
  const system = /^system:(.+)$/.exec(h.changed_by ?? '');
  if (system) return { name: `Automatic (${system[1].replace(/[-_]/g, ' ')})`, key: false };
  return { name: h.changed_by ?? 'Unknown', key: false };
}

// fixedProperty: the history of that one property only (the property row's
// history icon), without the property filter
// renderValue: how a property's old and new values read (a list's filters as
// a sentence); hideSettingsLink: no "Open in settings" for a fixed property.
export function ChangeHistory({ object, id, schema, fixedProperty, renderValue, hideSettingsLink }: {
  object: string; id: string; schema: ObjectDef; fixedProperty?: string;
  renderValue?: (property: string, value: unknown) => ReactNode | undefined; hideSettingsLink?: boolean;
}) {
  const [history, setHistory] = useState<HistoryRow[] | null>(null);
  const [facets, setFacets] = useState<HistoryFacets | null>(null);
  const [property, setProperty] = useState(fixedProperty ?? '');
  const [changedBy, setChangedBy] = useState('');
  const [via, setVia] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { me, objects } = useApp();
  // people who cannot open automations see the name without links
  const canOpenAutomations = objects.some((o) => o.api_name === 'automations');
  const byCode = useMemo(() => new Map(objects.map((o) => [o.object_type_id, o])), [objects]);
  // associated records' names (code:id) and association label names, filled in after the history loads
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const [labels, setLabels] = useState<Map<string, string | null>>(new Map());

  useEffect(() => {
    api<{ results: { id: string; label: string | null }[] }>('GET', `/v1/association-labels?object=${object}`)
      .then((r) => setLabels(new Map(r.results.map((l) => [l.id, l.label]))))
      .catch(() => undefined);
  }, [object]);

  useEffect(() => {
    if (!history) return;
    const wanted = new Map<string, Set<string>>();
    for (const h of history) {
      for (const v of [h.old_value, h.new_value]) {
        if (h.property === 'association' && isAssociationValue(v) && !names.has(`${v.object_type_id}:${v.record_id}`)) {
          wanted.set(v.object_type_id, (wanted.get(v.object_type_id) ?? new Set()).add(v.record_id));
        }
      }
    }
    if (!wanted.size) return;
    let live = true;
    Promise.all([...wanted].map(async ([code, ids]) => {
      const name = byCode.get(code)?.api_name;
      if (!name) return [];
      const s = await getSchema(name);
      const r = await api<{ results: CrmRecord[] }>('POST', `/v1/objects/${name}/batch/read`, { ids: [...ids].slice(0, 100), properties: nameProperties(s.properties) });
      return r.results.map((rec) => [`${code}:${rec.requested_id ?? rec.id}`, recordName(rec)] as const);
    })).then((found) => {
      if (live) setNames((m) => new Map([...m, ...found.flat()]));
    }).catch(() => undefined);
    return () => { live = false; };
    // names is read only to skip records already known
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [history, byCode]);

  useEffect(() => {
    setProperty(fixedProperty ?? '');
    setChangedBy('');
    setVia('');
  }, [object, id, fixedProperty]);

  // a live change loads it again in place; other changes start from empty
  const version = useLiveVersion(object, id);
  const shownFor = useRef('');
  useEffect(() => {
    const key = [object, id, property, changedBy, via].join('|');
    if (shownFor.current !== key) setHistory(null);
    shownFor.current = key;
    setError(null);
    let cancelled = false;
    const q = new URLSearchParams({ limit: '200' });
    if (property) q.set('property', property);
    if (changedBy) q.set('changed_by', changedBy);
    if (via) q.set('via', via);
    api<{ results: HistoryRow[]; facets: HistoryFacets }>('GET', `/v1/objects/${object}/${id}/history?${q}`)
      .then((r) => { if (!cancelled) { setHistory(r.results); setFacets(r.facets); } })
      .catch((e) => !cancelled && setError((e as Error).message));
    return () => { cancelled = true; };
  }, [object, id, property, changedBy, via, version]);

  const propLabel = (name: string): string => (name === 'association' ? 'Association' : name.endsWith(DATES) ? `${propLabel(name.slice(0, -DATES.length))} dates` : schema.properties.find((p) => p.api_name === name)?.label ?? (name === 'merged_into_id' ? 'Merged into' : name));
  // associations, then merges (on the record kept and the one merged away), then the rest A to Z
  const propRank = (name: string) => (name === 'association' ? 0 : name === 'merged_ids' || name === 'merged_into_id' ? 1 : 2);
  const filtered = !!((property && !fixedProperty) || changedBy || via);
  return (
    <div className="timeline">
      {facets && (
        <div className="field-row history-filters">
          {!fixedProperty && (
            <Select value={property} onChange={(v) => setProperty(v)} aria-label="Property or association">
              <option value="">Every property and association</option>
              {[...facets.properties].sort((a, b) => propRank(a) - propRank(b) || propLabel(a).localeCompare(propLabel(b))).map((name) => <option key={name} value={name}>{propLabel(name)}</option>)}
            </Select>
          )}
          <Select value={changedBy} onChange={(v) => setChangedBy(v)} aria-label="Changed by">
            <option value="">Anyone</option>
            {facets.changed_by.map((c) => <option key={c.changed_by} value={c.changed_by}>{c.name ? `${c.name} (${c.changed_by})` : c.label || c.changed_by}</option>)}
          </Select>
          <Select value={via} onChange={(v) => setVia(v)} aria-label="Made through">
            <option value="">Any way</option>
            {facets.via.map((v) => <option key={v} value={v}>{VIA_LABELS[v]}</option>)}
          </Select>
          {fixedProperty && !hideSettingsLink && can(me, 'properties') && (
            <a
              className="history-settings-link push-right"
              href={`/settings/properties?object=${encodeURIComponent(object)}&s=${encodeURIComponent(fixedProperty)}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open in settings <ExternalLink size={13} />
            </a>
          )}
        </div>
      )}
      {error && <div className="error">{error}</div>}
      {history === null && !error && <TableSkeleton rows={4} />}
      {history?.length === 0 && (
        <EmptyState
          icon={<History size={18} />}
          title={filtered ? 'No changes match these filters' : 'No changes recorded'}
          action={filtered ? <button className="btn small" onClick={() => { setProperty(fixedProperty ?? ''); setChangedBy(''); setVia(''); }}>Clear filters</button> : undefined}
        >
          {filtered ? (fixedProperty ? 'Try another person or way.' : 'Try another property, person or way.') : fixedProperty ? 'Edits to this property show here, with who made them and how.' : 'Edits to properties and associations show here, with who made them and how.'}
        </EmptyState>
      )}
      {history && byDay(changeBatches(changeEntries(history)), (b) => b[0].row.changed_at).map(({ day, rows: batches }) => (
        <LedgerDay key={day} day={day}>
          {batches.map((batch, bi) => {
            const h = batch[0].row;
            const actor = actorName(h);
            return (
              <div key={bi} className="change-batch">
                <div className="change-batch-head">
                  <span className={`change-avatar${actor.key ? ' key' : ''}`} aria-hidden="true">
                    {actor.key ? <KeyRound size={13} /> : initials(actor.name)}
                  </span>
                  <div className="change-meta">
                    <span className="change-actor" title={h.api_key_id ? `${h.changed_by}, API key ${h.api_key_id}` : h.changed_by}>{actor.name}</span>
                    <span className="change-tag">{VIA_LABELS[h.via]}</span>
                    {h.source !== h.via && h.source !== 'api' && <span className="change-tag">{h.source}</span>}
                    {h.automation_id && (
                      <span className="change-tag change-automation">
                        {canOpenAutomations ? (
                          <>
                            <Link to={`/objects/automations/${h.automation_id}`}>{h.automation_name ?? 'Automation'}</Link>
                            {h.automation_run_id && <> · <Link to={`/objects/automations/${h.automation_id}?run=${h.automation_run_id}`}>run {h.automation_run_id}</Link></>}
                          </>
                        ) : (h.automation_name ?? 'Automation')}
                      </span>
                    )}
                  </div>
                  {/* the app's date and time, the exact stored time (with its offset) on hover */}
                  <time className="ledger-time" dateTime={h.changed_at} title={isoLocal(h.changed_at)}>{friendlyDate(h.changed_at, true)}</time>
                </div>
                <div className="change-batch-items">
                  {batch.map((e, i) => {
                    if (e.kind === 'association') {
                      const other = byCode.get(e.objectType);
                      const n = e.associations.length;
                      const noun = n === 1 ? other?.label_singular ?? 'Record' : `${n} ${(other?.label_plural ?? 'records').toLowerCase()}`;
                      const Icon = e.associated ? Link2 : Unlink;
                      return (
                        <div key={i} className={`ledger-entry association-change${e.associated ? '' : ' disassociated'}`}>
                          <span className="change-dot association-dot" aria-hidden="true"><Icon size={12} /></span>
                          <div className="change-body">
                            <strong className="change-what">{noun} {e.associated ? 'associated' : 'disassociated'}</strong>
                            <ul className="change-associations">
                              {e.associations.map((l) => {
                                const name = names.get(`${l.object_type_id}:${l.record_id}`);
                                const label = labels.get(l.label_id);
                                return (
                                  <li key={l.association_id}>
                                    {other ? (
                                      <Link to={`/objects/${other.api_name}/${l.record_id}`} className={name ? undefined : 'muted'}>{name ?? `${other.label_singular} ${l.record_id}`}</Link>
                                    ) : <span className="muted">{l.record_id}</span>}
                                    {label && <span className="change-tag">{label}</span>}
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        </div>
                      );
                    }
                    const r = e.row;
                    const corrected = r.property.endsWith(DATES);
                    const prop = schema.properties.find((p) => p.api_name === (corrected ? r.property.slice(0, -DATES.length) : r.property));
                    const shown = (v: unknown) => renderValue?.(r.property, v) ?? (corrected ? datesValue(prop, v) : historyValue(prop, v));
                    return (
                      // a PHI property's whole change line counts as pointing at it
                      <div key={i} className="ledger-entry" {...(prop?.options.phi === true ? PHI_HOVER : {})}>
                        <span className="change-dot" aria-hidden="true" />
                        <div className="change-body">
                          <strong className="change-what">{propLabel(r.property)}</strong>
                          <div className="change-values">
                            {r.old_value === null ? <span className="change-value old none">Empty</span> : <ShowMore className="change-value old">{shown(r.old_value)}</ShowMore>}
                            <ArrowRight size={13} className="change-arrow" aria-label="to" />
                            {r.new_value === null ? <span className="change-value none">Empty</span> : <ShowMore className="change-value">{shown(r.new_value)}</ShowMore>}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </LedgerDay>
      ))}
    </div>
  );
}

// Shown while the record loads: the three columns' shapes, so nothing jumps.
function RecordSkeleton() {
  return (
    <div className="record-page record-skeleton" aria-busy="true" aria-label="Loading record">
      <aside className="record-left">
        <div className="record-head skeleton-block tall" />
        <div className="prop-section skeleton-block" />
      </aside>
      <section className="record-middle"><TableSkeleton rows={4} /></section>
      <aside className="record-right">
        <div className="card skeleton-block" />
        <div className="card skeleton-block" />
      </aside>
    </div>
  );
}

// ---- users ----------------------------------------------------------------

// ids are bigints, which the API sends as strings
interface UserRole {
  assignment_id: string;
  role_id: string;
  name: string;
  is_admin: boolean;
  // set when the role comes from one of the user's teams
  team_id: string | null;
}

function UserRoles({ userId, onLoaded }: { userId: string; onLoaded?: (roles: UserRole[]) => void }) {
  const { me } = useApp();
  const [roles, setRoles] = useState<UserRole[] | null>(null);
  const [allRoles, setAllRoles] = useState<{ id: string; name: string; is_admin: boolean }[]>([]);
  const [error, setError] = useState<string | null>(null);
  // giving and taking roles: the Users or Roles permission; Super Admin roles,
  // and the roles of a Super Admin, only by Super Admins
  const canAssign = can(me, 'users') || can(me, 'roles');
  const userIsSuperAdmin = !!roles?.some((r) => r.is_admin);
  const canChange = (roleIsAdmin: boolean) => canAssign && (me.is_admin || (!roleIsAdmin && !userIsSuperAdmin));

  const load = useCallback(async () => {
    const r = await api<{ results: UserRole[] }>('GET', `/v1/users/${userId}/roles`);
    setRoles(r.results);
    onLoaded?.(r.results);
  }, [userId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    load().catch((e) => setError((e as Error).message));
    if (canAssign) api<{ results: { id: string; name: string; is_admin: boolean }[] }>('GET', '/v1/roles').then((r) => setAllRoles(r.results)).catch(() => undefined);
  }, [load, canAssign]);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const available = allRoles.filter((r) => canChange(r.is_admin) && !roles?.some((x) => x.role_id === r.id && !x.team_id));
  return (
    <div className="props user-roles">
      <h3>
        Roles
        {can(me, 'roles') && <Link to="/settings/roles" className="small push-right">Manage roles</Link>}
      </h3>
      {error && <div className="error">{error}</div>}
      <div className="role-chips">
        {roles?.length === 0 && <span className="muted small">No role: this user can sign in but sees nothing.</span>}
        {roles?.map((r) => (
          <span key={`${r.assignment_id}`} className={`role-chip${r.is_admin ? ' admin' : ''}${r.team_id ? ' via-team' : ''}`}>
            {r.name}
            {r.team_id ? (
              <Link to={`/objects/teams/${r.team_id}`} className="muted">&nbsp;via team</Link>
            ) : canChange(r.is_admin) ? (
              <button className="icon-btn" aria-label={`Remove ${r.name}`} onClick={() => run(() => api('DELETE', `/v1/roles/${r.role_id}/assignments/${r.assignment_id}`))}>
                <X size={12} />
              </button>
            ) : null}
          </span>
        ))}
        {available.length > 0 && (
          <Select className="role-add" value="" aria-label="Add a role" onChange={(v) => run(() => api('POST', `/v1/roles/${v}/assignments`, { user_id: userId }))}>
            <option value="">Add role…</option>
            {available.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </Select>
        )}
      </div>
    </div>
  );
}

interface SignIns {
  identities: { provider: string; email: string | null; created_at: string; last_login_at: string | null }[];
  sessions: { id: string; created_at: string; expires_at: string; revoked_at: string | null; ip: string | null; user_agent: string | null; status: 'active' | 'signed_out' | 'expired'; current: boolean }[];
}

const PROVIDERS: Record<string, string> = { google: 'Google', microsoft: 'Microsoft', magic_link: 'Email link', passkey: 'Passkey' };
const SESSION_STATUS: Record<SignIns['sessions'][number]['status'], string> = { active: 'Signed in', signed_out: 'Signed out', expired: 'Expired' };

// "Chrome on macOS" from a user agent string
function device(ua: string | null): string {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : null;
  return os ? `${browser} on ${os}` : browser;
}

function SignInHistory({ id }: { id: string }) {
  const { me, toast } = useApp();
  const [data, setData] = useState<SignIns | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(() => api<SignIns>('GET', `/v1/users/${id}/sign-ins`).then(setData).catch((e) => setError((e as Error).message)), [id]);
  useEffect(() => {
    setData(null);
    load();
  }, [load]);

  // the user themself, and those with the Users permission (the API keeps a
  // Super Admin's sessions to Super Admins)
  const canEnd = can(me, 'users') || me.user?.id === id;
  async function end(fn: () => Promise<unknown>, message: string) {
    setActionError(null);
    try {
      await fn();
      toast(message);
      await load();
    } catch (e) {
      setActionError((e as Error).message);
    }
  }

  if (error) return <div className="error">{error}</div>;
  if (!data) return <TableSkeleton rows={4} />;
  const active = data.sessions.filter((s) => s.status === 'active');
  const others = active.filter((s) => !s.current);
  return (
    <div className="timeline">
      {canEnd && active.length > 0 && (
        <div className="session-actions">
          {others.length > 0 && active.length > others.length && (
            <button className="btn" onClick={() => end(() => api('POST', `/v1/users/${id}/sessions/revoke`, { keep_current: true }), 'Signed out of the other sessions')}>
              Sign out other sessions
            </button>
          )}
          <button className="btn" onClick={() => end(() => api('POST', `/v1/users/${id}/sessions/revoke`, {}), 'Signed out everywhere')}>
            Sign out everywhere
          </button>
        </div>
      )}
      {actionError && <div className="error">{actionError}</div>}
      {data.identities.length === 0 ? (
        <EmptyState compact title="No sign-in method linked yet">The user is linked the first time they sign in.</EmptyState>
      ) : (
        data.identities.map((i) => (
          <div key={`${i.provider}-${i.created_at}`} className="change">
            <div className="change-head">
              <strong>{PROVIDERS[i.provider] ?? i.provider} account{i.email ? `: ${i.email}` : ''}</strong>
              <span className="muted small">linked {when(i.created_at)}</span>
            </div>
            <div className="small muted">{i.last_login_at ? `Last sign-in ${when(i.last_login_at)}` : 'Never signed in'}</div>
          </div>
        ))
      )}
      {data.sessions.length === 0 && data.identities.length > 0 && <div className="muted">No sessions recorded.</div>}
      {data.sessions.map((s) => (
        <div key={s.id} className="change">
          <div className="change-head">
            <strong>{device(s.user_agent)}</strong>
            <span className="muted small">{when(s.created_at)}{s.ip ? `, ${s.ip}` : ''}</span>
          </div>
          <div className="small session-line">
            <StatusPill tone={s.status === 'active' ? 'on' : 'off'}>{SESSION_STATUS[s.status]}{s.current ? ' (this browser)' : ''}</StatusPill>
            <span className="muted">
              {s.status === 'active' && `Until ${when(s.expires_at)}`}
              {s.status === 'signed_out' && s.revoked_at && when(s.revoked_at)}
              {s.status === 'expired' && when(s.expires_at)}
            </span>
            {canEnd && s.status === 'active' && !s.current && (
              <button className="btn small session-end" onClick={() => end(() => api('DELETE', `/v1/users/${id}/sessions/${s.id}`), 'Session ended')}>
                Sign out
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function UserHistory({ object, id, schema }: { object: string; id: string; schema: ObjectDef }) {
  const [tab, setTab] = useState<'sign-ins' | 'changes'>('sign-ins');
  return (
    <div className="activity">
      <div className="tabs">
        {(['sign-ins', 'changes'] as const).map((t) => (
          <div key={t} className={`tab${tab === t ? ' active' : ''}`}>
            <button onClick={() => setTab(t)}>{t === 'sign-ins' ? 'Sign-in history' : 'Changes'}</button>
          </div>
        ))}
      </div>
      {tab === 'sign-ins' ? <SignInHistory id={id} /> : <ChangeHistory object={object} id={id} schema={schema} />}
    </div>
  );
}

// A label an association from this record to `other` can carry, named as the other
// record is to this one ("Billing company" on a contact). An object associated with
// itself offers both ends of a one-way label: reverse puts this record at the
// label's "to" end ("Manager" / "Report").
interface LabelChoice { key: string; id: string; text: string; reverse: boolean }

function labelChoices(labels: AssociationLabel[], selfCode: string, otherCode: string): LabelChoice[] {
  const out: LabelChoice[] = [];
  for (const l of labels) {
    if (l.is_default || !l.label) continue;
    const forward = l.from_object_type === selfCode && l.to_object_type === otherCode;
    const backward = l.from_object_type === otherCode && l.to_object_type === selfCode;
    if (!forward && !backward) continue;
    if (selfCode === otherCode) {
      out.push({ key: l.id, id: l.id, text: l.label, reverse: false });
      if (!l.is_symmetric && l.inverse_label) out.push({ key: `${l.id}:r`, id: l.id, text: l.inverse_label, reverse: true });
    } else {
      out.push({ key: l.id, id: l.id, text: forward ? l.label : l.inverse_label ?? l.label, reverse: false });
    }
  }
  return out.sort((a, b) => a.text.localeCompare(b.text));
}

// the choices one existing association already has
function appliedChoices(associations: AssociationLabelRef[], labels: AssociationLabel[], sameObject: boolean): Set<string> {
  const out = new Set<string>();
  for (const k of associations) {
    const l = labels.find((x) => x.id === k.label_id);
    if (!l || l.is_default) continue;
    out.add(sameObject && !l.is_symmetric && k.side === 'to' ? `${l.id}:r` : l.id);
  }
  return out;
}

export function AssociationCard({ self, selfId, selfRecord, other, items, total, hasMore = false, onMore, lineCount, associated, onChanged }: {
  self: string; selfId: string; selfRecord: CrmRecord; other: string; items: { record: CrmRecord; labels: (string | null)[]; associations: AssociationLabelRef[] }[]; lineCount: number;
  // every associated record (items is the loaded part), and the next page's loader
  total?: number; hasMore?: boolean; onMore?: () => Promise<void>;
  // everything the page's record is associated with (a deal's companies and contacts, offered to a new quote)
  associated: Associated[];
  onChanged: () => Promise<void>;
}) {
  const { objectByName } = useApp();
  const navigate = useNavigate();
  const meta = objectByName.get(other);
  const [adding, setAdding] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const phiNext = useRef<boolean | undefined>(undefined);
  const [uploading, setUploading] = useState<string | null>(null);
  // the add-line dialog, or the create dialog for a quote or invoice made from a deal
  const [dialog, setDialog] = useState<'line' | 'create' | null>(null);
  // the line and field to highlight when the dialog is opened from a row
  const [lineTarget, setLineTarget] = useState<LineTarget | undefined>(undefined);
  const [createSchema, setCreateSchema] = useState<ObjectDef | null>(null);
  // associated files' public links (only files whose public link is on)
  const [fileUrls, setFileUrls] = useState<Map<string, string>>(() => new Map());
  const fileIds = other === 'files' ? items.map((i) => i.record.id).join(',') : '';
  useEffect(() => {
    if (!fileIds) { setFileUrls(new Map()); return; }
    let live = true;
    fileInfo(fileIds.split(',')).then((list) => {
      if (live) setFileUrls(new Map(list.filter((f) => f.public_url).map((f) => [f.id, f.public_url!])));
    }).catch(() => { /* rows just show no link icons */ });
    return () => { live = false; };
  }, [fileIds]);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<CrmRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [otherSchema, setOtherSchema] = useState<ObjectDef | null>(null);
  // labels this pair of objects can use, and the ones picked for the next association
  const [labels, setLabels] = useState<AssociationLabel[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const selfCode = objectByName.get(self)?.object_type_id ?? '';
  const otherCode = meta?.object_type_id ?? '';
  const choices = useMemo(() => labelChoices(labels, selfCode, otherCode), [labels, selfCode, otherCode]);

  // a campaign's emails all share its subject: each row names its recipient and status instead
  const campaignEmails = self === 'email_campaigns' && other === 'emails';
  const count = total ?? items.length;
  const [loadingMore, setLoadingMore] = useState(false);
  async function more() {
    if (!onMore || loadingMore) return;
    setLoadingMore(true);
    try {
      await onMore();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoadingMore(false);
    }
  }
  const statusProp = campaignEmails ? otherSchema?.properties.find((p) => p.api_name === 'status') : undefined;

  useEffect(() => {
    if (other === 'lines' || campaignEmails) getSchema(other).then(setOtherSchema).catch(() => undefined);
  }, [other, campaignEmails]);

  useEffect(() => {
    let live = true;
    getAssociationLabels(self).then((l) => { if (live) setLabels(l); }).catch(() => { if (live) setLabels([]); });
    return () => { live = false; };
  }, [self]);

  useEffect(() => {
    if (!adding) return;
    const h = setTimeout(async () => {
      try {
        const s = await getSchema(other);
        const res = await api<SearchResult>('QUERY', `/v1/objects/${other}/search`, { query: q.trim() || undefined, limit: 8, properties: nameProperties(s.properties) });
        setResults(res.results.filter((r) => !items.some((i) => i.record.id === r.id) && !(other === self && r.id === selfId)));
      } catch (err) {
        setError((err as Error).message);
      }
    }, 250);
    return () => clearTimeout(h);
  }, [adding, q, other, items, self, selfId]);

  // one labelled association; a reverse choice is made from the other record's end
  const putLabel = (targetId: string, c: LabelChoice) => (c.reverse
    ? api('PUT', `/v1/objects/${other}/${targetId}/associations/${self}/${selfId}`, { label_id: c.id })
    : api('PUT', `/v1/objects/${self}/${selfId}/associations/${other}/${targetId}`, { label_id: c.id }));

  // the plain association first, so the records stay associated whatever labels come and go
  async function associate(targetId: string) {
    setError(null);
    try {
      await api('PUT', `/v1/objects/${self}/${selfId}/associations/${other}/${targetId}`, {});
      for (const c of choices.filter((x) => picked.includes(x.key))) await putLabel(targetId, c);
      setAdding(false);
      setQ('');
      setPicked([]);
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
      // the association (and any labels before the one refused) went through
      await onChanged();
    }
  }

  async function toggleLabel(targetId: string, c: LabelChoice, on: boolean) {
    setError(null);
    try {
      if (on) {
        // keep the plain association, so taking off the last label leaves the records associated
        await api('PUT', `/v1/objects/${self}/${selfId}/associations/${other}/${targetId}`, {});
        await api('DELETE', `/v1/objects/${self}/${selfId}/associations/${other}/${targetId}?label_id=${encodeURIComponent(c.id)}`);
      } else {
        await putLabel(targetId, c);
      }
    } catch (err) {
      setError((err as Error).message);
    }
    await onChanged();
  }

  async function disassociate(targetId: string) {
    if (!(await confirmDialog('The records stay; only the association between them is removed.', { title: 'Remove this association?', confirmLabel: 'Remove', danger: true }))) return;
    await api('DELETE', `/v1/objects/${self}/${selfId}/associations/${other}/${targetId}`);
    // removing a line from a deal, quote, ... offers the new total as its amount
    if (other === 'lines' && AMOUNT_PARENTS.includes(self)) {
      await offerAmountUpdates([{ object: self, id: selfId }], (o) => objectByName.get(o)?.label_singular ?? o).catch(() => 0);
    }
    await onChanged();
  }

  async function openCreate() {
    setError(null);
    try {
      setCreateSchema(await getSchema(other));
      setDialog('create');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  function openLines(target?: LineTarget) {
    setLineTarget(target);
    setDialog('line');
  }

  if (!meta) return null;
  const Icon = objectIcon(other);
  // associations the system makes (a form and its submissions) cannot be added or removed here
  // an accepted quote's lines are locked (migration 0073)
  const linesLocked = self === 'quotes' && other === 'lines' && isAcceptedQuote(selfRecord);
  const editable = !(objectByName.get(self)?.system_associations ?? []).includes(other) && !linesLocked;
  // new lines are made here (product or custom), not picked; a product's lines are made on their parent
  const newLines = other === 'lines' && self !== 'products';
  // a line has one product
  const full = self === 'lines' && items.length > 0;
  // the + offers a new record or an existing one; files are uploaded here (Upload files) and lines have their own dialog
  const canCreate = other !== 'files' && other !== 'lines';
  // a quote or invoice made from a deal copies its lines, amount and currency, then opens
  const fromDeal = self === 'deals' && (other === 'quotes' || other === 'invoices');
  const label = meta.label_singular.toLowerCase();

  // Files card: upload straight onto this record (associated with it). On a
  // contact the menu asks whether the files hold health information (PHI);
  // elsewhere the server's default applies (PHI in Strict mode).
  function pickFiles(phi: boolean | undefined) {
    phiNext.current = phi;
    fileInput.current?.click();
  }
  async function uploadPicked(list: FileList | null) {
    const picked = [...(list ?? [])];
    if (!picked.length) return;
    setError(null);
    try {
      for (const [i, f] of picked.entries()) {
        await uploadFile(f, { associate_with: { object: self, id: selfId }, ...(phiNext.current === undefined ? {} : { contains_phi: phiNext.current }) },
          (fraction) => setUploading(`Uploading ${picked.length > 1 ? `${i + 1} of ${picked.length}` : f.name}… ${Math.round(fraction * 100)}%`));
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploading(null);
      await onChanged();
    }
  }

  return (
    <div className="card assoc-card">
      <div className="card-head">
        <span className="card-icon"><Icon size={15} strokeWidth={1.75} /></span>
        <h3>{meta.label_plural}</h3>
        <span className="card-count" aria-label={`${count} associated`}>{count}</span>
        {/* the table cannot filter on associations with its own object (companies to companies) */}
        {items.length > 0 && selfCode && other !== self && (
          <Link className="icon-btn assoc-open" to={associatedTableUrl(other, self, selfCode, selfId)}
            aria-label={`Open these ${meta.label_plural.toLowerCase()} in a table`} title={`Open in the ${meta.label_plural} table`}>
            <Table2 size={15} strokeWidth={1.75} />
          </Link>
        )}
        {other === 'files' && (
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => { uploadPicked(e.target.files); e.target.value = ''; }} />
        )}
        {editable && other === 'files' && !adding ? (
          <Menu
            align="right"
            trigger={(toggle) => (
              <button className="icon-btn push-right" onClick={toggle} aria-label={`Add ${label}`} disabled={!!uploading}>
                <Plus size={16} />
              </button>
            )}
          >
            {(close) => (
              <>
                {self === 'contacts' ? (
                  <>
                    <button onClick={() => { close(); pickFiles(true); }}>Upload PHI files</button>
                    <button onClick={() => { close(); pickFiles(false); }}>Upload other files</button>
                  </>
                ) : (
                  <button onClick={() => { close(); pickFiles(undefined); }}>Upload files</button>
                )}
                <button onClick={() => { close(); setAdding(true); }}>Associate an existing {label}</button>
              </>
            )}
          </Menu>
        ) : editable && !full && !(other === 'lines' && self === 'products') && (
          canCreate && !adding ? (
            <Menu
              align="right"
              trigger={(toggle) => (
                <button className="icon-btn push-right" onClick={toggle} aria-label={`Add ${label}`}>
                  <Plus size={16} />
                </button>
              )}
            >
              {(close) => (
                <>
                  <button onClick={() => { close(); openCreate(); }}>Create {label}</button>
                  <button onClick={() => { close(); setAdding(true); }}>Associate an existing {label}</button>
                </>
              )}
            </Menu>
          ) : (
            <button className="icon-btn push-right" onClick={() => (newLines ? openLines() : setAdding((v) => !v))} aria-label={`Add ${label}`}>
              {adding ? <X size={16} /> : <Plus size={16} />}
            </button>
          )
        )}
      </div>
      {uploading && <div className="card-empty" role="status">{uploading}</div>}
      {linesLocked && <div className="card-empty card-locked"><Lock size={12} aria-hidden /> Locked because the quote is accepted.</div>}
      {dialog === 'line' && (
        <LineItemsEditor
          parent={{ object: self, id: selfId }}
          target={lineTarget}
          onClose={() => setDialog(null)}
          onSaved={() => { setDialog(null); onChanged(); }}
        />
      )}
      {dialog === 'create' && createSchema && (
        <CreateRecordPanel
          object={createSchema}
          associations={[{ object: self, id: selfId }]}
          copyLines={fromDeal ? { object: self, id: selfId, count: lineCount, label: (objectByName.get(self)?.label_singular ?? self).toLowerCase() } : undefined}
          copyAssociations={fromDeal ? {
            label: (objectByName.get(self)?.label_singular ?? self).toLowerCase(),
            groups: ['companies', 'contacts']
              .filter((o) => objectByName.get(other)?.associates_with.includes(o))
              .map((o) => ({
                object: o,
                singular: (objectByName.get(o)?.label_singular ?? o).toLowerCase(),
                plural: (objectByName.get(o)?.label_plural ?? o).toLowerCase(),
                records: (associated.find((g) => g.object === o)?.records ?? []).map((x) => ({ id: x.record.id, name: recordName(x.record) }))
              }))
              .filter((g) => g.records.length > 0)
          } : undefined}
          startWith={fromDeal ? {
            amount: selfRecord.properties.amount,
            currency: Array.isArray(selfRecord.properties.currency) ? selfRecord.properties.currency[0] : selfRecord.properties.currency,
            // the deal's own discount (0104) goes with its lines
            discount_type: Array.isArray(selfRecord.properties.discount_type) ? selfRecord.properties.discount_type[0] : selfRecord.properties.discount_type,
            discount_value: selfRecord.properties.discount_value
          } : undefined}
          onClose={() => { setDialog(null); onChanged(); }}
          onCreated={(r) => {
            if (fromDeal) navigate(`/objects/${other}/${r.id}`);
            else { setDialog(null); onChanged(); }
          }}
        />
      )}
      {adding && (
        <div className="card-add">
          {choices.length > 0 && (
            <div className="card-add-labels" role="group" aria-label="Labels for the new association">
              <span className="small muted">Label</span>
              {choices.map((c) => {
                const on = picked.includes(c.key);
                return (
                  <button key={c.key} type="button" className={`label-chip${on ? ' on' : ''}`} aria-pressed={on}
                    onClick={() => setPicked((p) => (on ? p.filter((k) => k !== c.key) : [...p, c.key]))}>
                    {on && <Check size={12} aria-hidden />}{c.text}
                  </button>
                );
              })}
            </div>
          )}
          <input autoFocus placeholder={`Search ${meta.label_plural.toLowerCase()}`} value={q} onChange={(e) => setQ(e.target.value)} />
          {results.map((r) => (
            <button key={r.id} className="card-pick" onClick={() => associate(r.id)}>{recordName(r)}</button>
          ))}
        </div>
      )}
      {error && <div className="error">{error}</div>}
      {items.length === 0 && !adding && (
        <div className="card-empty">
          No {meta.label_plural.toLowerCase()} yet.
        </div>
      )}
      {items.map(({ record, labels: names, associations }) => {
        const applied = appliedChoices(associations, labels, self === other);
        const to = campaignEmails && typeof record.properties.to_addresses === 'string' ? record.properties.to_addresses : null;
        return (
        <div key={record.id} className="card-row">
          <div className="card-row-main">
            {/* a deal's (quote's, ...) lines open the line items dialog on that line, not the line's page */}
            {newLines && editable
              ? <button className="link-btn" onClick={() => openLines({ lineId: record.id, field: 'product' })}>{recordName(record)}</button>
              : <Link to={`/objects/${other}/${record.id}`}>{to || recordName(record)}</Link>}
            {names.some(Boolean) && <div className="small muted">{names.filter(Boolean).join(', ')}</div>}
            {campaignEmails && record.properties.status != null && record.properties.status !== '' && (
              <div className="small muted">{statusProp ? displayValue(statusProp, record.properties.status) : String(record.properties.status)}</div>
            )}
          </div>
          {(fileUrls.get(record.id) ?? publishedUrl(other, record)) && (
            <PublishedLinkIcons url={(fileUrls.get(record.id) ?? publishedUrl(other, record))!} />
          )}
          {other === 'lines' && (
            <LineFigures record={record} schema={otherSchema} onQty={newLines && editable ? () => openLines({ lineId: record.id, field: 'qty' }) : undefined} />
          )}
          {editable && choices.length > 0 && (
            <Menu
              align="right"
              trigger={(toggle) => (
                <button className="icon-btn push-right faint-btn" onClick={toggle} aria-label={`Labels for ${recordName(record)}`} title="Labels">
                  <Tag size={14} />
                </button>
              )}
            >
              {() => (
                <>
                  {choices.map((c) => {
                    const on = applied.has(c.key);
                    return (
                      <button key={c.key} className="label-menu-item" aria-pressed={on} onClick={() => toggleLabel(record.id, c, on)}>
                        <Check size={14} aria-hidden style={{ visibility: on ? 'visible' : 'hidden' }} />{c.text}
                      </button>
                    );
                  })}
                </>
              )}
            </Menu>
          )}
          {editable && (
            <button className={`icon-btn faint-btn${choices.length > 0 ? '' : ' push-right'}`} onClick={() => disassociate(record.id)} aria-label="Remove association">
              <X size={14} />
            </button>
          )}
        </div>
        );
      })}
      {/* the rest a page at a time; the table icon above opens them all */}
      {hasMore && onMore && count > items.length && (
        <div className="card-empty">
          {loadingMore ? <Loading inline /> : (
            <button className="link-btn" onClick={() => void more()}>
              Show {Math.min(ASSOCIATED_MORE, count - items.length)} more of {count - items.length}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// The other object's table, filtered to the records associated with this one: a
// condition on the associated records' Record ID (each object's id property is
// "<code>_id"), which the table's Filters panel shows and can change.
function associatedTableUrl(other: string, self: string, selfCode: string, selfId: string): string {
  const q = new URLSearchParams();
  q.set('filters', filterParam([{ filters: [{ property: `${selfCode}_id`, operator: 'in', values: [selfId], case_sensitive: false, association: { object: self } }] }]));
  return `/objects/${other}?${q.toString()}`;
}

// A form's booking pages: the pages that ask it before or after the visitor picks
// a time (booking_pages.form_before_id / form_after_id hold the form's id).
function FormBookingPagesCard({ formId }: { formId: string }) {
  const { objectByName } = useApp();
  const [pages, setPages] = useState<CrmRecord[] | null>(null);
  useEffect(() => {
    let live = true;
    setPages(null);
    api<SearchResult>('QUERY', '/v1/objects/booking_pages/search', {
      limit: 100,
      properties: ['name', 'form_before_id', 'form_after_id'],
      filter_groups: [
        { filters: [{ property: 'form_before_id', operator: 'eq', value: formId }] },
        { filters: [{ property: 'form_after_id', operator: 'eq', value: formId }] }
      ]
    }).then((res) => { if (live) setPages(res.results); }).catch(() => { if (live) setPages([]); });
    return () => { live = false; };
  }, [formId]);
  const meta = objectByName.get('booking_pages');
  if (!meta || pages === null) return null;
  const Icon = objectIcon('booking_pages');
  return (
    <div className="card assoc-card">
      <div className="card-head">
        <span className="card-icon"><Icon size={15} strokeWidth={1.75} /></span>
        <h3>{meta.label_plural}</h3>
        <span className="card-count" aria-label={`${pages.length} using this form`}>{pages.length}</span>
      </div>
      {pages.length === 0 && <div className="card-empty">No {meta.label_plural.toLowerCase()} use this form.</div>}
      {pages.map((r) => {
        const when = [
          r.properties.form_before_id === formId && 'Before picking a time',
          r.properties.form_after_id === formId && 'After picking a time'
        ].filter(Boolean).join(', ');
        return (
          <div key={r.id} className="card-row">
            <div className="card-row-main">
              <Link to={`/objects/booking_pages/${r.id}`}>{recordName(r)}</Link>
              {when && <div className="small muted">{when}</div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// Copy and open icons for a published quote's, invoice's or file's public link.
function PublishedLinkIcons({ url }: { url: string }) {
  const { toast } = useApp();
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      toast('Link copied');
    } catch {
      toast('Could not copy the link');
    }
  }
  return (
    <span className="card-row-links">
      <button className="icon-btn" onClick={copy} aria-label="Copy link" title="Copy link"><Copy size={14} /></button>
      <a className="icon-btn" href={url} target="_blank" rel="noreferrer" aria-label="Open published version" title="Open published version"><ExternalLink size={14} /></a>
    </span>
  );
}

// ---- line items ---------------------------------------------------------------------

// The record a line belongs to (a deal, quote, invoice, ...): at most one. A
// line without one can be given one here.
// After a save that changes the line's amount (saves goes up), a deal parent
// (deal, quote, invoice, cart, order) is offered its new line items total as
// its amount.
function LineParentCard({ selfId, associated, saves, onChanged }: { selfId: string; associated: Associated[]; saves: number; onChanged: () => Promise<void> }) {
  const { objectByName } = useApp();
  const parentObjects = (objectByName.get('lines')?.associates_with ?? []).filter((o) => o !== 'products' && objectByName.has(o));
  const parent = associated.filter((a) => parentObjects.includes(a.object)).flatMap((a) => a.records.map((r) => ({ object: a.object, record: r.record })))[0];
  const [target, setTarget] = useState(parentObjects.includes('deals') ? 'deals' : parentObjects[0] ?? '');
  const [q, setQ] = useState('');
  const [results, setResults] = useState<CrmRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [offer, setOffer] = useState<ParentTotals | null>(null);
  const amountParent = parent && AMOUNT_PARENTS.includes(parent.object) ? parent : null;
  const parentObject = amountParent?.object ?? null;
  const parentId = amountParent?.record.id ?? null;
  const label = (o: string) => (objectByName.get(o)?.label_singular ?? o).toLowerCase();

  useEffect(() => {
    setOffer(null);
    if (!saves || !parentObject || !parentId) return;
    let cancelled = false;
    parentTotals(parentObject, parentId).then((t) => !cancelled && t.total !== t.amount && setOffer(t)).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [saves, parentObject, parentId]);

  async function updateDeal() {
    if (!parentId || !offer) return;
    setError(null);
    try {
      await setParentAmount(offer.object, parentId, offer.total);
      setOffer(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  useEffect(() => {
    if (parent || !target) return;
    const h = setTimeout(async () => {
      try {
        const s = await getSchema(target);
        const res = await api<SearchResult>('QUERY', `/v1/objects/${target}/search`, { query: q.trim() || undefined, limit: 8, properties: nameProperties(s.properties) });
        setResults(res.results);
      } catch (err) {
        setError((err as Error).message);
      }
    }, 250);
    return () => clearTimeout(h);
  }, [parent, target, q]);

  async function associate(targetId: string) {
    setError(null);
    try {
      await api('PUT', `/v1/objects/lines/${selfId}/associations/${target}/${targetId}`, {});
      setQ('');
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function disassociate() {
    if (!parent || !(await confirmDialog('Only the association is removed.', { title: `Remove this line item from its ${objectByName.get(parent.object)?.label_singular.toLowerCase()}?`, confirmLabel: 'Remove', danger: true }))) return;
    await api('DELETE', `/v1/objects/lines/${selfId}/associations/${parent.object}/${parent.record.id}`);
    await onChanged();
  }

  const Icon = parent ? objectIcon(parent.object) : Plus;
  return (
    <div className="card assoc-card">
      <div className="card-head">
        <span className="card-icon"><Icon size={15} strokeWidth={1.75} /></span>
        <h3>Belongs to</h3>
      </div>
      {error && <div className="error">{error}</div>}
      {offer && (
        <div className="line-deal-offer callout">
          <div className="small">{offer.total !== offer.subtotal
            ? `The ${label(offer.object)}'s line items now total ${money(offer.subtotal, offer.currency)}, ${money(offer.total, offer.currency)} after its discount; its amount is ${money(offer.amount, offer.currency)}.`
            : `The ${label(offer.object)}'s line items now total ${money(offer.total, offer.currency)}; its amount is ${money(offer.amount, offer.currency)}.`}</div>
          <div className="public-link-actions">
            <button className="btn primary small" onClick={updateDeal}>Update {label(offer.object)} amount</button>
            <button className="btn small" onClick={() => setOffer(null)}>Keep</button>
          </div>
        </div>
      )}
      {parent ? (
        <div className="card-row">
          <div className="card-row-main">
            <Link to={`/objects/${parent.object}/${parent.record.id}`}>{recordName(parent.record)}</Link>
            <div className="small muted">{objectByName.get(parent.object)?.label_singular}</div>
          </div>
          <button className="icon-btn push-right faint-btn" onClick={disassociate} aria-label="Remove from parent">
            <X size={14} />
          </button>
        </div>
      ) : (
        <div className="card-add">
          <div className="card-empty">Not on any record yet. Pick one to add this line item to.</div>
          <Select
            value={target}
            search
            aria-label="Kind of record"
            options={parentObjects.map((o) => ({ value: o, label: objectByName.get(o)?.label_singular ?? o }))}
            onChange={(v) => { setTarget(v); setQ(''); }}
          />
          <input placeholder={`Search ${(objectByName.get(target)?.label_plural ?? '').toLowerCase()}`} value={q} onChange={(e) => setQ(e.target.value)} />
          {results.map((r) => (
            <button key={r.id} className="card-pick" onClick={() => associate(r.id)}>{recordName(r)}</button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- form submissions -------------------------------------------------------------

interface Answer {
  name: string;
  label: string;
  value: string;
  property?: string;
  hidden?: boolean;
}

// A submission's answers: the summary saved with it (labels as asked), or for
// older submissions the raw values with their keys.
function answersOf(record: CrmRecord): Answer[] {
  const p = record.properties;
  try {
    if (typeof p.summary === 'string') return JSON.parse(p.summary) as Answer[];
    if (typeof p.submission_values === 'string') {
      const values = JSON.parse(p.submission_values) as Record<string, unknown>;
      return Object.entries(values).map(([name, v]) => ({
        name,
        label: name.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()),
        value: v === true ? 'Yes' : v === false ? 'No' : Array.isArray(v) ? v.join(', ') : String(v)
      }));
    }
  } catch {
    // not JSON: nothing to show
  }
  return [];
}

function Answers({ record, limit }: { record: CrmRecord; limit?: number }) {
  const all = answersOf(record).filter((a) => !a.hidden);
  const shown = limit ? all.slice(0, limit) : all;
  if (shown.length === 0) return null;
  return (
    <dl className="answers compact">
      {shown.map((a) => (
        <div key={a.name}><dt>{a.label}</dt><dd><MaybePhone value={a.value} /></dd></div>
      ))}
      {limit && all.length > limit && <div className="muted small">and {all.length - limit} more</div>}
    </dl>
  );
}

function SubmissionAnswers({ record }: { record: CrmRecord }) {
  const answers = answersOf(record);
  const p = record.properties;
  const page = typeof p.page_url === 'string' ? p.page_url : null;
  return (
    <div className="submission">
      <h2>Answers</h2>
      <div className="muted small">
        {typeof p.submitted_at === 'string' && when(p.submitted_at)}
        {page && <>{typeof p.submitted_at === 'string' ? ', from ' : 'From '}<a href={page} target="_blank" rel="noreferrer">{page.replace(/^https?:\/\//, '')}</a></>}
      </div>
      {answers.length === 0 ? <EmptyState compact title="No answers recorded" /> : (
        <dl className="answers">
          {answers.map((a) => (
            <div key={a.name}>
              <dt>
                {a.label}
                {a.property && <span className="fb-tag">{a.property.startsWith('contacts.') ? 'Contact' : 'Ticket'} property</span>}
                {a.hidden && <span className="fb-tag">Set by the form</span>}
              </dt>
              <dd><MaybePhone value={a.value} /></dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

// Quantity and extended amount on a line item card row: "x2   $24.68".
function LineFigures({ record, schema, onQty }: { record: CrmRecord; schema: ObjectDef | null; onQty?: () => void }) {
  const qty = record.properties.quantity;
  const amount = record.properties.amount;
  const amountProp = schema?.properties.find((p) => p.api_name === 'amount');
  const amountText = amount === null || amount === undefined || amount === ''
    ? ''
    : amountProp
      ? formatValue(amountProp, amount, record.properties)
      : Number(amount).toLocaleString(undefined, { style: 'currency', currency: 'USD' });
  return (
    <div className="line-figures">
      {qty !== null && qty !== undefined && qty !== '' && (onQty
        ? <button className="link-btn muted line-qty" onClick={onQty} title="Edit quantity">x{Number(qty).toLocaleString()}</button>
        : <span className="muted">x{Number(qty).toLocaleString()}</span>)}
      {amountText && <span>{amountText}</span>}
    </div>
  );
}
