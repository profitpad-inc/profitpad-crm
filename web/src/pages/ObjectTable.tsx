import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate, useNavigationType, useParams, useSearchParams } from 'react-router-dom';
import { McpNotice, type McpKind } from '../components/McpNotice';
import { Archive, ArrowDown, Download, ArrowUp, ArrowUpDown, Check, CheckCheck, Columns3, EllipsisVertical, GripVertical, IdCard, ListFilter, ListPlus, Pencil, Plus, RotateCcw, Search, Trash2, Upload, X } from 'lucide-react';
import {
  api, ApiError, can, getSchema, totalText, type AssociatedRecord, type AssociationLabel, type Column, type CrmRecord, type FilterGroup, type ObjectDef,
  type Property, type SearchResult, type Sort, type View
} from '../lib/api';
import { AUTOMATION_MEMBERSHIP, CAMPAIGN_ACTIVITY, LIST_MEMBERSHIP, automationMembershipField, campaignActivityFields, completeGroups, countFilters, fieldsFromSchema, filterParam, listMembershipField, parseDefinitionText, parseFilterParam, toSearchGroups, type Filter, type FilterField } from '../lib/filters';
import { useAutomationChoicesLoading, useCampaignChoicesLoading, useListChoicesLoading } from '../lib/lists';
import { useApp } from '../lib/app-context';
import { isGoingBack, keepTablePlace, mergeReread, rereadSizes, tablePlace, type KeptTable } from '../lib/table-place';
import { lazyPart } from '../lib/lazy-part';
import { norm } from '../lib/use-dirty';
import { SaveHint } from '../components/SaveHint';
import { CallIcon, isNumberText, MaybePhone } from '../components/CallIcon';
import { primaryValue } from '../lib/multi-values';
import { defaultSortDirection, displayName, displayValue, formatValue, nameProperties, objectIcon, recordName, valueType } from '../lib/display';
import { CreateUserModal, preloadCreateUser } from '../components/CreateUserModal';
import { AMOUNT_FIELDS, offerAmountUpdates, parentsOfLines } from '../lib/lines';
import { FileUploadButton } from '../components/FileUploadButton';
import { ColumnPicker, associationColumnLabel, moveTo } from '../components/ColumnPicker';
import { Menu, Modal, PropertyInput, fromInput, inputProblem, isEditable, toInput } from '../components/ui';
import { addressLine, groupLabel, groupMembers, useAddressGroups, type AddressGroup } from '../components/AddressInput';
import { AddressEditor, groupProperties } from '../components/AddressField';
import { EmptyState, EmptyValue, TableSkeleton } from '../components/settings';
import { Select } from '../components/Select';
import '../table.css';
import { confirmDialog } from '../components/confirm';
import { useUrlSearch } from '../lib/use-url-search';
import { Loading } from '../components/Loading';
import { useIsMobile } from '../lib/use-mobile';
import { confirmPrimaryChange } from '../components/confirm-primary';
import { HIDDEN_PROPS } from '../lib/hidden-props';
import { PhiRevealButton } from '../components/PhiRevealButton';
import { PHI_HOVER } from '../lib/phi-reveal';

// what opens on a click; the two people open most load when the browser is idle
const AdvancedFilters = lazyPart(() => import('../components/AdvancedFilters').then((m) => m.AdvancedFilters), { idle: true });
const CreateRecordPanel = lazyPart(() => import('../components/CreateRecordPanel').then((m) => m.CreateRecordPanel), { dialog: (p) => p.onClose(), fallback: null, idle: true });
const AddLineModal = lazyPart(() => import('../components/AddLineModal').then((m) => m.AddLineModal), { dialog: (p) => p.onClose() });
const ExportModal = lazyPart(() => import('../components/ExportModal').then((m) => m.ExportModal), { dialog: (p) => p.onClose() });
const ImportModal = lazyPart(() => import('../components/ImportModal').then((m) => m.ImportModal), { dialog: (p) => p.onClose() });
const AddToListModal = lazyPart(() => import('../components/ListDialogs').then((m) => m.AddToListModal), { dialog: (p) => p.onClose() });
const SaveAsListModal = lazyPart(() => import('../components/ListDialogs').then((m) => m.SaveAsListModal), { dialog: (p) => p.onClose() });

const PAGE = 100;
const BULK_CHUNK = 500; // the API's limit per bulk call
const MIN_WIDTH = 60;
const MAX_WIDTH = 1000;
// created another way (uploads, a parent record, an associated activity, the user form)
const NO_IMPORT = ['files', 'lines', 'comments', 'users'];
// objects built through the MCP rather than a builder: their list says so
const MCP_KINDS: McpKind[] = ['landing_pages', 'views', 'email_templates', 'document_templates', 'automations'];
// phone cards: the name is the card's title, then at most this many of the view's other columns
const CARD_FIELDS = 5;
// already in the card's title
const NAME_PARTS = new Set(['name', 'first_name', 'last_name']);
const LONG_PRESS_MS = 450;
// the order a new table view starts with (api/src/routes/ui.ts), and the one
// "Clear sort" and "Reset view" go back to
const DEFAULT_SORTS: Sort[] = [{ property: 'created_at', direction: 'desc' }];
// Quick filters: a dropdown next to the search for each of these properties
// (single-choice user or option pickers), kept in the URL (?host=<id>).
// the filter picker's associated objects start with these, then the rest
// alphabetically (an object's own entry, else the default)
const PINNED_FILTER_OBJECTS: Record<string, string[]> = {
  default: ['contacts', 'companies', 'deals'],
  deals: ['contacts', 'companies', 'lines'],
  quotes: ['contacts', 'companies', 'lines'],
  invoices: ['contacts', 'companies', 'lines'],
  orders: ['contacts', 'companies', 'lines']
};
const QUICK_FILTERS: Record<string, string[]> = {
  booking_pages: ['host'],
  automations: ['folder']
};
// Text quick filters list the values in use, from here (dropdowns list their choices)
const QUICK_TEXT_VALUES: Record<string, Record<string, () => Promise<string[]>>> = {
  automations: {
    folder: async () => {
      const r = await api<{ results: { folder: string | null }[] }>('GET', '/v1/automations');
      return [...new Set(r.results.map((a) => a.folder).filter((f): f is string => !!f))].sort((a, b) => a.localeCompare(b));
    }
  }
};

// each table's views and association labels as last seen in this tab, by user and object
interface TableSetup { views: View[]; labels: AssociationLabel[] }
const tableSetups = new Map<string, TableSetup>();

// What a table looked like when it was left (lib/table-place.ts), for going back to it
type TableData = Omit<SearchResult, 'total'> & { total: number | null };
interface LeftTable extends KeptTable {
  rows: CrmRecord[];
  data: TableData;
  schema: ObjectDef;
  otherSchemas: Record<string, ObjectDef>;
  // the view it showed, and its columns, sorts and filters as they were
  view: View;
  columns: Column[];
  sorts: Sort[];
  filterGroups: FilterGroup[];
  dirty: boolean;
  counted: string;
}

// A row (or a phone's card) that is drawn again only when one of deps changes,
// not on every key typed in the search box or cell clicked. deps must hold
// everything the row shows. A row left alone keeps the handlers of its last
// draw, so those may only use state setters and refs.
const MemoRow = memo(function MemoRow({ draw }: { deps: readonly unknown[]; draw: () => ReactNode }) {
  return draw();
}, (a, b) => a.deps.length === b.deps.length && a.deps.every((d, i) => Object.is(d, b.deps[i])));

// Keyed by object so switching tables starts fresh instead of sending one
// search with the previous object's schema, columns and sorts.
export function ObjectTable() {
  const { object = '' } = useParams();
  return <ObjectTableFor key={object} object={object} />;
}

