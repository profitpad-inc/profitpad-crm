import type { Principal } from './auth.js';
import { propertyAccess } from './auth.js';
import type { ObjectDef, PropertyDef } from './registry.js';
import { tableViews } from './routes/ui.js';

// What the CRM's own pages show for an object, described for the UI and for
// AI view builders (MCP get_object_list_config and get_object_create_form),
// so a custom view can copy the native table and create form.

// Create form: the identifying fields first, then the object's other native
// properties. Objects not listed get name plus their first 6 native properties.
const CREATE_FIELDS: Record<string, string[]> = {
  contacts: ['first_name', 'last_name', 'email', 'phone', 'job_title', 'lifecycle_stage', 'owner'],
  companies: [
    'name', 'domain', 'industry', 'phone',
    'address_street_1', 'address_street_2', 'address_city', 'address_province', 'address_postalcode', 'address_country',
    'owner'
  ],
  deals: ['name', 'amount', 'currency', 'pipeline', 'stage', 'close_date', 'owner'],
  tasks: ['name', 'task_type', 'status', 'priority', 'due_at', 'owner'],
  users: ['first_name', 'last_name', 'email', 'phone', 'status'],
  // the builder, the link card and Status on the record page do the rest;
  // the type (standard form, CSAT or NPS survey) is picked here and never changes
  forms: ['name', 'public_name', 'form_type', 'description'],
  // the rest is filled in on the record page; they start as drafts
  quotes: ['name', 'expiration_date'],
  invoices: ['name', 'due_date'],
  // the rest is set in the editor; status starts as draft
  booking_pages: ['name', 'public_name', 'host'],
  // the HTML comes from the API or MCP (the record page shows it)
  landing_pages: ['name', 'slug', 'description'],
  // filters and members are set on the list's page
  lists: ['name', 'description', 'list_object', 'list_type', 'refresh_schedule']
};
// User pickers that start on the signed-in user.
const STARTS_AS_ME = ['owner', 'host'];
// The create form waits (Create greyed out) until one of these has a value;
// the hint under the title says so. Only the form asks this: the API itself
// creates a record with all of them blank.
const REQUIRED_ONE_OF: Record<string, { fields: string[]; hint: string }> = {
  contacts: { fields: ['first_name', 'last_name', 'email', 'phone'], hint: 'Give a name, an email or a phone.' }
};
// The create form waits (Create greyed out) until every one of these has a
// value; the hint under the title says so. Only the form asks this.
const REQUIRED: Record<string, { fields: string[]; hint: string }> = {
  forms: { fields: ['name', 'public_name', 'form_type'], hint: 'Give a name, a public name and a form type.' }
};
// Values every new record of the object starts with, not asked.
const STARTS_WITH: Record<string, Record<string, unknown>> = {
  forms: { status: 'draft' },
  quotes: { status: 'draft' },
  invoices: { status: 'draft' },
  // the booking defaults (start times, buffers, notice, guests, reminder) are
  // filled by the API on every create (routes/booking.ts NEW_PAGE_DEFAULTS)
  booking_pages: { status: 'draft' }
};

// The same rule as the UI's isEditable, plus the caller's property access.
// File properties are left out of the native create form (files are added on
// the record page) unless files is set; the API and views can set them.
function editable(pr: PropertyDef, p?: Principal, files = false): boolean {
  if (pr.record_status !== 'active' || pr.type === 'calculation' || (pr.type === 'file' && !files)) return false;
  if (p && propertyAccess(p, pr) !== 'full') return false;
  if (pr.is_base) return pr.api_name === 'name';
  return !pr.read_only;
}

// The create form's fields in order, for the UI (api_names) and the MCP.
export function createForm(obj: ObjectDef, p?: Principal) {
  const can = obj.properties.filter((pr) => editable(pr, p));
  const listed = CREATE_FIELDS[obj.api_name];
  const fields = listed
    ? listed.map((n) => can.find((pr) => pr.api_name === n)).filter((pr): pr is PropertyDef => !!pr)
    : [can.find((pr) => pr.api_name === 'name'), ...can.filter((pr) => !pr.is_base).slice(0, 6)].filter((pr): pr is PropertyDef => !!pr);
  const oneOf = REQUIRED_ONE_OF[obj.api_name];
  const oneOfShown = oneOf ? oneOf.fields.filter((n) => fields.some((pr) => pr.api_name === n)) : [];
  const all = REQUIRED[obj.api_name];
  const allShown = all ? all.fields.filter((n) => fields.some((pr) => pr.api_name === n)) : [];
  return {
    fields: fields.map((pr) => pr.api_name),
    starts_as_me: fields.filter((pr) => STARTS_AS_ME.includes(pr.api_name)).map((pr) => pr.api_name),
    starts_with: STARTS_WITH[obj.api_name] ?? {},
    ...(oneOf && oneOfShown.length ? { required_one_of: oneOfShown, hint: oneOf.hint } : {}),
    ...(all && allShown.length ? { required: allShown, hint: all.hint } : {})
  };
}

const labelOf = (obj: ObjectDef, name: string) => obj.byName.get(name.toLowerCase())?.label ?? name;

// MCP get_object_create_form: the fields with labels and types, and what the
// form does around them.
export function describeCreateForm(obj: ObjectDef, p: Principal) {
  const form = createForm(obj, p);
  const calculatedName = obj.byName.get('name')?.type === 'calculation';
  const fileProps = obj.properties.filter((pr) => pr.type === 'file' && editable(pr, p, true));
  return {
    object: obj.api_name,
    title: `Create ${obj.label_singular.toLowerCase()}`,
    shown_as: 'a side panel: a card floating on the right of the page that pushes the table over (the whole screen on phones). Header: the title, a muted hint line (hint, when there is one) and a Close button. Body: one column of fields in this order, the first focused, each drawn like a property on the record page (small grey label over a borderless value, "--" when empty, the editing frame around the one being typed in). Footer: "⌘+Enter to create" (Ctrl+Enter off a Mac) on the left, Cancel and Create on the right; Create is greyed out until required and required_one_of are met',
    keys: 'Enter moves to the next field (landing on a dropdown opens its list; after the last field it lands on Create). Shift+Enter moves back up, except in multi-line text, where it is a new line. Cmd+Enter (Mac) or Ctrl+Enter creates from anywhere in the panel. Tab from an email or phone box opens its label menu. Escape closes, asking "Discard it?" when something was typed. A custom view gets all of this from the kit: SidePanel with onSubmit (view_guide topic ui_kit)',
    fields: form.fields.map((n) => {
      const pr = obj.byName.get(n)!;
      return {
        api_name: n, label: pr.label, type: pr.type,
        ...(pr.options.single_value !== undefined ? { single_value: pr.options.single_value } : {}),
        ...(pr.type === 'phone' ? { input: 'PhoneInput from @pcrm/view for one number (a country picker and the number, checked and formatted when the viewer leaves it); the property holds a list, and writing one number as a string adds it at the top' } : {}),
        ...(pr.type === 'email' ? { input: 'one address as a string adds it at the top of the list; send the whole list ([{value, label?}]) to replace it' } : {}),
        ...(form.starts_as_me.includes(n) ? { starts_as: 'the signed-in user' } : {})
      };
    }),
    required: form.required ?? [],
    ...(form.required ? { hint: form.hint } : {}),
    ...(form.required_one_of ? { required_one_of: form.required_one_of, hint: form.hint } : {}),
    required_note: form.required
      ? `The form waits until every one of ${form.required.join(', ')} has a value; hint is the line under the title that says so. The API itself requires none of them. Unique properties (like a page address) are refused when the value is taken.`
      : form.required_one_of
      ? `The form waits until at least one of ${form.required_one_of.join(', ')} has a value (an email or phone list counts once it has an entry); hint is the line under the title that says so. The API itself requires none of them. Unique properties (like a page address) are refused when the value is taken.`
      : 'No field is required: the API creates a record with any of them blank. Unique properties (like a page address) are refused when the value is taken.',
    ...(Object.keys(form.starts_with).length ? { starts_with: form.starts_with } : {}),
    ...(fileProps.length ? {
      file_properties: fileProps.map((pr) => ({ api_name: pr.api_name, label: pr.label, ...(typeof pr.options.max_files === 'number' ? { max_files: pr.options.max_files } : {}) })),
      file_note: 'Not on the native form (people add files on the record page). A view can still set them: upload with FileInput or uploadFile from @pcrm/view, then pass the file ids (an array, at most max_files) in createRecord / updateRecord. See view_guide topic runtime, "Files".'
    } : {}),
    ...(calculatedName ? { name_note: 'name is a calculation, so it is not asked: it fills itself once the record is saved (see describe_object for its parts)' } : {}),
    after_create: 'opens the new record page',
    other_properties: 'everything else is edited on the record page'
  };
}

// MCP get_object_list_config: the table views (tabs) of /objects/<object> as
// the caller sees them, with column labels.
export async function listConfig(obj: ObjectDef, p: Principal) {
  const views = (await tableViews(p, obj)) as unknown as {
    id: number; name: string; shared: boolean; columns: { type: string; property?: string; object?: string; label_id?: string | null; street?: string; width?: number }[]; sorts: unknown;
  }[];
  return {
    object: obj.api_name,
    page: `/objects/${obj.api_name}`,
    title: obj.label_plural,
    default_view: views[0]?.name ?? null,
    views: views.map((v) => ({
      id: v.id,
      name: v.name,
      shared: v.shared,
      columns: v.columns.map((c) =>
        c.type === 'property'
          ? { property: c.property, label: labelOf(obj, c.property!), ...(c.width ? { width: c.width } : {}) }
          : c.type === 'address'
          // the whole address in one column, by its street property (Settings > Google Maps address groups)
          ? { address: c.street, label: 'Address', ...(c.width ? { width: c.width } : {}) }
          : { association: c.object, label_id: c.label_id ?? null, ...(c.width ? { width: c.width } : {}) }
      ),
      sorts: v.sorts
    })),
    filters: 'none saved: table views have columns and sorts only; the page has a search box over the search_properties and an Active / Archived switch',
    search_properties: obj.search_properties,
    table: 'a checkbox column for picking rows (Edit all, Delete all), then the columns; the first column and name link to the record page; editable cells edit in place; Load more under the rows. Widths not given are the table default. People can resize, reorder, add and remove columns and save them to the view'
  };
}