function ObjectTableFor({ object }: { object: string }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { objectByName, toast, me } = useApp();

  // Going back to this table: it starts as it was left, and is read again behind.
  // Not when its view has been changed since.
  const location = useLocation();
  const navigationType = useNavigationType();
  const setupKey = `${me.actor}:${object}`;
  const [left] = useState(() => {
    if (!isGoingBack(navigationType, location.state)) return null;
    const t = tablePlace<LeftTable>(me.actor, object, location.search);
    const setup = tableSetups.get(setupKey);
    const view = t && setup?.views.find((v) => v.id === t.view.id);
    return t && setup && view && JSON.stringify(view) === JSON.stringify(t.view) ? { ...t, setup, setupKey } : null;
  });

  const [schema, setSchema] = useState<ObjectDef | null>(left?.schema ?? null);
  const [views, setViews] = useState<View[]>(left?.setup.views ?? []);
  const [labels, setLabels] = useState<AssociationLabel[]>(left?.setup.labels ?? []);
  const [otherSchemas, setOtherSchemas] = useState<Record<string, ObjectDef>>(left?.otherSchemas ?? {});
  const [columns, setColumns] = useState<Column[]>(left?.columns ?? []);
  // address columns: the group each one shows (Settings > Google Maps)
  const addressGroups = useAddressGroups(object);
  const groupOfColumn = (c: Column) => (c.type === 'address' ? addressGroups.find((g) => g.street_1 === c.street) : undefined);
  const [sorts, setSorts] = useState<Sort[]>(left?.sorts ?? []);
  // the view's filters, half-made conditions included (the panel's working copy)
  const [filterGroups, setFilterGroups] = useState<FilterGroup[]>(left?.filterGroups ?? []);
  const [showFilters, setShowFilters] = useState(false);
  // Choices for the "List membership", "Automation membership" and "Email campaign: received"
  // filters, on this object and associated ones: read once the filters open, or straight away
  // when a filter in use names one. null while loading (or not asked for).
  const filtersOn = (property: string) => filterGroups.some((g) => g.filters.some((f) => f.property === property));
  const listsEnabled = objectByName.has('lists');
  const listChoices = useListChoicesLoading(listsEnabled && (showFilters || filtersOn(LIST_MEMBERSHIP)));
  // published automations
  const automationsEnabled = object !== 'automations' && objectByName.has('automations');
  const automationChoices = useAutomationChoicesLoading(automationsEnabled && (showFilters || filtersOn(AUTOMATION_MEMBERSHIP)));
  // sent email campaigns, on contacts (a campaign's record page links here with one)
  const campaignsEnabled = object === 'contacts' && objectByName.has('email_campaigns');
  const filtersOnCampaign = filterGroups.some((g) => g.filters.some((f) => !f.association && f.property.startsWith(CAMPAIGN_ACTIVITY)));
  const campaignChoices = useCampaignChoicesLoading(campaignsEnabled && (showFilters || filtersOnCampaign));
  const choicesLoading = (listsEnabled && listChoices === null) || (automationsEnabled && automationChoices === null) || (campaignsEnabled && campaignChoices === null);
  const [appliedViewId, setAppliedViewId] = useState<number | null>(left?.view.id ?? null);
  const [dirty, setDirty] = useState(left?.dirty ?? false);
  // ?status=archived shows the archived records instead of the active records
  const archived = searchParams.get('status') === 'archived';
  // the search lives in ?s= so a refresh or shared link keeps it
  const [query, setQuery, debounced] = useUrlSearch();
  // phones: search is an icon until tapped, and stays open while it holds text
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  // quick filters (QUICK_FILTERS): property -> picked value, from the URL
  const quickProps = useMemo(
    () => (QUICK_FILTERS[object] ?? []).map((n) => schema?.properties.find((p) => p.api_name === n && p.record_status === 'active')).filter((p): p is Property => !!p),
    [object, schema]
  );
  const [quickTextValues, setQuickTextValues] = useState<Record<string, string[]>>({});
  useEffect(() => {
    const loaders = QUICK_TEXT_VALUES[object] ?? {};
    for (const p of quickProps) {
      const load = loaders[p.api_name];
      if (load) load().then((values) => setQuickTextValues((cur) => ({ ...cur, [p.api_name]: values }))).catch(() => undefined);
    }
  }, [object, quickProps]);
  const quickKey = quickProps.map((p) => `${p.api_name}=${searchParams.get(p.api_name) ?? ''}`).join('&');
  const quickFilters = useMemo(
    () => quickProps.filter((p) => searchParams.get(p.api_name)).map((p) => ({ property: p.api_name, operator: 'eq', value: searchParams.get(p.api_name)! })),
    [quickKey] // eslint-disable-line react-hooks/exhaustive-deps
  );
  function setQuick(name: string, value: string) {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value) next.set(name, value);
      else next.delete(name);
      return next;
    }, { replace: true });
  }
  const countedSearch = useRef(left?.counted ?? '');
  // total is null while it is counted, which can take longer than the rows
  const [data, setData] = useState<TableData | null>(() => left && { ...left.data, results: left.rows, total: left.total });
  // the request the rows shown answered, and, after going back, how many rows
  // to read again so that the pages loaded stay loaded
  const dataFor = useRef(left?.request ?? '');
  const reread = useRef(left ? { request: left.request, rows: left.rows.length } : null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // a new search or filter is loading while the old results are still shown
  const [reloading, setReloading] = useState(false);
  const lastSearch = useRef(0);
  // ?create=1 opens the create form straight away (other pages link here in a
  // new tab, like a campaign's "Create a contact list"); create_<property>=value
  // fills that field. The params are dropped once read.
  const [showCreate, setShowCreate] = useState(() => searchParams.get('create') === '1');
  const [prefill] = useState(() => Object.fromEntries([...searchParams].filter(([k]) => k.startsWith('create_')).map(([k, v]) => [k.slice(7), v])));
  useEffect(() => {
    if (!searchParams.has('create')) return;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const k of [...next.keys()]) if (k === 'create' || k.startsWith('create_')) next.delete(k);
      return next;
    }, { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [showImport, setShowImport] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const isMobile = useIsMobile();
  // ?import=1 opens the import dialog (Home's "Import your contacts" and the
  // search palette link here). It waits for the schema, opens only where the
  // Import button itself would show, and the param is dropped once read.
  const wantsImport = useRef(searchParams.get('import') === '1');
  useEffect(() => {
    if (!wantsImport.current || !schema) return;
    wantsImport.current = false;
    if (!isMobile && schema.permissions.create && can(me, 'import') && !NO_IMPORT.includes(object)) setShowImport(true);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('import');
      return next;
    }, { replace: true });
  }, [schema]); // eslint-disable-line react-hooks/exhaustive-deps
  const [showColumns, setShowColumns] = useState(false);
  const [viewDialog, setViewDialog] = useState<null | { mode: 'create' | 'rename'; name: string }>(null);
  // group: an address column's whole address is being edited (property is its street)
  const [editing, setEditing] = useState<null | { record: CrmRecord; property: Property; rect: DOMRect; group?: AddressGroup }>(null);
  const dragFrom = useRef<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  // the column being moved by its grip (tinted, header and cells)
  const [movingCol, setMovingCol] = useState<number | null>(null);
  const [sel, setSel] = useState<{ anchor: Cell; focus: Cell } | null>(null);
  const selecting = useRef(false);
  // records ticked in the checkbox column, for Edit all and Delete all
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  // "Select all": every record the search matches, not just the rows loaded
  const [allMatching, setAllMatching] = useState(false);
  // "Select all" on a total that stopped at 10,000+ counts them all first
  const [countingAll, setCountingAll] = useState(false);
  const keepExact = useRef(false);
  keepExact.current = allMatching || countingAll;
  const lastPicked = useRef<number | null>(null);
  const [bulk, setBulk] = useState<null | 'edit' | 'delete' | 'remove'>(null);
  // lists: the filters saved as a list, or the ticked rows added to one
  const [listDialog, setListDialog] = useState<null | 'save' | 'add'>(null);
  // phones: tapping a card picks it instead of opening it (the Select button or a long press)
  const [selectMode, setSelectMode] = useState(false);
  const press = useRef<{ timer?: ReturnType<typeof setTimeout>; fired: boolean; x: number; y: number }>({ fired: false, x: 0, y: 0 });

  const viewId = searchParams.get('view');
  const activeView = views.find((v) => String(v.id) === viewId) ?? views[0];
  const activeViewId = activeView?.id;
  // a rename needs a new name; a new view just a name
  const viewDialogReady = !!viewDialog && !!viewDialog.name.trim() && (viewDialog.mode === 'create' || viewDialog.name.trim() !== activeView?.name);

  // creating users gives a role: the Users or Roles permission (Super Admins have both)
  const canAddUsers = can(me, 'users') || can(me, 'roles');
  // the Create user form opens instantly (on the users table)
  useEffect(() => {
    if (object === 'users' && canAddUsers) preloadCreateUser();
  }, [object, canAddUsers]);

  // Schema, views and labels for this object. A table opened before shows with the setup it
  // had, while the current one is read; the page's own changes since then win over that.
  const setupFor = useRef<string | null>(left ? setupKey : null);
  const viewsNow = useRef(views);
  viewsNow.current = views;
  // columns, sorts or filters changed by hand since the views were shown
  const changedByHand = useRef(left?.dirty ?? false);
  // bumped when the views read behind a kept setup turn out different
  const [setupStamp, setSetupStamp] = useState(0);
  useEffect(() => {
    let cancelled = false;
    if (left?.setupKey !== setupKey) {
      setupFor.current = null;
      changedByHand.current = false;
      setSchema(null);
      setViews([]);
      setData(null);
      setError(null);
    }
    const kept = tableSetups.get(setupKey);
    const schemaRead = getSchema(object);
    const show = (s: ObjectDef, setup: TableSetup) => {
      setupFor.current = setupKey;
      setSchema(s);
      setViews(setup.views);
      setLabels(setup.labels);
    };
    // (not for a view made since, which it does not have)
    if (kept && (!viewId || kept.views.some((v) => String(v.id) === viewId))) schemaRead.then((s) => { if (!cancelled && !setupFor.current) show(s, kept); }).catch(() => undefined);
    Promise.all([
      schemaRead,
      api<{ results: View[] }>('GET', `/v1/ui/views?object=${object}`),
      api<{ results: AssociationLabel[] }>('GET', `/v1/association-labels?object=${object}`)
    ])
      .then(([s, v, l]) => {
        if (cancelled) return;
        if (!setupFor.current) return show(s, { views: v.results, labels: l.results });
        setLabels(l.results);
        if (viewsNow.current !== kept?.views || changedByHand.current || JSON.stringify(v.results) === JSON.stringify(kept.views)) return;
        setViews(v.results);
        setSetupStamp((n) => n + 1);
      })
      .catch((err) => !cancelled && !setupFor.current && setError((err as Error).message));
    return () => {
      cancelled = true;
    };
  }, [object, setupKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (setupFor.current === setupKey) tableSetups.set(setupKey, { views, labels });
  }, [setupKey, views, labels]);

  // the active view's columns and sorts become the working copy
  const asLeft = useRef(!!left);
  useEffect(() => {
    if (!activeView) return;
    // back on this table: its columns, sorts and filters are already as they were
    if (asLeft.current && activeView.id === left?.view.id && setupStamp === 0) return;
    asLeft.current = false;
    setSorts(activeView.sorts);
    // a link's ?filters= wins over the view's own (applied, not saved), and
    // its new conditions on this object's properties show as columns too
    const fromUrl = parseFilterParam(searchParams.get('filters'));
    setColumns(fromUrl ? withFilterColumns(activeView.columns, fromUrl, activeView.filter_groups ?? []) : activeView.columns);
    setFilterGroups(fromUrl ?? activeView.filter_groups ?? []);
    setAppliedViewId(activeView.id);
    setDirty(false);
  }, [activeView?.id, setupStamp]); // eslint-disable-line react-hooks/exhaustive-deps

  // switching views keeps the search and the active/archived choice
  function showView(id: number | undefined) {
    setSearchParams(() => {
      const next = new URLSearchParams();
      if (id !== undefined) next.set('view', String(id));
      if (debounced) next.set('s', debounced);
      if (archived) next.set('status', 'archived');
      for (const f of quickFilters) next.set(f.property, f.value);
      return next;
    });
  }

  function showArchived(on: boolean) {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (on) next.set('status', 'archived');
      else next.delete('status');
      return next;
    });
  }

  // What the search needs from the columns, as sorted string keys so that
  // resizing or reordering columns doesn't fetch the records again.
  const assocKey = [...new Set(columns.filter((c) => c.type === 'association').map((c) => (c as { object: string }).object))].sort().join(',');
  const propKey = schema
    ? [...new Set(columns.flatMap((c) => c.type === 'property' ? [c.property] : c.type === 'address' ? groupMembers(groupOfColumn(c) ?? { object, street_1: c.street }) : [])
      .filter((n) => schema.properties.some((p) => p.api_name === n)))].sort().join(',')
    : '';

  // schemas of objects shown in association columns (for record names)
  const assocObjects = useMemo(() => (assocKey ? assocKey.split(',') : []), [assocKey]);
  useEffect(() => {
    assocObjects.filter((o) => !otherSchemas[o]).forEach((o) =>
      getSchema(o).then((s) => setOtherSchemas((m) => ({ ...m, [o]: s }))).catch(() => undefined)
    );
  }, [assocObjects, otherSchemas]);

  const columnProperties = useMemo(() => (propKey ? propKey.split(',') : []), [propKey]);

  // filters: only finished conditions on properties this user can see
  // reach the search, keyed by their text so typing into a half-made one
  // doesn't fetch again
  // Filters on associated objects: their schemas load for objects the filters
  // already use, and for every associated object once the picker opens. Objects
  // the user cannot read fail and are left out.
  const [wantAllAssociated, setWantAllAssociated] = useState(false);
  const [unreadable, setUnreadable] = useState<Set<string>>(() => new Set());
  const filterObjectsKey = [...new Set(filterGroups.flatMap((g) => g.filters.flatMap((f) => (f.association ? [f.association.object] : []))))].sort().join(',');
  const associatedWanted = useMemo(() => {
    if (!schema) return [];
    const used = filterObjectsKey ? filterObjectsKey.split(',') : [];
    return [...new Set([...used, ...(wantAllAssociated ? schema.associates_with : [])])].filter((o) => o !== object);
  }, [schema, filterObjectsKey, wantAllAssociated, object]);
  useEffect(() => {
    associatedWanted.filter((o) => !otherSchemas[o] && !unreadable.has(o)).forEach((o) =>
      getSchema(o)
        .then((s) => setOtherSchemas((m) => ({ ...m, [o]: s })))
        .catch(() => setUnreadable((u) => new Set(u).add(o)))
    );
  }, [associatedWanted]); // eslint-disable-line react-hooks/exhaustive-deps
  const associatedLoading = associatedWanted.some((o) => !otherSchemas[o] && !unreadable.has(o));
  const associatedKey = associatedWanted.filter((o) => otherSchemas[o]).sort().join(',');
  const filterFields = useMemo(() => {
    if (!schema) return [];
    const own = fieldsFromSchema(schema.properties);
    const ownList = object === 'lists' ? null : listMembershipField(object, listChoices ?? []);
    const ownAutomation = automationMembershipField(automationChoices ?? []);
    const associatedFields = (associatedKey ? associatedKey.split(',') : []).flatMap((o) => {
      const a = { object: o, group: otherSchemas[o].label_singular, plural: otherSchemas[o].label_plural };
      const listField = listMembershipField(object, listChoices ?? [], a);
      const automationField = automationMembershipField(automationChoices ?? [], a);
      return [...fieldsFromSchema(otherSchemas[o].properties, a), ...(listField ? [listField] : []), ...(automationField ? [automationField] : [])];
    });
    const campaign = object === 'contacts' ? campaignActivityFields(campaignChoices ?? []) : [];
    return [...own, ...(ownList ? [ownList] : []), ...(ownAutomation ? [ownAutomation] : []), ...campaign, ...associatedFields] as FilterField[];
  }, [schema, associatedKey, listChoices, automationChoices, campaignChoices]); // eslint-disable-line react-hooks/exhaustive-deps
  // Conditions "associated X's Record ID is <id>" (a record page's associated records
  // card opens the table with one) read as that record's name: names loaded here
  const idFilterKey = [...new Set(filterGroups.flatMap((g) => g.filters.flatMap((f) => {
    const id = recordIdFilter(f);
    return id ? [`${f.association!.object}:${id}`] : [];
  })))].sort().join(',');
  const [associatedNames, setAssociatedNames] = useState<Map<string, string>>(() => new Map());
  useEffect(() => {
    const byObject = new Map<string, string[]>();
    for (const k of idFilterKey ? idFilterKey.split(',') : []) {
      const [o, id] = k.split(':');
      if (otherSchemas[o] && !associatedNames.has(k)) byObject.set(o, [...(byObject.get(o) ?? []), id]);
    }
    let live = true;
    for (const [o, ids] of byObject) {
      api<{ results: CrmRecord[] }>('POST', `/v1/objects/${o}/batch/read`, { ids, properties: nameProperties(otherSchemas[o].properties) })
        .then((r) => {
          if (!live) return;
          setAssociatedNames((m) => {
            const next = new Map(m);
            for (const rec of r.results) next.set(`${o}:${rec.requested_id ?? rec.id}`, recordName(rec));
            return next;
          });
        })
        .catch(() => { /* the condition keeps showing the ID */ });
    }
    return () => { live = false; };
  }, [idFilterKey, otherSchemas]); // eslint-disable-line react-hooks/exhaustive-deps
  const filterRecordName = useCallback((f: Filter) => {
    const id = recordIdFilter(f);
    return id ? associatedNames.get(`${f.association!.object}:${id}`) : undefined;
  }, [associatedNames]); // eslint-disable-line react-hooks/exhaustive-deps
  // the search waits for the objects its filters use, so it never runs without them
  const filtersWaiting = (filterObjectsKey ? filterObjectsKey.split(',') : []).some((o) => !otherSchemas[o] && !unreadable.has(o))
    || (campaignsEnabled && campaignChoices === null && filtersOnCampaign)
    || (automationsEnabled && automationChoices === null && filtersOn(AUTOMATION_MEMBERSHIP))
    || (listsEnabled && listChoices === null && filtersOn(LIST_MEMBERSHIP));
  const searchKey = JSON.stringify(toSearchGroups(filterGroups, filterFields));
  const searchGroups = useMemo(() => JSON.parse(searchKey) as FilterGroup[], [searchKey]);
  const filterCount = countFilters(searchGroups);

  const what = useMemo(() => ({
    query: debounced || undefined,
    status: archived ? 'archived' : undefined,
    // quick filters apply on top of every filter group
    filter_groups: searchGroups.length
      ? searchGroups.map((g) => ({ filters: [...quickFilters, ...g.filters] }))
      : quickFilters.length ? [{ filters: quickFilters }] : undefined
  }), [debounced, archived, searchGroups, quickFilters]);
  const request = JSON.stringify([object, activeViewId, what, sorts, columnProperties, assocObjects]);

  const fetchPage = useCallback(
    async (after?: string) => {
      if (!schema) return;
      if (activeViewId !== undefined && appliedViewId !== activeViewId) return; // view's columns not applied yet
      if (assocObjects.some((o) => !otherSchemas[o])) return;
      if (filtersWaiting) return;
      setLoading(true);
      setError(null);
      // other rows than the ones this page was left with
      if (!after && reread.current?.request !== request) reread.current = null;
      // a new first page supersedes any still loading: only the latest one is shown
      const id = after ? lastSearch.current : ++lastSearch.current;
      // (rows read again after going back are not dimmed: they are the ones asked for)
      if (!after) setReloading(!reread.current);
      // searched or filtered: the rows show as soon as they are found, the
      // exact total follows. The whole table's total is quick (a running count).
      const apart = !after && !!(what.query || what.filter_groups);
      // reloading the same search keeps its total until the new one arrives
      const key = JSON.stringify([object, what]);
      const same = countedSearch.current === key;
      if (!after) countedSearch.current = key;
      const counted = apart
        ? api<Pick<SearchResult, 'total' | 'total_capped'>>('QUERY', `/v1/objects/${object}/search`, { ...what, count: 'only', properties: ['name'] }).catch(() => null)
        : null;
      const read = (from: string | undefined, limit: number) => api<TableData>('QUERY', `/v1/objects/${object}/search`, {
        ...what,
        count: apart || from ? 'none' : undefined,
        sorts,
        limit,
        after: from,
        properties: [...new Set([...nameProperties(schema.properties), ...columnProperties])],
        associations: assocObjects.map((o) => ({ object: o, properties: nameProperties(otherSchemas[o].properties) }))
      });
      // back on this table: every row that was loaded, not only the first page
      const [size, ...more] = !after && reread.current ? rereadSizes(reread.current.rows, PAGE) : [PAGE];
      try {
        let res = await read(after, size!);
        if (id !== lastSearch.current) return;
        for (const limit of more) {
          if (!res.next) break;
          const so = res;
          setData((prev) => prev && { ...prev, results: mergeReread(so.results, prev.results, false) });
          const page = await read(so.next!, limit);
          if (id !== lastSearch.current) return;
          res = { ...page, total: so.total, total_capped: so.total_capped, results: [...so.results, ...page.results] };
        }
        dataFor.current = request;
        if (after && reread.current) reread.current.rows += PAGE;
        setData((prev) => {
          if (after && prev) return { ...res, total: prev.total, total_capped: prev.total_capped, results: [...prev.results, ...res.results] };
          return res.total === null && same && prev ? { ...res, total: prev.total, total_capped: prev.total_capped } : res;
        });
        counted?.then((c) => {
          // everything is selected: its full count stays, not "10,000+"
          if (!c || id !== lastSearch.current || (c.total_capped && keepExact.current)) return;
          setData((prev) => prev && { ...prev, total: c.total, total_capped: c.total_capped });
        });
      } catch (err) {
        if (id === lastSearch.current) {
          setError((err as Error).message);
          // refused now: the rows from before are not shown either
          if (reread.current && err instanceof ApiError && err.status < 500) setData(null);
        }
      } finally {
        if (id === lastSearch.current) {
          setLoading(false);
          if (!after) setReloading(false);
        }
      }
    },
    [schema, activeViewId, appliedViewId, object, what, request, sorts, columnProperties, assocObjects, otherSchemas, filtersWaiting]
  );

  useEffect(() => {
    fetchPage();
  }, [fetchPage]);

  // Left for another page: what it showed and where, for going back to it
  const frame = useRef<HTMLDivElement>(null);
  const leaving = useRef<() => void>(() => undefined);
  leaving.current = () => {
    const el = frame.current;
    // only rows that answer what is asked for now
    if (!el || !schema || !data || !activeView || appliedViewId !== activeView.id || dataFor.current !== request) return;
    const place: LeftTable = {
      actor: me.actor, object, search: location.search, request, rows: data.results, total: data.total, data,
      scroll: { phone: isMobile, top: el.scrollTop, left: el.scrollLeft },
      schema, otherSchemas, view: activeView, columns, sorts, filterGroups, dirty, counted: countedSearch.current
    };
    keepTablePlace(place);
  };
  useLayoutEffect(() => {
    const el = frame.current;
    // (a phone's cards and a computer's rows are not the same height)
    if (left && el && left.scroll.phone === isMobile) el.scrollTo({ top: left.scroll.top, left: left.scroll.left });
    return () => leaving.current();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // a new search, sort, view or the archived view shows different records, so start over
  useEffect(() => {
    setPicked(new Set());
    setAllMatching(false);
    setSelectMode(false);
    lastPicked.current = null;
  }, [debounced, archived, quickFilters, searchGroups, sorts, activeViewId]);

  const shown = data?.results ?? [];
  const pickedCount = shown.filter((r) => picked.has(r.id)).length;
  const allPicked = shown.length > 0 && pickedCount === shown.length;
  const picking = isMobile && (selectMode || picked.size > 0);
  const total = data?.total ?? 0;
  const capped = !!data?.total_capped;
  // how many records an action would change
  const pickedTotal = allMatching ? total : picked.size;

  // what the bulk actions work on: the ticked rows, or after "Select all"
  // the table's search, which the server runs as a job
  const pickedTarget: BulkTarget = allMatching
    ? {
      count: total,
      search: {
        query: debounced || undefined,
        status: archived ? 'archived' : undefined,
        filter_groups: searchGroups.length
          ? searchGroups.map((g) => ({ filters: [...quickFilters, ...g.filters] }))
          : quickFilters.length ? [{ filters: quickFilters }] : undefined
      }
    }
    : { ids: [...picked] };
  // lists hold the records of other objects; a list of lists isn't offered
  const canList = object !== 'lists' && objectByName.has('lists');
  // the table's search as it stands, for "Save as list"
  const tableSearch = {
    query: debounced || undefined,
    status: archived ? 'archived' : undefined,
    filter_groups: searchGroups.length
      ? searchGroups.map((g) => ({ filters: [...quickFilters, ...g.filters] }))
      : quickFilters.length ? [{ filters: quickFilters }] : undefined
  };

  // Selects every match. Actions say how many records they change, so a total
  // that stopped at 10,000+ is counted in full first; picking other rows or
  // searching again meanwhile drops the request.
  const selectAllAsk = useRef(0);
  useEffect(() => { selectAllAsk.current++; }, [picked]);
  async function selectAllMatching() {
    if (!capped) return setAllMatching(true);
    const ask = ++selectAllAsk.current;
    const key = countedSearch.current;
    setCountingAll(true);
    try {
      const r = await api<{ total: number }>('QUERY', `/v1/objects/${object}/search`, { ...tableSearch, count: 'exact', properties: ['name'] });
      if (ask !== selectAllAsk.current || key !== countedSearch.current) return;
      setData((prev) => prev && { ...prev, total: r.total, total_capped: undefined });
      setAllMatching(true);
    } catch (err) {
      toast((err as Error).message);
    } finally {
      setCountingAll(false);
    }
  }

  // bulk jobs running on the server for this object (started here, or still
  // going from before), checked every 2 s until they finish
  const [jobs, setJobs] = useState<BulkJob[]>([]);
  useEffect(() => {
    let cancelled = false;
    setJobs([]);
    api<{ results: BulkJob[] }>('GET', `/v1/bulk-jobs?object=${object}&open=1`)
      .then((r) => !cancelled && setJobs(r.results))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [object]);
  const openJobs = jobs.filter((j) => JOB_OPEN.includes(j.status)).map((j) => j.id).join(',');
  useEffect(() => {
    if (!openJobs) return;
    const timer = setInterval(async () => {
      const latest = (await Promise.all(openJobs.split(',').map((id) => api<BulkJob>('GET', `/v1/bulk-jobs/${id}`).catch(() => null))))
        .filter((j): j is BulkJob => !!j);
      // finished jobs leave the bar, except a failure, which stays until dismissed
      setJobs((prev) => prev
        .map((j) => latest.find((l) => l.id === j.id) ?? j)
        .filter((j) => JOB_OPEN.includes(j.status) || j.status === 'failed'));
      for (const j of latest) if (!JOB_OPEN.includes(j.status)) jobFinished(j);
    }, 2000);
    return () => clearInterval(timer);
  }, [openJobs]); // eslint-disable-line react-hooks/exhaustive-deps

  function jobStarted(job: BulkJob) {
    setBulk(null);
    clearPicked();
    setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
  }

  // each finished job is reported once (the poll and Stop can both see it end)
  const jobsReported = useRef(new Set<string>());
  function jobFinished(job: BulkJob) {
    if (jobsReported.current.has(job.id)) return;
    jobsReported.current.add(job.id);
    const noun = (n: number) => `${n.toLocaleString()} ${(n === 1 ? schema?.label_singular : schema?.label_plural)?.toLowerCase() ?? 'records'}`;
    const skipped = job.skipped ? `, ${job.skipped.toLocaleString()} skipped` : '';
    if (job.status === 'completed') toast(`${noun(job.done)} ${JOB_DONE[job.action]}${skipped}`);
    else if (job.status === 'cancelled') toast(`Stopped after ${noun(job.done)} ${JOB_DONE[job.action]}`);
    fetchPage();
  }

  async function cancelJob(job: BulkJob) {
    const ok = await confirmDialog(`The ${job.done.toLocaleString()} records already changed stay changed.`, { title: 'Stop this change?', confirmLabel: 'Stop' });
    if (!ok) return;
    try {
      const j = await api<BulkJob>('POST', `/v1/bulk-jobs/${job.id}/cancel`);
      setJobs((prev) => prev.filter((p) => p.id !== j.id));
      jobFinished(j);
    } catch (err) {
      toast((err as Error).message);
    }
  }

  function togglePick(id: string) {
    setAllMatching(false);
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function clearPicked() {
    setPicked(new Set());
    setAllMatching(false);
    setSelectMode(false);
  }

  // a long press on a card starts picking with that card
  function pressStart(e: React.TouchEvent, id: string) {
    const t = e.touches[0];
    clearTimeout(press.current.timer);
    press.current = {
      fired: false, x: t.clientX, y: t.clientY,
      timer: setTimeout(() => {
        press.current.fired = true;
        navigator.vibrate?.(10);
        setSelectMode(true);
        togglePick(id);
      }, LONG_PRESS_MS)
    };
  }
  function pressMove(e: React.TouchEvent) {
    const t = e.touches[0];
    if (Math.abs(t.clientX - press.current.x) > 10 || Math.abs(t.clientY - press.current.y) > 10) clearTimeout(press.current.timer);
  }
  function pressEnd() {
    clearTimeout(press.current.timer);
  }

  function pickAll() {
    setPicked(allPicked ? new Set() : new Set(shown.map((r) => r.id)));
    setAllMatching(false);
    lastPicked.current = null;
  }

  // shift-click ticks or unticks every row between this one and the last one clicked
  function pickRow(e: React.MouseEvent<HTMLInputElement>, row: number) {
    const on = e.currentTarget.checked;
    setAllMatching(false);
    const from = e.shiftKey && lastPicked.current !== null ? Math.min(lastPicked.current, row) : row;
    const to = e.shiftKey && lastPicked.current !== null ? Math.max(lastPicked.current, row) : row;
    setPicked((prev) => {
      const next = new Set(prev);
      for (const r of shown.slice(from, to + 1)) {
        if (on) next.add(r.id);
        else next.delete(r.id);
      }
      return next;
    });
    lastPicked.current = row;
  }

  // for rows not drawn again since (MemoRow): the rows as they are now
  const pickRowNow = useRef(pickRow);
  pickRowNow.current = pickRow;

  const [restoring, setRestoring] = useState(false);
  async function restorePicked() {
    setRestoring(true);
    setError(null);
    try {
      const res = await runBulk(object, pickedTarget, 'restore', {}, true);
      if ('job' in res) return jobStarted(res.job);
      const ids = res.ids;
      bulkDone(ids.length === 1 ? 'Restored' : `${ids.length.toLocaleString()} restored`, true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRestoring(false);
    }
  }

  function bulkDone(message: string, clear: boolean) {
    setBulk(null);
    if (clear) clearPicked();
    toast(message);
    fetchPage();
  }

  // persist column/sort changes to the view when the user may edit it
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // changes waiting for the timer, merged so a quick second change doesn't drop the first
  const pendingSave = useRef<{ columns?: Column[]; sorts?: Sort[]; filter_groups?: FilterGroup[] }>({});
  function changeView(next: { columns?: Column[]; sorts?: Sort[]; filter_groups?: FilterGroup[] }) {
    changedByHand.current = true;
    if (next.columns) setColumns(next.columns);
    if (next.sorts) setSorts(next.sorts);
    if (!activeView) return;
    if (!activeView.editable) {
      setDirty(true);
      return;
    }
    pendingSave.current = { ...pendingSave.current, ...next };
    const viewIdNow = activeView.id;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      const body = pendingSave.current;
      pendingSave.current = {};
      const updated = await api<View>('PATCH', `/v1/ui/views/${viewIdNow}`, body).catch(() => null);
      if (updated) setViews((vs) => vs.map((v) => (v.id === updated.id ? updated : v)));
    }, 400);
  }

  // a filter on associated records can be limited to one association label:
  // the pair's labels, named from this object's side (as association columns)
  function filterLabelOptions(otherName: string): { value: string; label: string }[] {
    const other = objectByName.get(otherName);
    if (!schema || !other) return [];
    const self = schema.object_type_id;
    return labels
      .filter((l) => !l.is_default)
      .filter((l) => {
        const pair = [l.from_object_type, l.to_object_type];
        if (!pair.includes(other.object_type_id) || !pair.includes(self)) return false;
        return other.object_type_id !== self || l.from_object_type === l.to_object_type;
      })
      .map((l) => ({ value: l.id, label: associationColumnLabel({ object: otherName, label_id: l.id }, other, labels, schema.api_name, objectByName) }));
  }

  // A finished condition on one of this object's own properties (not a
  // associated object's) that wasn't in the filters before adds that property as
  // a column, unless the table already shows it.
  function withFilterColumns(cols: Column[], groups: FilterGroup[], before: FilterGroup[]): Column[] {
    const own = (gs: FilterGroup[]) => gs.flatMap((g) => g.filters.filter((f) => !f.association).map((f) => f.property));
    const had = new Set(own(before));
    const shown = new Set(cols.flatMap((c) => (c.type === 'property' ? [c.property] : [])));
    const add = [...new Set(own(groups))]
      .filter((p) => !had.has(p) && !shown.has(p) && !!schema?.properties.some((x) => x.api_name === p));
    return add.length ? [...cols, ...add.map((property) => ({ type: 'property' as const, property }))] : cols;
  }

  // the panel's edits apply at once; finished conditions are saved with the view
  function changeFilters(next: FilterGroup[]) {
    changedByHand.current = true;
    setFilterGroups(next);
    const done = completeGroups(next, filterFields);
    const before = completeGroups(filterGroups, filterFields);
    if (JSON.stringify(done) === JSON.stringify(before)) return;
    const cols = withFilterColumns(columns, done, before);
    changeView(cols === columns ? { filter_groups: done } : { filter_groups: done, columns: cols });
  }

  // The finished filters also live in ?filters=, so a refresh, a copied link
  // and the back button keep them. Replaced, not pushed, like the search.
  // Empty filters leave it out, unless the view has saved ones (then
  // "filters=[]" says "none" rather than "the view's").
  const filterUrlValue = useMemo(() => {
    if (!activeView) return null;
    const done = searchGroups.length ? completeGroups(filterGroups, filterFields) : [];
    if (done.length) return filterParam(done);
    return (activeView.filter_groups ?? []).length ? '[]' : null;
  }, [searchKey, activeView?.id, JSON.stringify(activeView?.filter_groups ?? [])]); // eslint-disable-line react-hooks/exhaustive-deps
  const urlFilters = searchParams.get('filters');
  const syncedFilters = useRef<string | null>(urlFilters);
  useEffect(() => {
    // fields still loading would drop their conditions from the address
    if (appliedViewId !== activeView?.id || filtersWaiting || filterUrlValue === syncedFilters.current) return;
    syncedFilters.current = filterUrlValue;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (filterUrlValue === null) next.delete('filters');
      else next.set('filters', filterUrlValue);
      return next;
    }, { replace: true });
  }, [filterUrlValue, appliedViewId, filtersWaiting]); // eslint-disable-line react-hooks/exhaustive-deps
  // the address changed from outside (back button, a pasted link)
  useEffect(() => {
    if (urlFilters === syncedFilters.current || !activeView) return;
    syncedFilters.current = urlFilters;
    const fromUrl = parseFilterParam(urlFilters);
    if (fromUrl) setColumns((cols) => withFilterColumns(cols, fromUrl, filterGroups));
    setFilterGroups(fromUrl ?? activeView.filter_groups ?? []);
  }, [urlFilters]); // eslint-disable-line react-hooks/exhaustive-deps

  // Drag a header's right edge to resize; the width is saved on mouse up.
  function startResize(e: React.MouseEvent, i: number) {
    e.preventDefault();
    e.stopPropagation();
    const th = (e.currentTarget as HTMLElement).closest('th')!;
    const startX = e.clientX;
    const startWidth = th.getBoundingClientRect().width;
    // Pin every column at its current width so only this one moves; the filler
    // column at the end takes up (or gives back) the leftover space.
    const measured = new Map<number, number>();
    th.parentElement?.querySelectorAll<HTMLElement>('th[data-col]').forEach((el) => measured.set(Number(el.dataset.col), Math.round(el.getBoundingClientRect().width)));
    const pinned = columns.map((c, j) => (measured.has(j) ? { ...c, width: measured.get(j)! } : c));
    let latest = columns;
    changedByHand.current = true;
    const onMove = (ev: MouseEvent) => {
      const width = Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + ev.clientX - startX)));
      latest = pinned.map((c, j) => (j === i ? { ...c, width } : c));
      setColumns(latest);
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.classList.remove('dg-resizing');
      if (latest !== columns) changeView({ columns: latest });
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    document.body.classList.add('dg-resizing');
  }

  // Drag a header's grip to move the column (mouse events, like resizing: HTML5
  // drag and drop did not drop reliably). While moving, a copy of the header
  // follows the pointer, the column is tinted and a line down the table shows
  // where it lands; no line while it would stay where it is.
  function startMove(e: React.MouseEvent, i: number) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const th = (e.currentTarget as HTMLElement).closest('th')!;
    const row = th.closest('tr')!;
    const table = th.closest('table')!;
    const box = th.getBoundingClientRect();
    const grabX = e.clientX - box.left;
    const startX = e.clientX;
    let moving = false;
    let at: number | null = null;
    let ghost: HTMLElement | null = null;
    let line: HTMLElement | null = null;
    const onMove = (ev: MouseEvent) => {
      if (!moving && Math.abs(ev.clientX - startX) < 4) return;
      if (!moving) {
        moving = true;
        dragFrom.current = i;
        setMovingCol(i);
        document.body.classList.add('dg-moving');
        ghost = document.createElement('div');
        ghost.className = 'dg-ghost';
        ghost.textContent = th.querySelector('.dg-label')?.textContent ?? '';
        Object.assign(ghost.style, { top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
        line = document.createElement('div');
        line.className = 'dg-drop-line';
        document.body.append(ghost, line);
      }
      ghost!.style.left = `${ev.clientX - grabX}px`;
      // the first header whose middle is right of the pointer; past them all, the end
      const heads = [...row.querySelectorAll<HTMLElement>('th[data-col]')];
      let next = columns.length;
      let edge = heads.length ? heads[heads.length - 1].getBoundingClientRect().right : 0;
      for (const h of heads) {
        const r = h.getBoundingClientRect();
        if (ev.clientX < r.left + r.width / 2) {
          next = Number(h.dataset.col);
          edge = r.left;
          break;
        }
      }
      at = next === i || next === i + 1 ? null : next;
      // the line runs down the visible part of the table
      const t = table.getBoundingClientRect();
      const scroller = table.parentElement!;
      const v = scroller.getBoundingClientRect();
      const top = Math.max(t.top, v.top);
      Object.assign(line!.style, {
        display: at === null ? 'none' : 'block',
        left: `${edge - 1}px`, top: `${top}px`, height: `${Math.max(0, Math.min(t.bottom, v.bottom) - top)}px`
      });
      setDropAt(at);
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.classList.remove('dg-moving');
      ghost?.remove();
      line?.remove();
      dragFrom.current = null;
      setMovingCol(null);
      setDropAt(null);
      if (moving && at !== null) changeView({ columns: moveTo(columns, i, at) });
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  // drag handle, drop target and resize handle shared by every header cell
  function headerProps(i: number) {
    return {
      className: `${i === 0 ? 'lead-col' : ''}${dropAt === i ? ' drop-before' : ''}${dropAt === columns.length && i === columns.length - 1 ? ' drop-after' : ''}${movingCol === i ? ' dg-moving-col' : ''}`,
      'data-col': i,
      style: widthStyle(columns[i])
    };
  }
  function headerHandles(i: number) {
    return (
      <>
        <span className="dg-grip" title="Drag to move column" onMouseDown={(e) => startMove(e, i)} onClick={(e) => e.stopPropagation()}>
          <GripVertical size={12} />
        </span>
        <span className="dg-resize" onMouseDown={(e) => startResize(e, i)} onClick={(e) => e.stopPropagation()} title="Drag to resize" />
      </>
    );
  }

  function startEdit(e: React.MouseEvent, record: CrmRecord, property: Property, group?: AddressGroup) {
    setSel(null);
    setEditing({ record, property, group, rect: (e.currentTarget as HTMLElement).closest('td')!.getBoundingClientRect() });
  }

  // ---- cell selection: drag over cells, then copy them as TSV like a spreadsheet

  const bounds = sel && {
    r0: Math.min(sel.anchor.row, sel.focus.row), r1: Math.max(sel.anchor.row, sel.focus.row),
    c0: Math.min(sel.anchor.col, sel.focus.col), c1: Math.max(sel.anchor.col, sel.focus.col)
  };
  const isSelected = (row: number, col: number) => !!bounds && row >= bounds.r0 && row <= bounds.r1 && col >= bounds.c0 && col <= bounds.c1;

  // row and column positions change on reload, sort, search and column edits
  useEffect(() => setSel(null), [data?.results.length, sorts, debounced, columns]);

  function cellText(r: CrmRecord, c: Column, col: number, forCopy = true): string {
    if (c.type === 'association') return associatedItems(r, c).map((a) => displayName(a.properties, a.id)).join(', ');
    if (c.type === 'address') {
      const g = groupOfColumn(c);
      return g && schema ? addressLine(g, (n) => {
        const p = schema.properties.find((x) => x.api_name === n);
        return p ? formatValue(p, r.properties[n]) : '';
      }) : '';
    }
    const prop = schema?.properties.find((p) => p.api_name === c.property);
    if (!prop) return '';
    if (prop.api_name === 'name') return recordName(r);
    // a leading ' keeps spreadsheets from reading "+1 437-222-0321" as a formula or number
    if (prop.type === 'phone') {
      const text = formatValue(prop, r.properties[prop.api_name]);
      return text && forCopy ? `'${text}` : text;
    }
    // copies keep raw values (a byte count, a list's stored filters) so they paste back
    const readable = forCopy ? null : readableValue(prop, r.properties[prop.api_name]);
    if (readable !== null) return readable;
    return formatValue(prop, r.properties[prop.api_name]) || (col === 0 ? recordName(r) : '');
  }

  // Values that the generic formatting shows as raw data: a file's size in
  // bytes ("302 KB" instead of "302,041"), and a list's object, filters and
  // member columns (words, not lowercase names or JSON). null: show as usual.
  function readableValue(prop: Property, value: unknown): string | null {
    // a list with no saved member columns shows the standard ones
    if (object === 'lists' && prop.api_name === 'member_columns' && (value === null || value === undefined || value === '')) {
      return 'Standard columns';
    }
    if (value === null || value === undefined || value === '') return null;
    if (object === 'files' && prop.api_name === 'size_bytes') return formatBytes(Number(value));
    if (object !== 'lists') return null;
    if (prop.api_name === 'list_object') return objectByName.get(String(value))?.label_plural ?? String(value);
    if (prop.api_name === 'definition') {
      const def = parseDefinitionText(typeof value === 'string' ? value : JSON.stringify(value));
      const n = def.groups.reduce((sum, g) => sum + g.conditions.length, 0);
      if (n === 0) return 'No filters';
      const groups = def.groups.length > 1 ? ` in ${def.groups.length} groups` : '';
      return `${n} ${n === 1 ? 'filter' : 'filters'}${groups}`;
    }
    if (prop.api_name === 'member_columns') {
      try {
        const cols = JSON.parse(typeof value === 'string' ? value : JSON.stringify(value));
        if (!Array.isArray(cols) || cols.length === 0) return 'Standard columns';
        // Name always shows first, so it counts on top of the saved ones
        return `Name and ${cols.length} more ${cols.length === 1 ? 'column' : 'columns'}`;
      } catch {
        return 'Standard columns';
      }
    }
    return null;
  }

  useEffect(() => {
    const onUp = () => {
      selecting.current = false;
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (!t.closest?.('.data-grid tbody')) setSel(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !editing && setSel(null);
    const onCopy = (e: ClipboardEvent) => {
      if (!sel || !bounds || !data || editing) return;
      const active = document.activeElement;
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return;
      if (window.getSelection()?.isCollapsed === false) return; // ordinary text selection elsewhere
      const cols = columns.slice(bounds.c0, bounds.c1 + 1);
      const rows = data.results.slice(bounds.r0, bounds.r1 + 1).map((r) => cols.map((c, k) => cellText(r, c, bounds.c0 + k)));
      e.preventDefault();
      e.clipboardData?.setData('text/plain', rows.map((l) => l.map(tsvField).join('\t')).join('\n'));
    };
    document.addEventListener('mouseup', onUp);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    document.addEventListener('copy', onCopy);
    return () => {
      document.removeEventListener('mouseup', onUp);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('copy', onCopy);
    };
  });

  // props shared by every body cell: width, selection and editing state
  function cellProps(row: number, col: number, c: Column, extra: string[] = []) {
    const classes = [...extra];
    if (col === 0) classes.push('lead-col'); // stays in view when the table scrolls sideways
    if (col === movingCol) classes.push('dg-moving-col');
    if (isSelected(row, col)) classes.push('selected');
    if (sel && sel.anchor.row === row && sel.anchor.col === col) classes.push('sel-anchor');
    return {
      className: classes.join(' ') || undefined,
      style: widthStyle(c),
      onMouseDown: (e: React.MouseEvent) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest('.dg-edit')) return;
        e.preventDefault(); // no text selection; links still open on click
        (document.activeElement as HTMLElement | null)?.blur();
        selecting.current = true;
        const here = { row, col };
        setSel((s) => (e.shiftKey && s ? { anchor: s.anchor, focus: here } : { anchor: here, focus: here }));
      },
      onMouseEnter: () => {
        if (selecting.current) setSel((s) => s && { ...s, focus: { row, col } });
      }
    };
  }

  function editButton(r: CrmRecord, prop: Property) {
    return (
      <button className="dg-edit" onClick={(e) => startEdit(e, r, prop)} aria-label={`Edit ${prop.label.toLowerCase()}`} title={`Edit ${prop.label.toLowerCase()}`} />
    );
  }

  // after lines change (edited amount figures, deleted), their deals, quotes, ...
  // are offered the new line totals as their amounts
  async function offerForLines(ids: string[]) {
    if (object !== 'lines' || ids.length === 0) return;
    try {
      const parents = await parentsOfLines(ids);
      const n = await offerAmountUpdates(parents, (o) => objectByName.get(o)?.label_singular ?? o);
      if (n) toast(n === 1 ? 'Amount updated' : `${n} amounts updated`);
    } catch (err) {
      toast((err as Error).message);
    }
  }

  function recordSaved(updated: CrmRecord) {
    const before = data?.results.find((r) => r.id === updated.id);
    // only fields shown in the table can be edited here, so only those are compared
    const changed = AMOUNT_FIELDS.some((f) => before && f in before.properties && String(before.properties[f] ?? '') !== String(updated.properties[f] ?? ''));
    if (changed) void offerForLines([updated.id]);
    setData((prev) =>
      prev && { ...prev, results: prev.results.map((r) => (r.id === updated.id ? { ...r, properties: { ...r.properties, ...updated.properties } } : r)) }
    );
  }

  function clickHeader(property: string) {
    const prop = schema?.properties.find((p) => p.api_name === property);
    if (!prop || (prop.type === 'dropdown' && prop.options.single_value !== true) || prop.type === 'file') return;
    // clicks cycle: the property's usual direction, the other one, then no sort
    // (the table's own order, newest first), so a sort can always be taken off
    const current = sorts[0]?.property === property ? sorts[0].direction : null;
    const first = defaultSortDirection(prop);
    if (!current) changeView({ sorts: [{ property, direction: first }] });
    else if (current === first) changeView({ sorts: [{ property, direction: current === 'asc' ? 'desc' : 'asc' }] });
    else clearSort();
  }

  // no sort of the person's own: back to newest first, the order every table
  // starts with (an empty sort would mean oldest first on the server)
  function clearSort() {
    changeView({ sorts: DEFAULT_SORTS });
  }

  // The default tab (the first shared view, "All contacts") is meant to show
  // every record. Filters, a sort and column widths save into it silently, so
  // whenever it no longer matches its built-in state (no filters, newest first,
  // standard widths) the toolbar offers "Reset view". A shared view this user
  // can't change (dirty) resets to how it was saved.
  const defaultViewId = views.filter((v) => v.owner === null).reduce<number | undefined>((min, v) => (min === undefined || v.id < min ? v.id : min), undefined);
  const onDefaultTab = !!activeView && activeView.id === defaultViewId;
  const plainSort = sorts.length === 0 || (sorts.length === 1 && sorts[0].property === DEFAULT_SORTS[0].property && sorts[0].direction === DEFAULT_SORTS[0].direction);
  const canReset = onDefaultTab
    ? filterGroups.length > 0 || !plainSort || columns.some((c) => c.width !== undefined)
    : dirty;
  function resetView() {
    if (!activeView) return;
    if (!onDefaultTab) {
      setColumns(activeView.columns);
      setSorts(activeView.sorts);
      setFilterGroups(activeView.filter_groups ?? []);
      setDirty(false);
      return;
    }
    setFilterGroups([]);
    changeView({
      filter_groups: [],
      sorts: DEFAULT_SORTS,
      columns: columns.map(({ width: _width, ...c }) => c as Column)
    });
  }

  async function saveViewDialog() {
    if (!viewDialog || !viewDialogReady) return;
    if (viewDialog.mode === 'create') {
      const created = await api<View>('POST', '/v1/ui/views', { object, name: viewDialog.name.trim(), columns, sorts, filter_groups: completeGroups(filterGroups, filterFields) });
      setViews((vs) => [...vs, created]);
      showView(created.id);
    } else if (activeView) {
      const updated = await api<View>('PATCH', `/v1/ui/views/${activeView.id}`, { name: viewDialog.name.trim() });
      setViews((vs) => vs.map((v) => (v.id === updated.id ? updated : v)));
    }
    setViewDialog(null);
  }

  async function deleteView(view: View) {
    if (!(await confirmDialog(`The view "${view.name}" will be deleted. The records in it are not affected.`, { title: 'Delete this view?', confirmLabel: 'Delete', danger: true }))) return;
    await api('DELETE', `/v1/ui/views/${view.id}`);
    const rest = views.filter((v) => v.id !== view.id);
    setViews(rest);
    showView(rest[0]?.id);
    toast('View deleted');
  }

  // View tabs reorder by dragging a tab (or Move left / Move right in its
  // menu), saved as each view's position. Only views this user may change
  // move: when every view is theirs to change the whole strip is renumbered;
  // otherwise shared views they can't change keep their places and their own
  // views swap among the remaining places.
  const [tabDrag, setTabDrag] = useState<{ from: number; over: number | null } | null>(null);
  async function moveView(from: number, to: number) {
    if (from === to || !views[from]?.editable || to < 0 || to >= views.length) return;
    let next: View[];
    if (views.every((v) => v.editable)) {
      const order = [...views];
      const [moved] = order.splice(from, 1);
      order.splice(to, 0, moved);
      next = order.map((v, i) => ({ ...v, position: i + 1 }));
    } else {
      const slots = views.map((v, i) => (v.editable ? i : -1)).filter((i) => i >= 0);
      const own = slots.map((i) => views[i]);
      const fromK = slots.indexOf(from);
      // the place of theirs nearest where the tab was dropped
      const toK = slots.reduce((best, i, k) => (Math.abs(i - to) < Math.abs(slots[best] - to) ? k : best), 0);
      if (fromK === toK) return;
      const [moved] = own.splice(fromK, 1);
      own.splice(toK, 0, moved);
      const positions = slots.map((i) => views[i].position);
      next = [...views];
      slots.forEach((i, k) => { next[i] = { ...own[k], position: positions[k] }; });
    }
    const changed = next.filter((v) => views.find((o) => o.id === v.id)?.position !== v.position);
    setViews(next);
    try {
      await Promise.all(changed.map((v) => api<View>('PATCH', `/v1/ui/views/${v.id}`, { position: v.position })));
    } catch (err) {
      toast((err as Error).message);
      api<{ results: View[] }>('GET', `/v1/ui/views?object=${object}`).then((r) => setViews(r.results)).catch(() => undefined);
    }
  }

  const summary = objectByName.get(object);
  if (error && !schema) return <div className="page"><div className="error">{error}</div></div>;
  if (!schema || !summary) return <div className="page muted"><Loading /></div>;
  const Icon = objectIcon(object);
  const plural = schema.label_plural.toLowerCase();
  const singular = schema.label_singular.toLowerCase();

  // the table's 3-dot menu: switches between the active records and the archived ones
  // (?status=archived); the user prefers this to a labelled toggle. On phones it also holds Edit columns.
  const binToggle = (
    <Menu
      align="right"
      trigger={(toggle) => (
        <button className="btn icon-only table-more" onClick={toggle} aria-label="More options">
          <EllipsisVertical size={16} />
        </button>
      )}
    >
      {(close) => (
        <>
          {isMobile && <button onClick={() => { close(); setShowColumns(true); }}><Columns3 size={15} /> Edit columns</button>}
          <button onClick={() => { close(); showArchived(!archived); }}>
            {archived ? <RotateCcw size={15} /> : <Archive size={15} />}
            {archived ? `View active ${plural}` : `View archived ${plural} only`}
          </button>
        </>
      )}
    </Menu>
  );
  // the default tab no longer shows every record: put it back
  const resetButton = canReset && (
    <button type="button" className={`btn ghost table-reset${isMobile ? ' icon-only' : ''}`} onClick={resetView}
      aria-label={isMobile ? 'Reset view' : undefined}
      title={onDefaultTab ? `Back to every ${singular}: no filters, newest first, standard column widths` : 'Back to the view as it was saved'}>
      <RotateCcw size={14} />{!isMobile && ' Reset view'}
    </button>
  );

  // files are uploaded rather than created: a file record without bytes is no use
  const createButton = object === 'files' ? (
    <FileUploadButton
      iconOnly={isMobile}
      onError={setError}
      onUploaded={(ids) => {
        if (ids.length === 1) {
          navigate(`/objects/files/${ids[0]}`);
          return;
        }
        toast(`${ids.length} files uploaded`);
        fetchPage();
      }}
    />
  ) : (
    <button className={`btn primary${isMobile ? ' icon-only' : ''}`} onClick={() => setShowCreate(true)}
      aria-label={isMobile ? `Create ${singular}` : undefined} title={isMobile ? `Create ${singular}` : undefined}>
      <Plus size={16} />{!isMobile && ` Create ${singular}`}
    </button>
  );
  // phones: the view's columns, minus the name, sortable from the Sort menu or shown on the cards
  const sortable = [...new Map(columns.flatMap((c) => {
    if (c.type !== 'property') return [];
    const p = schema.properties.find((x) => x.api_name === c.property);
    return p && !(p.type === 'dropdown' && p.options.single_value !== true) && p.type !== 'file' ? [[p.api_name, p] as const] : [];
  })).values()];
  const cardField = (c: Column, index: number): { column: Column; index: number; label: string }[] => {
    if (c.type === 'association') {
      const other = objectByName.get(c.object);
      return other ? [{ column: c, index, label: associationColumnLabel(c, other, labels, object, objectByName) }] : [];
    }
    if (c.type === 'address') {
      const g = groupOfColumn(c);
      return g ? [{ column: c, index: Math.max(index, 1), label: groupLabel(g) }] : [];
    }
    const p = schema.properties.find((x) => x.api_name === c.property);
    return p && !NAME_PARTS.has(p.api_name) && !(HIDDEN_PROPS[object]?.includes(p.api_name)) ? [{ column: c, index: Math.max(index, 1), label: p.label }] : [];
  };
  const cardColumns = columns.flatMap(cardField).slice(0, CARD_FIELDS);
  const searchedFields = schema.search_properties.map((n) => schema.properties.find((p) => p.api_name === n)?.label.toLowerCase() ?? n).join(', ');
  // for the no-results message: the panel's filters plus the quick filters by the search
  const allFilters = filterCount + quickFilters.length;
  const filtersWord = allFilters === 1 ? 'the filter' : `the ${allFilters} filters`;
  function clearAllFilters() {
    if (filterGroups.length) changeFilters([]);
    if (quickFilters.length) {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        for (const f of quickFilters) next.delete(f.property);
        return next;
      }, { replace: true });
    }
  }

  return (
    <div className="page table-page">
      <header className="table-head">
        <div className="table-title">
          <Icon size={20} strokeWidth={1.75} aria-hidden />
          <h1>{schema.label_plural}</h1>
          {data && data.total !== null && <span className="table-count">{totalText(data.total, data.total_capped)} {data.total === 1 ? 'record' : 'records'}</span>}
          {data && reloading && <Loading inline label="Updating results…" className="table-count-loading" />}
        </div>
        <div className="table-head-actions">
          {object === 'contacts' && <Link className="btn" to="/scan"><IdCard size={16} /> Scan card</Link>}
          {/* imports and exports are desktop work: hidden on phones */}
          {!isMobile && schema.permissions.create && can(me, 'import') && !NO_IMPORT.includes(object) && (
            <button className="btn" onClick={() => setShowImport(true)}><Upload size={16} /> Import</button>
          )}
          {!isMobile && can(me, 'export') && <button className="btn" onClick={() => setShowExport(true)}><Download size={16} /> Export</button>}
          {createButton}
        </div>
      </header>
      {MCP_KINDS.includes(object as McpKind) && <McpNotice kind={object as McpKind} className="table-notice" />}

      <nav className="view-tabs" aria-label="Views">
        {views.map((v, vi) => (
          <div key={v.id}
            className={`view-tab${v.id === activeView?.id ? ' active' : ''}${tabDrag?.from === vi ? ' dragging' : ''}${tabDrag && tabDrag.over === vi && tabDrag.from !== vi ? (tabDrag.from < vi ? ' drop-after' : ' drop-before') : ''}`}
            draggable={v.editable && !isMobile}
            title={v.editable && !isMobile ? 'Drag to reorder' : undefined}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', String(v.id));
              setTabDrag({ from: vi, over: null });
            }}
            onDragOver={(e) => {
              if (!tabDrag) return;
              e.preventDefault();
              if (tabDrag.over !== vi) setTabDrag({ ...tabDrag, over: vi });
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (tabDrag) void moveView(tabDrag.from, vi);
              setTabDrag(null);
            }}
            onDragEnd={() => setTabDrag(null)}>
            <button className="view-tab-name" onClick={() => showView(v.id)} aria-current={v.id === activeView?.id ? 'page' : undefined}>{v.name}</button>
            {v.id === activeView?.id && (
              <Menu
                align="left"
                trigger={(toggle) => (
                  <button className="icon-btn view-tab-menu" onClick={toggle} aria-label="View options">
                    <EllipsisVertical size={14} />
                  </button>
                )}
              >
                {(close) => (
                  <>
                    <button onClick={() => { close(); setViewDialog({ mode: 'create', name: `${v.name} copy` }); }}>Save as new view</button>
                    {v.editable && <button onClick={() => { close(); setViewDialog({ mode: 'rename', name: v.name }); }}>Rename</button>}
                    {/* the keyboard's way to reorder (dragging is the mouse's) */}
                    {v.editable && vi > 0 && <button onClick={() => { close(); void moveView(vi, vi - 1); }}>Move left</button>}
                    {v.editable && vi < views.length - 1 && <button onClick={() => { close(); void moveView(vi, vi + 1); }}>Move right</button>}
                    {v.editable && views.length > 1 && <button className="danger" onClick={() => { close(); deleteView(v); }}>Delete</button>}
                  </>
                )}
              </Menu>
            )}
          </div>
        ))}
        <button className="btn small ghost view-tab-add" onClick={() => setViewDialog({ mode: 'create', name: '' })}>
          <Plus size={14} /> Add view
        </button>
      </nav>

      {jobs.map((job) => {
        const pct = job.total ? Math.floor((job.done + job.skipped) / job.total * 100) : 0;
        const label = schema.label_plural.toLowerCase();
        return (
          <div key={job.id} className={`bulk-job${job.status === 'failed' ? ' failed' : ''}`} role="status">
            {job.status === 'failed' ? (
              <>
                <span className="bulk-job-text">
                  {JOB_VERB[job.action]} {label} stopped after {job.done.toLocaleString()} of {job.total.toLocaleString()}: {job.error}
                </span>
                <button className="icon-btn" aria-label="Dismiss" onClick={() => setJobs((prev) => prev.filter((p) => p.id !== job.id))}><X size={14} /></button>
              </>
            ) : (
              <>
                <Loading inline label={`${JOB_VERB[job.action]} ${label}`} />
                <span className="bulk-job-text">
                  {job.status === 'running'
                    ? `${JOB_VERB[job.action]} ${label}: ${(job.done + job.skipped).toLocaleString()} of ${job.total.toLocaleString()}`
                    : `${JOB_VERB[job.action]} ${label}: finding the records…`}
                  {job.skipped > 0 && <span className="muted"> ({job.skipped.toLocaleString()} skipped)</span>}
                </span>
                <span className="bulk-job-meter" aria-hidden="true"><span style={{ width: `${pct}%` }} /></span>
                <button className="btn small ghost" onClick={() => cancelJob(job)}>Stop</button>
              </>
            )}
          </div>
        );
      })}

      {picked.size > 0 || picking ? (
        <div className="table-toolbar selection-bar" role="region" aria-label="Selected records">
          <span className="selection-count" role="status">{allMatching ? `All ${total.toLocaleString()}` : picked.size.toLocaleString()} selected</span>
          {!allMatching && allPicked && total > picked.size && (
            <button className="btn small ghost" onClick={() => void selectAllMatching()} disabled={countingAll}>
              <CheckCheck size={14} /> {countingAll ? 'Counting…' : `Select all ${totalText(total, capped)}`}
            </button>
          )}
          {archived && schema?.permissions.delete && (
            <button className="btn small ghost" onClick={restorePicked} disabled={restoring || pickedTotal === 0}>
              <RotateCcw size={14} /> {restoring ? 'Restoring…' : 'Restore'}
            </button>
          )}
          {archived && me?.is_admin && (
            <button className="btn small ghost danger-text" onClick={() => setBulk('remove')} disabled={pickedTotal === 0}>
              <Trash2 size={14} /> Delete permanently
            </button>
          )}
          {!archived && schema?.permissions.edit && (
            <button className="btn small ghost" onClick={() => setBulk('edit')} disabled={pickedTotal === 0}>
              <Pencil size={14} /> Edit {pickedTotal.toLocaleString()}
            </button>
          )}
          {!archived && canList && (
            <button className="btn small ghost" onClick={() => setListDialog('add')} disabled={pickedTotal === 0}>
              <ListPlus size={14} /> Add to list
            </button>
          )}
          {!archived && schema?.permissions.delete && (
            <button className="btn small ghost danger-text" onClick={() => setBulk('delete')} disabled={pickedTotal === 0}>
              <Archive size={14} /> Archive
            </button>
          )}
          {isMobile && (
            <button className="btn small ghost" onClick={pickAll} disabled={shown.length === 0}>
              {allPicked ? 'Unselect all' : 'Select all'}
            </button>
          )}
          <button className="btn small ghost selection-clear" onClick={clearPicked}>
            <X size={14} /> {isMobile ? 'Done' : 'Clear selection'}
          </button>
        </div>
      ) : (
        <div className="table-toolbar">
          {/* phones: an icon until tapped. The box stays in the page, hidden, so the tap can focus it
              straight away: iOS only opens the keyboard for a focus made inside the tap itself */}
          {isMobile && !searchOpen && !query && (
            <button type="button" className="btn icon-only table-search-btn"
              onClick={() => { searchInput.current?.focus(); setSearchOpen(true); }}
              aria-label={`Search ${plural}`}>
              <Search size={14} />
            </button>
          )}
          <div className={`table-search${isMobile && !searchOpen && !query ? ' collapsed' : ''}`}>
              <Search size={15} aria-hidden />
              <input ref={searchInput} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Search ${plural}`}
                aria-label={`Search ${plural}`} title={`Searches ${searchedFields}`}
                onFocus={() => { if (isMobile) setSearchOpen(true); }}
                onBlur={() => { if (!query) setSearchOpen(false); }} />
              {(query || (isMobile && searchOpen)) && (
                <button className="icon-btn" onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { setQuery(''); setSearchOpen(false); }} aria-label={query ? 'Clear search' : 'Close search'}>
                  <X size={14} />
                </button>
              )}
            </div>
          {quickProps.map((p) => {
            const picked = searchParams.get(p.api_name) ?? '';
            const textValues = quickTextValues[p.api_name];
            const opts = textValues
              ? [...new Set([...textValues, ...(picked ? [picked] : [])])].map((v) => ({ api_value: v, label: v, record_status: 'active' }))
              : (p.dropdown_options ?? []).filter((o) => o.record_status === 'active' || o.api_value === picked);
            return (
              <Select key={p.api_name} className="table-quick-filter" style={{ width: 180 }} value={picked} aria-label={`Filter by ${p.label.toLowerCase()}`}
                onChange={(v) => setQuick(p.api_name, v)}
                options={[
                  { value: '', label: `Any ${p.label.toLowerCase()}` },
                  ...(me.user && opts.some((o) => o.api_value === me.user!.id) ? [{ value: me.user.id, label: 'Me' }] : []),
                  ...opts.filter((o) => o.api_value !== me.user?.id).map((o) => ({ value: o.api_value, label: o.label }))
                ]} />
            );
          })}
          {/* phones: the quick filters get a row of their own above the buttons (CSS order) */}
          {isMobile && quickProps.length > 0 && <span className="table-toolbar-break" aria-hidden="true" />}
          {/* the button opens and closes the panel; the x beside it clears the filters */}
          <span className={`table-filters${filterCount > 0 ? ' has-clear' : ''}`}>
            <button type="button" className={`btn${isMobile ? ' icon-only' : ''} table-filters-btn`} onClick={() => setShowFilters((v) => !v)}
              aria-label={isMobile ? `Filters${filterCount ? ` (${filterCount})` : ''}` : undefined} aria-expanded={showFilters}>
              <ListFilter size={14} />{!isMobile && ' Filters'}
              {filterCount > 0 && <span className="af-count">{filterCount}</span>}
            </button>
            {filterCount > 0 && (
              <button type="button" className="btn table-filters-clear" onClick={() => changeFilters([])}
                title="Clear filters" aria-label="Clear filters">
                <X size={14} />
              </button>
            )}
          </span>
          {archived && (
            <button type="button" className="table-archived-chip" onClick={() => showArchived(false)} title={`Back to active ${plural}`}>
              <Archive size={13} /> Archived only <X size={13} />
            </button>
          )}
          {resetButton}
          {/* health information columns: show them all for a minute */}
          {schema && columns.some((c) => c.type === 'property' && schema.properties.some((p) => p.api_name === c.property && p.options.phi === true)) && <PhiRevealButton />}
          {dirty && <span className="table-note">Changes aren't saved: this shared view is admin-managed. Use "Save as new view" to keep them.</span>}
          {isMobile ? (
            <div className="table-phone-actions">
              <button className="btn" onClick={() => setSelectMode(true)} disabled={shown.length === 0}>Select</button>
              <Menu
                align="right"
                trigger={(toggle) => (
                  <button className="btn icon-only" onClick={toggle} aria-label="Sort">
                    <ArrowUpDown size={16} />
                  </button>
                )}
              >
                {(close) => (
                  <>
                    <div className="menu-label">Sort by</div>
                    {sortable.map((p) => {
                      const dir = sorts[0]?.property === p.api_name ? sorts[0].direction : null;
                      return (
                        <button key={p.api_name} className={dir ? 'sort-current' : undefined} onClick={() => { close(); clickHeader(p.api_name); }}>
                          <span className="sort-option-label" title={p.description || undefined}>{p.label}</span>
                          {dir && <span className="sort-option-dir">{dir === 'asc' ? <ArrowUp size={13} /> : <ArrowDown size={13} />} {directionWords(p, dir)}</span>}
                        </button>
                      );
                    })}
                    {sortable.length === 0 && <div className="menu-label">Add a column to sort by it.</div>}
                    {!plainSort && (
                      <>
                        <div className="menu-sep" />
                        <button onClick={() => { close(); clearSort(); }}><X size={14} /> Clear sort</button>
                      </>
                    )}
                  </>
                )}
              </Menu>
              {binToggle}
            </div>
          ) : (
            <>
              <button className="btn table-columns" onClick={() => setShowColumns(true)}>
                <Columns3 size={16} /> Edit columns
              </button>
              {binToggle}
            </>
          )}
        </div>
      )}

      {error && <div className="error">{error}</div>}

      <div ref={frame} className={`table-frame${isMobile ? ' cards' : ''}`}>
        {isMobile ? (
          <ul className="record-cards">
            {shown.map((r) => <MemoRow key={r.id} deps={[r, object, schema, columns, labels, addressGroups, objectByName, picking, picked.has(r.id)]} draw={() => {
              const title = recordName(r);
              const on = picked.has(r.id);
              const fields = cardColumns
                .map((f) => ({ label: f.label, text: cellText(r, f.column, f.index, false) }))
                .filter((f) => f.text && f.text !== title);
              const body = (
                <>
                  {picking && <span className="record-card-check" aria-hidden="true">{on && <Check size={14} strokeWidth={3} />}</span>}
                  <span className="record-card-body">
                    <span className="record-card-title">{title}</span>
                    {fields.map((f, k) => (
                      <span key={k} className="record-card-field">
                        <span className="record-card-label">{f.label}</span>
                        <span className="record-card-value">{f.text}</span>
                      </span>
                    ))}
                  </span>
                </>
              );
              const touch = {
                onTouchStart: (e: React.TouchEvent) => pressStart(e, r.id),
                onTouchMove: pressMove,
                onTouchEnd: pressEnd,
                onTouchCancel: pressEnd,
                onContextMenu: (e: React.MouseEvent) => e.preventDefault()
              };
              return (
                <li>
                  {picking ? (
                    <button
                      type="button"
                      className={`record-card${on ? ' picked' : ''}`}
                      aria-pressed={on}
                      {...touch}
                      onClick={() => {
                        if (press.current.fired) press.current.fired = false; // the long press already picked it
                        else togglePick(r.id);
                      }}
                    >
                      {body}
                    </button>
                  ) : (
                    <Link
                      className="record-card"
                      to={`/objects/${object}/${r.id}`}
                      {...touch}
                      onClick={(e) => {
                        if (!press.current.fired) return;
                        press.current.fired = false;
                        e.preventDefault();
                      }}
                    >
                      {body}
                    </Link>
                  )}
                </li>
              );
            }} />)}
          </ul>
        ) : (
          <table className={`data-grid${data && reloading ? ' reloading' : ''}`}>
            <thead>
              <tr>
                <th className="pick-cell">
                  <input
                    type="checkbox"
                    aria-label={`Select all ${shown.length.toLocaleString()} shown`}
                    title={`Select all ${shown.length.toLocaleString()} shown`}
                    checked={allPicked}
                    disabled={shown.length === 0}
                    ref={(el) => {
                      if (el) el.indeterminate = pickedCount > 0 && !allPicked;
                    }}
                    onChange={pickAll}
                  />
                </th>
                {columns.map((c, i) => {
                  if (c.type === 'address') {
                    const g = groupOfColumn(c);
                    if (!g) return null;
                    const hp = headerProps(i);
                    return (
                      <th key={i} {...hp}>
                        {headerHandles(i)}
                        <div className="dg-head">
                          <span className="dg-label" title="Street, city, state/province, zip/postal code and country. Sort or filter by one part (City, Zip/Postal code) instead.">{groupLabel(g)}</span>
                          <ColumnMenu onRemove={() => changeView({ columns: columns.filter((_, j) => j !== i) })} />
                        </div>
                      </th>
                    );
                  }
                  if (c.type === 'association') {
                    const other = objectByName.get(c.object);
                    if (!other) return null;
                    const hp = headerProps(i);
                    return (
                      <th key={i} {...hp}>
                        {headerHandles(i)}
                        <div className="dg-head">
                          <span className="dg-label">{associationColumnLabel(c, other, labels, object, objectByName)}</span>
                          <ColumnMenu onRemove={() => changeView({ columns: columns.filter((_, j) => j !== i) })} />
                        </div>
                      </th>
                    );
                  }
                  const prop = schema.properties.find((p) => p.api_name === c.property);
                  if (!prop) return null;
                  const sorted = sorts[0]?.property === prop.api_name ? sorts[0].direction : null;
                  const hp = headerProps(i);
                  return (
                    <th key={i} {...hp} className={`${hp.className}${sorted ? ' sorted' : ''}${i > 0 && isNumeric(prop) ? ' num' : ''}`} aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}>
                      {headerHandles(i)}
                      <div className="dg-head">
                        <button className="dg-sort" onClick={() => clickHeader(prop.api_name)}>
                          <span className="dg-label" title={prop.description || undefined}>{prop.label}</span>
                          {sorted === 'asc' ? <ArrowUp size={13} /> : sorted === 'desc' ? <ArrowDown size={13} /> : <ArrowUpDown size={13} className="dg-sort-idle" />}
                        </button>
                        <ColumnMenu
                          sorted={sorted}
                          onSort={(direction) => changeView({ sorts: [{ property: prop.api_name, direction }] })}
                          onClearSort={plainSort ? undefined : clearSort}
                          onRemove={() => changeView({ columns: columns.filter((_, j) => j !== i) })}
                        />
                      </div>
                    </th>
                  );
                })}
                <th className="dg-fill" aria-hidden="true" />
              </tr>
            </thead>
            <tbody>
              {data?.results.map((r, ri) => {
                const selected = !!bounds && ri >= bounds.r0 && ri <= bounds.r1;
                return <MemoRow key={r.id} deps={[
                  r, ri, object, schema, columns, addressGroups, objectByName, archived, movingCol, picked.has(r.id),
                  selected && bounds.c0, selected && bounds.c1, sel?.anchor.row === ri && sel.anchor.col, editing?.record.id === r.id && editing
                ]} draw={() => (
                <tr className={picked.has(r.id) ? 'picked' : undefined}>
                  <td className="pick-cell">
                    <input type="checkbox" aria-label={`Select ${recordName(r)}`} checked={picked.has(r.id)} onChange={() => undefined} onClick={(e) => pickRowNow.current(e, ri)} />
                  </td>
                  {columns.map((c, i) => {
                    if (c.type === 'address') {
                      const g = groupOfColumn(c);
                      const street = g && schema.properties.find((p) => p.api_name === g.street_1);
                      if (!g || !street) return null;
                      const canChange = !archived && schema.permissions.edit && groupProperties(g, schema.properties).some(isEditable);
                      const extra = [canChange ? 'editable' : '', editing?.record.id === r.id && editing.group === g ? 'editing' : ''].filter(Boolean);
                      return (
                        <td key={i} {...cellProps(ri, i, c, extra)}>
                          {cellText(r, c, i, false) || <EmptyValue />}
                          {canChange && (
                            <button className="dg-edit" onClick={(e) => startEdit(e, r, street, g)} aria-label={`Edit ${groupLabel(g).toLowerCase()}`} title={`Edit ${groupLabel(g).toLowerCase()}`} />
                          )}
                        </td>
                      );
                    }
                    if (c.type === 'association') {
                      const other = objectByName.get(c.object);
                      if (!other) return null;
                      return (
                        <td key={i} {...cellProps(ri, i, c)}>
                          <AssociationCell record={r} column={c} pluralLabel={other.label_plural} />
                        </td>
                      );
                    }
                    const prop = schema.properties.find((p) => p.api_name === c.property);
                    if (!prop) return null;
                    const editable = !archived && schema.permissions.edit && isEditable(prop);
                    const extra = [editable ? 'editable' : '', editing?.record.id === r.id && editing.property.api_name === prop.api_name ? 'editing' : '', isNumeric(prop) ? 'num' : ''].filter(Boolean);
                    if (i === 0 || prop.api_name === 'name') {
                      return (
                        <td key={i} {...cellProps(ri, i, c, ['primary-cell', ...extra])}>
                          <Link className="dg-name" to={`/objects/${object}/${r.id}`}>{cellText(r, c, i)}</Link>
                          {editable && editButton(r, prop)}
                        </td>
                      );
                    }
                    return (
                      <td key={i} {...cellProps(ri, i, c, extra)} {...(prop.options.phi === true ? PHI_HOVER : {})}>
                        {isNumberText(object, prop.api_name) && r.properties[prop.api_name] ? <MaybePhone value={r.properties[prop.api_name]} object={object} id={r.id} />
                          : (readableValue(prop, r.properties[prop.api_name]) ?? displayValue(prop, r.properties[prop.api_name])) || <EmptyValue />}
                        {prop.type === 'phone' && <CallIcon value={primaryValue(r.properties[prop.api_name])} object={object} id={r.id} hidden={prop.options.phi === true} />}
                        {editable && editButton(r, prop)}
                      </td>
                    );
                  })}
                  <td className="dg-fill" aria-hidden="true" />
                </tr>
                )} />;
              })}
            </tbody>
          </table>
        )}
        {/* first load, or a new search while nothing is shown */}
        {(!data || (loading && data.results.length === 0)) && !error && <TableSkeleton rows={8} />}
        {data && data.results.length === 0 && !loading && (
          <div className="table-empty">
            {/* name the real cause: the search text, the filters, or both, each with its own way out */}
            {debounced || allFilters > 0 ? (
              <EmptyState
                icon={debounced ? <Search size={18} /> : <ListFilter size={18} />}
                title={`No ${plural}${archived ? ' archived' : ''} match ${
                  debounced && allFilters > 0 ? `"${debounced}" and ${filtersWord}`
                    : debounced ? `"${debounced}"` : filtersWord}`}
                action={
                  <>
                    {debounced && <button className="btn" onClick={() => setQuery('')}>Clear search</button>}
                    {allFilters > 0 && <button className="btn" onClick={clearAllFilters}>Clear filters</button>}
                    {filterCount > 0 && <button className="btn ghost" onClick={() => setShowFilters(true)}>Edit filters</button>}
                  </>
                }
              >
                {debounced && allFilters > 0
                  ? `The search looks at ${searchedFields}, and only ${plural} that also pass the filters are shown.`
                  : debounced ? `The search looks at ${searchedFields}.`
                  : `${allFilters === 1 ? 'One filter is' : `${allFilters} filters are`} on for this view.`}
              </EmptyState>
            ) : archived ? (
              <EmptyState
                icon={<Archive size={18} />}
                title={`No archived ${plural}`}
                action={<button className="btn" onClick={() => showArchived(false)}>Back to {plural}</button>}
              >
                Archived {plural} show up here, where they can be restored.
              </EmptyState>
            ) : (
              <EmptyState icon={<Icon size={18} />} title={`No ${plural} yet`} action={createButton}>
                {object === 'files' ? 'Upload a file and it shows up here.' : `Create the first ${singular} and it shows up here.`}
              </EmptyState>
            )}
          </div>
        )}
        {data && data.results.length > 0 && (loading || data.next) && (
          <div className="table-foot">
            <span>{data.results.length.toLocaleString()}{data.total !== null && ` of ${totalText(data.total, data.total_capped)}`} shown</span>
            {loading ? (
              <Loading inline className="table-foot-loading" />
            ) : (
              <button className="btn small" onClick={() => fetchPage(data.next!)}>Load more</button>
            )}
          </div>
        )}
      </div>

      {editing?.group && (
        <AddressCellEditor
          key={`${editing.record.id}:${editing.group.street_1}`}
          object={object}
          group={editing.group}
          properties={schema.properties}
          record={editing.record}
          rect={editing.rect}
          onClose={() => setEditing((cur) => (cur === editing ? null : cur))}
          onSaved={recordSaved}
        />
      )}
      {editing && !editing.group && (
        <CellEditor
          key={`${editing.record.id}:${editing.property.api_name}`}
          object={object}
          record={editing.record}
          property={editing.property}
          rect={editing.rect}
          onClose={() => setEditing((cur) => (cur === editing ? null : cur))}
          onSaved={recordSaved}
        />
      )}
      {listDialog === 'save' && schema && (
        <SaveAsListModal object={object} plural={schema.label_plural} search={tableSearch} onClose={() => setListDialog(null)} />
      )}
      {listDialog === 'add' && schema && (
        <AddToListModal object={object} plural={schema.label_plural} target={pickedTarget} onClose={() => setListDialog(null)} onDone={clearPicked} />
      )}
      {bulk === 'edit' && (
        <BulkEditModal
          object={object}
          schema={schema}
          target={pickedTarget}
          onStarted={jobStarted}
          onClose={() => setBulk(null)}
          onDone={(ids, property) => {
            const n = ids.length;
            bulkDone(`${n.toLocaleString()} ${n === 1 ? 'record' : 'records'} updated`, false);
            if (AMOUNT_FIELDS.includes(property)) void offerForLines(ids);
          }}
        />
      )}
      {bulk === 'remove' && (
        <BulkRemoveModal
          object={object}
          schema={schema}
          target={pickedTarget}
          onStarted={jobStarted}
          onClose={() => setBulk(null)}
          onDone={({ length: n }) => bulkDone(`${n.toLocaleString()} ${n === 1 ? 'record' : 'records'} permanently deleted`, true)}
        />
      )}
      {bulk === 'delete' && (
        <BulkDeleteModal
          object={object}
          schema={schema}
          target={pickedTarget}
          onStarted={jobStarted}
          onClose={() => setBulk(null)}
          onDone={(ids) => {
            const n = ids.length;
            bulkDone(`${n.toLocaleString()} ${n === 1 ? 'record' : 'records'} archived`, true);
            void offerForLines(ids);
          }}
        />
      )}
      {showCreate && object === 'lines' && (
        <AddLineModal
          onClose={() => setShowCreate(false)}
          onCreated={(r) => {
            setShowCreate(false);
            navigate(`/objects/${object}/${r.id}`);
          }}
        />
      )}
      {showCreate && object === 'users' && canAddUsers && (
        <CreateUserModal
          onClose={() => setShowCreate(false)}
          onCreated={(r) => {
            setShowCreate(false);
            navigate(`/objects/${object}/${r.id}`);
          }}
        />
      )}
      {showCreate && object !== 'lines' && !(object === 'users' && canAddUsers) && (
        <CreateRecordPanel
          object={schema}
          prefill={prefill}
          onClose={() => setShowCreate(false)}
          onCreated={(r) => {
            setShowCreate(false);
            navigate(`/objects/${object}/${r.id}`);
          }}
        />
      )}
      {showExport && (
        <ExportModal
          object={schema}
          onClose={() => setShowExport(false)}
          view={{
            query: debounced || undefined,
            status: archived ? 'archived' : undefined,
            filter_groups: tableSearch.filter_groups,
            sorts,
            // property columns in the order shown
            properties: [...new Set(columns.flatMap((c) => c.type === 'property' ? [c.property] : c.type === 'address' ? groupMembers(groupOfColumn(c) ?? { object, street_1: c.street }) : [])
              .filter((n) => schema.properties.some((p) => p.api_name === n)))],
            total: data?.total ?? null,
            totalCapped: capped,
            // after "Select all" the view's records are what was picked
            picked: allMatching ? [] : shown.filter((r) => picked.has(r.id)).map((r) => r.id)
          }}
        />
      )}
      {showImport && (
        <ImportModal object={schema} onClose={() => setShowImport(false)} onImported={() => fetchPage()} />
      )}
      {showFilters && (
        <FiltersPanel
          title="Filters"
          note={activeView && !activeView.editable ? 'This shared view is admin-managed: filters apply now, use "Save as new view" to keep them.' : undefined}
          onClose={() => setShowFilters(false)}
          onClear={filterGroups.length ? () => changeFilters([]) : undefined}
          extra={canList && searchGroups.length > 0 && (
            <button className="btn small" onClick={() => setListDialog('save')}><ListPlus size={14} /> Save as list</button>
          )}
        >
          <AdvancedFilters fields={filterFields} groups={filterGroups} onChange={changeFilters}
            searchPlaceholder={`Search ${schema.label_singular.toLowerCase()} properties`}
            objectLabel={schema.label_singular} onPickerOpen={() => setWantAllAssociated(true)} fieldsLoading={associatedLoading || choicesLoading} objectIcon={objectIcon}
            pinnedObjects={PINNED_FILTER_OBJECTS[object] ?? PINNED_FILTER_OBJECTS.default}
            associationLabels={filterLabelOptions} recordName={filterRecordName} />
        </FiltersPanel>
      )}
      {showColumns && (
        <ColumnPicker
          addresses
          schema={schema}
          labels={labels}
          columns={columns}
          phoneCards={{ limit: CARD_FIELDS, counts: (c) => cardField(c, 0).length > 0 }}
          onClose={() => setShowColumns(false)}
          onSave={(cols) => {
            changeView({ columns: cols });
            setShowColumns(false);
          }}
        />
      )}
      {viewDialog && (
        <Modal
          title={viewDialog.mode === 'create' ? 'New view' : 'Rename view'}
          onClose={() => setViewDialog(null)}
          footer={
            <>
              <button className="btn" onClick={() => setViewDialog(null)}>Cancel</button>
              <button className="btn primary" onClick={saveViewDialog} disabled={!viewDialogReady}>Save</button>
            </>
          }
        >
          <label className="field">
            <span>View name</span>
            <input autoFocus value={viewDialog.name} maxLength={63} onFocus={(e) => { if (viewDialog.mode === 'rename') e.currentTarget.select(); }} onChange={(e) => setViewDialog({ ...viewDialog, name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && saveViewDialog()} />
          </label>
          {viewDialog.mode === 'create' && <p className="muted small">The new view starts with the current columns and sort, and only you can see it.</p>}
        </Modal>
      )}
    </div>
  );
}

type Cell = { row: number; col: number };

// how a sort reads in the phone Sort menu
// The right-hand panel that holds a table's filters, like HubSpot's
// "All filters": the table stays usable beside it and updates as filters change.
function FiltersPanel({ title, note, onClose, onClear, extra, children }: {
  title: string; note?: string; onClose: () => void; onClear?: () => void; extra?: React.ReactNode; children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Escape closes an open menu or picker first
      if (e.key === 'Escape' && !document.querySelector('.select-menu, .af-picker')) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <aside className="af-panel" role="dialog" aria-label={title}>
      <header className="af-panel-head">
        <h2>{title}</h2>
        <button className="icon-btn" onClick={onClose} aria-label="Close filters"><X size={18} /></button>
      </header>
      <div className="af-panel-body">
        {children}
      </div>
      <footer className="af-panel-foot">
        <span className="muted" style={{ fontSize: 12 }}>{note ?? 'Filters in a group must all match; any group can match.'}</span>
        {extra}
        {onClear && <button className="btn small ghost" onClick={onClear}>Clear all</button>}
      </footer>
    </aside>
  );
}

// money, counts and other numbers line up on the right, like a spreadsheet
// (dropdowns and the like never count, even when their values look numeric)
function isNumeric(p: Property): boolean {
  return valueType(p) === 'number' && p.type !== 'dropdown';
}

// a byte count as people read it: "820 bytes", "302 KB", "1.4 MB"
function formatBytes(n: number): string {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n.toLocaleString()} ${n === 1 ? 'byte' : 'bytes'}`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
  return `${v.toLocaleString(undefined, { maximumFractionDigits: v < 10 && u > 0 ? 1 : 0 })} ${units[u]}`;
}

function directionWords(p: Property, dir: 'asc' | 'desc'): string {
  const t = valueType(p);
  if (t === 'number') return dir === 'asc' ? 'Low to high' : 'High to low';
  if (t === 'date' || t === 'datetime') return dir === 'asc' ? 'Oldest first' : 'Newest first';
  return dir === 'asc' ? 'A to Z' : 'Z to A';
}

// a field Google Sheets reads back as one cell: quoted when it has tabs, line breaks or quotes
function tsvField(s: string): string {
  return /[\t\n\r"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// The id an "associated record's Record ID is <id>" condition picks, else null
// (each object's id property is "<code>_id", as RecordPage's associatedTableUrl writes it)
// ("is equal to any of" one ID: the filters offer no eq on text or ID properties)
function recordIdFilter(f: Filter): string | null {
  if (!f.association || f.operator !== 'in' || f.values?.length !== 1 || !/^pc_[0-9a-z]+_id$/.test(f.property)) return null;
  const id = f.values[0];
  return typeof id === 'string' && id ? id : null;
}

function associatedItems(record: CrmRecord, column: { object: string; label_id: string | null }): AssociatedRecord[] {
  const all = record.associations?.[column.object] ?? [];
  return column.label_id ? all.filter((a) => a.labels.some((l) => l.label_id === column.label_id)) : all;
}

function widthStyle(c: Column): React.CSSProperties | undefined {
  return c.width ? { width: c.width, minWidth: c.width, maxWidth: c.width } : undefined;
}

// Edits one property of one row in a small box over the cell. Saves on Enter,
// on picking a single-choice option or on clicking elsewhere; Escape cancels.
function CellEditor({ object, record, property, rect, onClose, onSaved }: {
  object: string; record: CrmRecord; property: Property; rect: DOMRect; onClose: () => void; onSaved: (r: CrmRecord) => void;
}) {
  const { toast } = useApp();
  const [draft, setDraft] = useState(() => toInput(property, record.properties[property.api_name]));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const draftRef = useRef(draft);
  const done = useRef(false);
  const singleChoice = property.type === 'dropdown' && property.options.single_value === true;
  // multi-choice dropdowns, email and phone lists and long text (a textarea) save with a button
  const needsSave = property.type === 'email' || property.type === 'phone' ? true
    : property.type === 'dropdown'
    ? !singleChoice
    : !['number', 'date', 'datetime'].includes(valueType(property)) && property.options.single_line !== true && !property.is_base;

  const commit = useCallback(async (final?: string) => {
    if (done.current) return;
    done.current = true;
    if (final !== undefined) draftRef.current = final;
    // a typed value that can't be saved (letters in a number) keeps the
    // editor open with the reason, whichever way the save was asked for
    // (Enter, a click outside, scrolling)
    const problem = inputProblem(property, draftRef.current);
    if (problem) {
      done.current = false;
      setError(problem);
      return;
    }
    const value = fromInput(property, draftRef.current);
    if (JSON.stringify(value) === JSON.stringify(record.properties[property.api_name] ?? null)) {
      onClose();
      return;
    }
    // a new primary address or number is confirmed first; No keeps the editor open
    if ((property.type === 'email' || property.type === 'phone') && !(await confirmPrimaryChange(property.type, record.properties[property.api_name], value))) {
      done.current = false;
      return;
    }
    setSaving(true);
    setError(null);
    try {
      onSaved(await api<CrmRecord>('PATCH', `/v1/objects/${object}/${record.id}`, { properties: { [property.api_name]: value } }));
      onClose();
      toast('Saved');
    } catch (err) {
      done.current = false;
      setSaving(false);
      setError((err as Error).message);
    }
  }, [object, record, property, onClose, onSaved]);

  // A picked address (Settings → Address autocomplete): the street and the
  // rest of its group are saved together. Properties this table can't edit
  // are left out (the API would refuse them anyway).
  const fill = useCallback(async (values: Record<string, string>) => {
    if (done.current) return;
    done.current = true;
    const schema = await getSchema(object);
    const properties: Record<string, unknown> = {};
    for (const [name, text] of Object.entries(values)) {
      const p = schema.properties.find((x) => x.api_name === name);
      if (!p || !isEditable(p)) continue;
      const v = fromInput(p, text);
      if (JSON.stringify(v) !== JSON.stringify(record.properties[name] ?? null)) properties[name] = v;
    }
    if (Object.keys(properties).length === 0) {
      onClose();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      onSaved(await api<CrmRecord>('PATCH', `/v1/objects/${object}/${record.id}`, { properties }));
      onClose();
      toast('Address saved');
    } catch (err) {
      done.current = false;
      setSaving(false);
      setError((err as Error).message);
    }
  }, [object, record, onClose, onSaved]);

  useEffect(() => {
    // the date calendar and dropdown lists are rendered on <body>, so clicks in them count as inside
    const outside = (e: Event) => !boxRef.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest?.('.flatpickr-calendar, .select-menu');
    const onDown = (e: MouseEvent) => {
      if (outside(e)) commit();
    };
    const onScroll = (e: Event) => {
      if (outside(e)) commit();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      done.current = true;
      onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    const onResize = () => commit();
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [commit, onClose]);

  const unchanged = norm(fromInput(property, draft)) === norm(record.properties[property.api_name]);
  // email and phone lists edit as a small table of rows
  const width = Math.min(Math.max(rect.width, property.type === 'email' || property.type === 'phone' ? 460 : 240), window.innerWidth - 16);
  const style: React.CSSProperties = {
    top: Math.max(8, Math.min(rect.top, window.innerHeight - 240)),
    left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
    width
  };
  return createPortal(
    <div className="grid-editor" ref={boxRef} style={style}>
      <PropertyInput
        property={property}
        object={object}
        value={draft}
        autoFocus
        onChange={(v) => {
          draftRef.current = v;
          setDraft(v);
          if (singleChoice) commit();
        }}
        onCommit={needsSave ? undefined : commit}
        onFill={fill}
      />
      {(needsSave || error || saving) && (
        <div className="grid-editor-foot">
          {error && <span className="error-text">{error}</span>}
          {saving && <span className="muted small">Saving…</span>}
          {needsSave && !saving && (
            <>
              <button className="btn small" onClick={() => { done.current = true; onClose(); }}>Cancel</button>
              <button className={`btn small${unchanged ? '' : ' primary'}`} onClick={() => commit()} disabled={unchanged}>Save</button>
            </>
          )}
        </div>
      )}
    </div>,
    document.body
  );
}

// An address column's editor: one line per part, saved together with Save
// (Enter in a line) and closed with Cancel or Escape. A click outside with
// nothing changed closes it; with changes it stays open so nothing typed is lost.
function AddressCellEditor({ object, group, properties, record, rect, onClose, onSaved }: {
  object: string; group: AddressGroup; properties: Property[]; record: CrmRecord; rect: DOMRect; onClose: () => void; onSaved: (r: CrmRecord) => void;
}) {
  const { toast } = useApp();
  const parts = groupProperties(group, properties);
  const [start] = useState(() => Object.fromEntries(parts.map((p) => [p.api_name, toInput(p, record.properties[p.api_name])])));
  const [values, setValues] = useState(start);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const changed = JSON.stringify(values) !== JSON.stringify(start);

  async function save() {
    if (saving) return;
    const out: Record<string, unknown> = {};
    for (const p of parts) {
      if (!isEditable(p)) continue;
      const text = values[p.api_name] ?? '';
      const problem = inputProblem(p, text);
      if (problem) {
        setError(`${p.label}: ${problem}`);
        return;
      }
      const v = fromInput(p, text);
      if (JSON.stringify(v) !== JSON.stringify(record.properties[p.api_name] ?? null)) out[p.api_name] = v;
    }
    if (Object.keys(out).length === 0) {
      onClose();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      onSaved(await api<CrmRecord>('PATCH', `/v1/objects/${object}/${record.id}`, { properties: out }));
      onClose();
      toast('Address saved');
    } catch (err) {
      setSaving(false);
      setError((err as Error).message);
    }
  }

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (boxRef.current?.contains(t) || t.closest?.('.select-menu, .address-menu')) return;
      if (!changed) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [changed, onClose]);

  const width = Math.min(Math.max(rect.width, 340), window.innerWidth - 16);
  const style: React.CSSProperties = {
    top: Math.max(8, Math.min(rect.top, window.innerHeight - 520)),
    left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
    width
  };
  return createPortal(
    <div className="grid-editor address-grid-editor" ref={boxRef} style={style}>
      <AddressEditor object={object} group={group} properties={properties} values={values} autoFocus canEdit={isEditable}
        onChange={(v) => { setValues(v); setError(null); }} onEnter={() => void save()} />
      <div className="grid-editor-foot">
        {error && <span className="error-text">{error}</span>}
        {saving && <span className="muted small">Saving…</span>}
        {!saving && (
          <>
            <button className="btn small" onClick={() => { setValues(Object.fromEntries(Object.entries(values).map(([n, v]) => [n, parts.some((x) => x.api_name === n && isEditable(x)) ? '' : v]))); setError(null); }}
              disabled={parts.every((x) => !isEditable(x) || !(values[x.api_name] ?? '').trim())}>Clear</button>
            <button className="btn small" onClick={onClose}>Cancel</button>
            <button className={`btn small${changed ? ' primary' : ''}`} onClick={() => void save()} disabled={!changed}>Save</button>
          </>
        )}
      </div>
    </div>,
    document.body
  );
}

type MultiMode = 'append' | 'remove' | 'replace';

// What the bulk actions work on: ticked records, or after "Select all" the
// table's search (every record it matches, count of them).
export type BulkTarget = { ids: string[] } | { search: Record<string, unknown>; count: number };
export const targetCount = (t: BulkTarget) => ('ids' in t ? t.ids.length : t.count);

// A bulk change the server works through in the background (api/src/bulk-jobs.ts).
export type BulkAction = 'update' | 'archive' | 'restore' | 'permanently_delete';
export interface BulkJob {
  id: string;
  object: string;
  action: BulkAction;
  status: 'queued' | 'collecting' | 'running' | 'completed' | 'failed' | 'cancelled';
  total: number;
  done: number;
  skipped: number;
  errors: { id: string; error: string }[];
  error: string | null;
}
const JOB_OPEN: BulkJob['status'][] = ['queued', 'collecting', 'running'];
const JOB_VERB: Record<BulkAction, string> = { update: 'Updating', archive: 'Moving', restore: 'Restoring', permanently_delete: 'Permanently deleting' };
const JOB_DONE: Record<BulkAction, string> = { update: 'updated', archive: 'archived', restore: 'restored', permanently_delete: 'permanently deleted' };
const BULK_PATH: Record<BulkAction, string> = { update: 'update', archive: 'archive', restore: 'restore', permanently_delete: 'permanently-delete' };

// Up to 500 ticked records change at once. More, or "Select all", start a
// job on the server when the caller can follow one (asJob); otherwise the
// ids go 500 at a time from here.
async function runBulk(
  object: string, target: BulkTarget, action: BulkAction, body: Record<string, unknown>, asJob: boolean
): Promise<{ ids: string[] } | { job: BulkJob }> {
  if (asJob && ('search' in target || target.ids.length > BULK_CHUNK)) {
    const job = await api<BulkJob>('POST', `/v1/objects/${object}/bulk-jobs`, { action, ...body, ...('search' in target ? { search: target.search } : { ids: target.ids }) });
    return { job };
  }
  if (!('ids' in target)) throw new Error('select the records again');
  await inChunks(target.ids, (chunk) => api('POST', `/v1/objects/${object}/bulk/${BULK_PATH[action]}`, { ids: chunk, ...body }));
  return { ids: target.ids };
}

// Sends ids to a bulk endpoint 500 at a time. Each call is all or nothing, so
// an error partway leaves the earlier calls' records changed; the message
// says how many.
async function inChunks(ids: string[], send: (chunk: string[]) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < ids.length; i += BULK_CHUNK) {
    try {
      await send(ids.slice(i, i + BULK_CHUNK));
    } catch (err) {
      if (i === 0) throw err;
      throw new Error(`${i.toLocaleString()} of ${ids.length.toLocaleString()} records were changed, then: ${(err as Error).message}`);
    }
  }
}

// Sets one property on every ticked record. Unique properties are left out
// (one value can't be on two records), as are ones nobody can edit.
// Multi-choice dropdowns can add choices, take them away or replace them.
// onStarted: the caller follows a server job; without it every change is made from here.
export function BulkEditModal({ object, schema, target, onClose, onDone, onStarted }: {
  object: string; schema: ObjectDef; target: BulkTarget; onClose: () => void; onDone: (ids: string[], property: string) => void; onStarted?: (job: BulkJob) => void;
}) {
  const properties = useMemo(
    () => schema.properties.filter((p) => isEditable(p) && p.options.unique !== true && p.type !== 'email' && p.type !== 'phone').sort((a, b) => a.label.localeCompare(b.label)),
    [schema]
  );
  const [name, setName] = useState('');
  const [draft, setDraft] = useState('');
  const [mode, setMode] = useState<MultiMode>('append');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const property = properties.find((p) => p.api_name === name);
  const multi = property?.type === 'dropdown' && property.options.single_value !== true;
  const value = property ? fromInput(property, draft) : null;
  const ready = !!property && !saving && (!multi || mode === 'replace' || value !== null);
  const count = targetCount(target);
  const noun = count === 1 ? 'record' : 'records';
  // an empty value wipes the property on every record: a deliberate step,
  // labelled as such and confirmed first
  const clearing = !!property && value === null && (!multi || mode === 'replace');
  // a property picked or a value typed: a stray click outside, the x or
  // Escape asks before throwing it away (Cancel is a deliberate choice)
  const changed = !!name || draft !== '';
  const asking = useRef(false);
  async function close() {
    if (saving || asking.current) return;
    if (changed) {
      asking.current = true;
      const ok = await confirmDialog('The property and value you picked here are not applied.', { title: 'Discard this change?', confirmLabel: 'Discard', cancelLabel: 'Keep editing' });
      asking.current = false;
      if (!ok) return;
    }
    onClose();
  }

  async function save() {
    if (!property || !ready) return;
    // letters in a number box: say so instead of sending it
    const problem = inputProblem(property, draft);
    if (problem) {
      setError(problem);
      return;
    }
    if (clearing) {
      const ok = await confirmDialog(
        `Every selected record loses its ${property.label.toLowerCase()}. This can't be undone from here.`,
        { title: `Clear ${property.label.toLowerCase()} on ${count.toLocaleString()} ${noun}?`, confirmLabel: 'Clear it', danger: true });
      if (!ok) return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await runBulk(object, target, 'update', {
        properties: { [property.api_name]: value },
        ...(multi ? { modes: { [property.api_name]: mode } } : {})
      }, !!onStarted);
      if ('job' in res) onStarted!(res.job);
      else onDone(res.ids, property.api_name);
    } catch (err) {
      setSaving(false);
      setError((err as Error).message);
    }
  }

  return (
    <Modal
      title={`Edit ${count.toLocaleString()} ${noun}`}
      onClose={close}
      footer={
        <>
          <SaveHint missing={[!property && 'a property']} />
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className={`btn ${clearing ? 'danger' : 'primary'}`} onClick={save} disabled={!ready}>
            {saving ? 'Saving…' : clearing ? `Clear on ${count.toLocaleString()} ${noun}` : `Update ${count.toLocaleString()} ${noun}`}
          </button>
        </>
      }
    >
      <div className="bulk-edit">
        <label className="field">
          <span>Property</span>
          {/* the placeholder is the closed button's face, not a choice in the list */}
          <Select value={name} autoFocus face={name ? undefined : 'Choose a property'} search
            onChange={(v) => { setName(v); setDraft(''); setMode('append'); setError(null); }}
            options={properties.map((p) => ({ value: p.api_name, label: p.label }))} />
        </label>
        {multi && (
          <label className="field">
            <span>How to change it</span>
            <Select value={mode} onChange={(v) => setMode(v as MultiMode)}>
              <option value="append">Add these choices to what each record has</option>
              <option value="remove">Remove these choices from each record</option>
              <option value="replace">Replace each record's choices with these</option>
            </Select>
          </label>
        )}
        {property && (
          <div className="field">
            <span>{multi ? 'Choices' : 'New value'}</span>
            <PropertyInput key={property.api_name} property={property} object={object} value={draft} onChange={setDraft} />
          </div>
        )}
        {/* always there once a property is picked, so the buttons below don't jump as it changes */}
        {property && (
          <p className="muted small bulk-edit-note">
            {clearing ? `Left empty, this clears ${property.label.toLowerCase()} on every selected record.` : ' '}
          </p>
        )}
        <p className="muted small">Unique properties can't be set on several records at once, so they aren't listed.</p>
        {error && <div className="error">{error}</div>}
      </div>
    </Modal>
  );
}

// Deleting from the table archives, like the record page: the records go to
// archived rather than being removed for good.
export function BulkDeleteModal({ object, schema, target, onClose, onDone, onStarted }: {
  object: string; schema: ObjectDef; target: BulkTarget; onClose: () => void; onDone: (ids: string[]) => void; onStarted?: (job: BulkJob) => void;
}) {
  const count = targetCount(target);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const label = (count === 1 ? schema.label_singular : schema.label_plural).toLowerCase();

  async function remove() {
    setSaving(true);
    setError(null);
    try {
      const res = await runBulk(object, target, 'archive', {}, !!onStarted);
      if ('job' in res) onStarted!(res.job);
      else onDone(res.ids);
    } catch (err) {
      setSaving(false);
      setError((err as Error).message);
    }
  }

  return (
    <Modal
      title={`Archive ${count.toLocaleString()} ${label}?`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn danger" onClick={remove} disabled={saving}>{saving ? 'Archiving…' : 'Archive'}</button>
        </>
      }
    >
      <p>{count === 1 ? `The selected ${label} is` : `The selected ${label} are`} archived, not removed for good. Use View archived in the table's three dots menu to restore them.</p>
      {error && <div className="error">{error}</div>}
    </Modal>
  );
}

// "Delete permanently" in the archived list (admins only): every value and
// the history are wiped, only the record IDs are kept.
function BulkRemoveModal({ object, schema, target, onClose, onDone, onStarted }: {
  object: string; schema: ObjectDef; target: BulkTarget; onClose: () => void; onDone: (ids: string[]) => void; onStarted?: (job: BulkJob) => void;
}) {
  const count = targetCount(target);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const label = (count === 1 ? schema.label_singular : schema.label_plural).toLowerCase();

  async function remove() {
    setSaving(true);
    setError(null);
    try {
      const res = await runBulk(object, target, 'permanently_delete', {}, !!onStarted);
      if ('job' in res) onStarted!(res.job);
      else onDone(res.ids);
    } catch (err) {
      setSaving(false);
      setError((err as Error).message);
    }
  }

  return (
    <Modal
      title={`Permanently delete ${count.toLocaleString()} ${label}?`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn danger" onClick={remove} disabled={saving}>{saving ? 'Deleting…' : `Delete ${count.toLocaleString()} ${label} permanently`}</button>
        </>
      }
    >
      <p>Every value, association and change history of the selected {label} is erased for good. This cannot be undone.</p>
      {error && <div className="error">{error}</div>}
    </Modal>
  );
}

// sorted: this column's current sort direction, ticked in the menu, with
// "Clear sort" to go back to the table's own order
function ColumnMenu({ sorted, onSort, onClearSort, onRemove }: {
  sorted?: 'asc' | 'desc' | null; onSort?: (d: 'asc' | 'desc') => void; onClearSort?: () => void; onRemove: () => void;
}) {
  return (
    <Menu
      align="right"
      trigger={(toggle) => (
        <button className="icon-btn dg-menu" onClick={toggle} aria-label="Column options">
          <EllipsisVertical size={14} />
        </button>
      )}
    >
      {(close) => (
        <>
          {onSort && (
            <>
              <button className={sorted === 'asc' ? 'sort-current' : undefined} aria-current={sorted === 'asc' ? 'true' : undefined}
                onClick={() => { close(); onSort('asc'); }}>
                <ArrowUp size={14} /> Sort ascending{sorted === 'asc' && <Check size={14} className="menu-tick" aria-hidden />}
              </button>
              <button className={sorted === 'desc' ? 'sort-current' : undefined} aria-current={sorted === 'desc' ? 'true' : undefined}
                onClick={() => { close(); onSort('desc'); }}>
                <ArrowDown size={14} /> Sort descending{sorted === 'desc' && <Check size={14} className="menu-tick" aria-hidden />}
              </button>
              {sorted && onClearSort && <button onClick={() => { close(); onClearSort(); }}><X size={14} /> Clear sort</button>}
              <div className="menu-sep" />
            </>
          )}
          <button onClick={() => { close(); onRemove(); }}><X size={14} /> Remove column</button>
        </>
      )}
    </Menu>
  );
}

// One associated record shows its name; several show "3 Deals" with the
// names in a floating card on hover (rendered on <body> so the table's
// clipping can't hide it).
function AssociationCell({ record, column, pluralLabel }: { record: CrmRecord; column: { object: string; label_id: string | null }; pluralLabel: string }) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const items = associatedItems(record, column);
  if (items.length === 0) return <EmptyValue />;
  if (items.length === 1) {
    return <Link to={`/objects/${column.object}/${items[0].id}`}>{displayName(items[0].properties, items[0].id)}</Link>;
  }
  const show = (el: HTMLElement) => {
    clearTimeout(hideTimer.current);
    setAnchor(el.getBoundingClientRect());
  };
  const hide = () => {
    hideTimer.current = setTimeout(() => setAnchor(null), 150);
  };
  return (
    <>
      <span className="dg-many" tabIndex={0} onMouseEnter={(e) => show(e.currentTarget)} onMouseLeave={hide} onFocus={(e) => show(e.currentTarget)} onBlur={hide}>
        {items.length} {pluralLabel}
      </span>
      {anchor &&
        createPortal(
          <div
            className="assoc-hovercard"
            style={{ top: anchor.bottom + 4, left: Math.min(anchor.left, window.innerWidth - 260) }}
            onMouseEnter={() => clearTimeout(hideTimer.current)}
            onMouseLeave={hide}
          >
            {items.slice(0, 10).map((a) => (
              <Link key={a.id} to={`/objects/${column.object}/${a.id}`}>{displayName(a.properties, a.id)}</Link>
            ))}
            {items.length > 10 && <span className="muted">and {items.length - 10} more</span>}
          </div>,
          document.body
        )}
    </>
  );
}
