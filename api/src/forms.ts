import type pg from 'pg';
import { randomBytes } from 'node:crypto';
import { createContext, Script } from 'node:vm';
import { ApiError, badRequest, forbidden } from './errors.js';
import { propertyAccess, type Principal } from './auth.js';
import { getObject, type ObjectDef, type PropertyDef } from './registry.js';
import { cleanSlug, createRecord, findIdByUnique, onWrite, updateRecord, upsertProperties } from './records.js';
import sanitizeHtml from 'sanitize-html';
import { checkPhone } from './phone.js';
import { trackingFromUrl } from './form-tracking.js';
import { identifyVisitor } from './page-views.js';
import { DomUtils, parseDocument } from 'htmlparser2';
import { isGmailTypo } from './email-typo.js';
import { MULTI_LABELS, MultiValueError, isMultiType, normalizeLabel } from './multi-values.js';
import { pool } from './db.js';
import { bookingKey, loadMap, routeRecord, withoutAutoRouting, type RouteResult } from './territories/service.js';
import { channelReady, loadChannels } from './sms/channels.js';
import { agreedToTexts, agreedToWhatsApp, asksForPhone, CONSENT_KINDS, loadSmsConsentSettings, recordSmsConsent, recordWhatsAppConsent, SMS_CONSENT, TERMS_CONSENT, withConsent, withWhatsAppNotice, type ConsentKind } from './sms/consent.js';
import { activeAddressGroups, addressGroups, type AddressGroup } from './address.js';

// Forms (crm.pc_0052): the `definition` property holds the form as JSON.
//
//   {"fields": [Field, ...], "submit_label": "Send", "success_message": "Thanks!"}
//
// A field is either a question of its own, or a contact or ticket property
// (`property`). On submit, contact properties upsert a contact by email and
// ticket properties always create a new ticket. Fields can be shown only when
// earlier answers match (`conditions`), and property fields can be hidden with
// a fixed value (`hidden` + `value`), e.g. a ticket's pipeline. A field with
// `from_url` is never shown: its value comes only from the page's query
// parameter of the same key (any field is also prefilled that way). Text
// fields can check a `format`: email, phone, url, or `regex` with `pattern`.
//
// Surveys (form type csat or nps, migration 0193) add a `survey` block and
// always start with their score question: field "score", type "rating",
// 0 to 10 for NPS, 1 to 5 for CSAT (shown as numbers, stars or faces). A
// field named "comment" fills the submission's Comment. Survey answers are
// usually sent through a personal link (survey-links.ts) that names the
// contact, so the contact Email field is skipped when one is used.

export type FieldType = 'text' | 'textarea' | 'number' | 'select' | 'multiselect' | 'checkbox' | 'date' | 'datetime' | 'rating';
export type TextFormat = 'email' | 'phone' | 'url' | 'regex';
export type FormObject = 'contacts' | 'tickets';
export type ConditionOperator =
  | 'is_any_of' | 'is_none_of' | 'is_checked' | 'is_not_checked' | 'is_before' | 'is_after' | 'is_on' | 'is_empty' | 'is_not_empty'
  | 'is_at_most' | 'is_at_least';
export type SurveyType = 'csat' | 'nps';
export type RatingStyle = 'numbers' | 'stars' | 'faces';

export interface Condition {
  field: string;
  operator: ConditionOperator;
  value?: string | string[];
}

export interface FormField {
  name: string;
  label: string;
  type: FieldType;
  required: boolean;
  placeholder?: string;
  help?: string;
  options?: { value: string; label: string }[];
  format?: TextFormat;
  pattern?: string;
  pattern_message?: string;
  property?: { object: FormObject; name: string };
  hidden?: boolean;
  value?: unknown;
  from_url?: boolean;
  conditions?: Condition[];
  // set by readDefinition for email and phone properties: the visitor may
  // label the address or number (work, personal, cell, ... or their own
  // words), sent as the answer "<name>__label"
  can_label?: boolean;
  // rating fields (surveys): the scale, how it is drawn, and the words at
  // either end of an NPS scale
  scale?: { min: number; max: number };
  style?: RatingStyle;
  low_label?: string;
  high_label?: string;
  // a consent box, added to every form that asks for a phone number
  // (sms/consent.ts); links are named in its words
  consent?: 'sms' | 'terms' | 'whatsapp';
  // said under the question: what giving the number means (sms/consent.ts)
  notice?: string;
  links?: { label: string; url: string }[];
}

// The answer key that carries a labelable field's label.
export const labelKey = (name: string) => `${name}__label`;

export interface SurveySettings {
  type: SurveyType;
  // a personal link shows only a thank-you when its contact answered a survey
  // of the same type in the last resurvey_days days (0: always ask)
  resurvey_days: number;
}

// Territory routing (Settings > Territories, migration 0194): on submit the
// contact is routed through the map by the zip the form filled in, and the
// visitor is shown the route's booking page in place of the thank-you message.
//   track: fixes the track (a form for referrers); without it the map reads
//     the track from the contact.
//   booking: "always", "never", or only when a dropdown answer is one of the
//     values ("Book a time", not "Have someone call you").
export interface FormRouting {
  map_id: string;
  track?: string;
  booking: 'always' | 'never' | { field: string; values: string[] };
}

export interface FormDefinition {
  fields: FormField[];
  submit_label: string;
  success_message: string;
  survey?: SurveySettings;
  routing?: FormRouting;
  // the street box of an address suggests addresses from Google Maps, and a
  // picked one fills the address's other questions (Settings > Google Maps)
  address_lookup?: boolean;
  // ["sms"]: visitors must agree to texts to send the form (sms/consent.ts).
  // The terms box is always required
  require_consent?: ConsentKind[];
}

export const FORM_OBJECTS: FormObject[] = ['contacts', 'tickets'];
const FIELD_TYPES: FieldType[] = ['text', 'textarea', 'number', 'select', 'multiselect', 'checkbox', 'date', 'datetime', 'rating'];
export const SURVEY_TYPES: SurveyType[] = ['csat', 'nps'];
const RATING_STYLES: RatingStyle[] = ['numbers', 'stars', 'faces'];
export const SURVEY_SCALE: Record<SurveyType, { min: number; max: number }> = { nps: { min: 0, max: 10 }, csat: { min: 1, max: 5 } };
export const DEFAULT_RESURVEY_DAYS: Record<SurveyType, number> = { nps: 90, csat: 0 };
const TEXT_FORMATS: TextFormat[] = ['email', 'phone', 'url', 'regex'];
const FIELD_MAX: Partial<Record<FieldType, number>> = { text: 500, textarea: 5000 };
const OPERATORS: Record<string, ConditionOperator[]> = {
  select: ['is_any_of', 'is_none_of', 'is_empty', 'is_not_empty'],
  multiselect: ['is_any_of', 'is_none_of', 'is_empty', 'is_not_empty'],
  checkbox: ['is_checked', 'is_not_checked'],
  date: ['is_before', 'is_after', 'is_on', 'is_empty', 'is_not_empty'],
  datetime: ['is_before', 'is_after', 'is_on', 'is_empty', 'is_not_empty'],
  rating: ['is_at_most', 'is_at_least', 'is_any_of', 'is_none_of', 'is_empty', 'is_not_empty']
};
const NAME_RE = /^[a-z][a-z0-9_]{0,62}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_RE = /^(?!.*\.\.)[^\s@]+@[^\s@]+\.[^\s@]+$/;

const URL_RE = /^https?:\/\/[^\s]+$/;
// custom patterns match the whole answer, like the HTML pattern attribute
export const patternRegExp = (pattern: string) => new RegExp(`^(?:${pattern})$`);

// Whether an answer matches a custom pattern. Some patterns take ages on some
// answers ("(a+)+" on "aaaa...!"), which would hold up everyone else: after
// PATTERN_MS the answer counts as not matching.
const PATTERN_MS = 100;
const patternRun = new Script('re.test(value)');
const patternContext = createContext(Object.create(null));
export function patternMatches(pattern: string, value: string): boolean {
  Object.assign(patternContext, { re: patternRegExp(pattern), value });
  try {
    return patternRun.runInContext(patternContext, { timeout: PATTERN_MS }) === true;
  } catch (err) {
    if ((err as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return false;
    throw err;
  }
}

// Properties a form may fill: plain typed values the visitor can give.
export function formProperty(obj: ObjectDef, name: string): PropertyDef | null {
  const p = obj.byName.get(name);
  if (!p || p.record_status !== 'active' || p.read_only) return null;
  if (p.is_base && p.api_name !== 'name') return null;
  if (!['text', 'number', 'dropdown', 'date', 'datetime', 'email', 'phone'].includes(p.type)) return null;
  if (p.options.auto_append_users === true) return null; // user pickers (owner) are not for visitors
  return p;
}

// The field type a property is asked with. Text properties are a single line
// or a multi-line box; single-line text cannot be multi-line.
function typeFor(p: PropertyDef, wanted?: FieldType): FieldType {
  switch (p.type) {
    case 'number': return 'number';
    case 'date': return 'date';
    case 'datetime': return 'datetime';
    case 'dropdown': return p.options.single_value === true ? 'select' : 'multiselect';
    // email and phone lists are asked as one address or number; a submission
    // adds it to the record's list (values.ts toDb)
    case 'email':
    case 'phone': return 'text';
    default:
      return wanted === 'textarea' && p.options.single_line !== true ? 'textarea' : 'text';
  }
}

const activeOptions = (p: PropertyDef) =>
  p.dropdown_options.filter((o) => o.record_status === 'active').sort((a, b) => a.display_order - b.display_order).map((o) => ({ value: o.api_value, label: o.label }));

function str(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
}

// Reads a definition. strict (saving): every problem is an error. Not strict
// (serving and submitting): fields whose property was archived or changed are
// dropped, with the conditions that point at them, so a live form keeps working.
export async function readDefinition(raw: unknown, strict: boolean): Promise<FormDefinition> {
  const fail = (why: string) => (strict ? badRequest(why) : new ApiError(409, `this form is not set up correctly: ${why}`, 'form_misconfigured'));
  let def: Record<string, unknown>;
  try {
    def = typeof raw === 'string' ? JSON.parse(raw) : (raw as Record<string, unknown>);
  } catch {
    throw fail('definition is not JSON');
  }
  if (!def || typeof def !== 'object' || !Array.isArray(def.fields)) throw fail('definition needs a fields list');
  if (def.fields.length > 100) throw fail('a form can have at most 100 fields');
  const objects = new Map<FormObject, ObjectDef>();
  for (const o of FORM_OBJECTS) objects.set(o, await getObject(o));

  let survey: SurveySettings | undefined;
  if (def.survey !== undefined && def.survey !== null) {
    const raw = def.survey as Record<string, unknown>;
    if (typeof raw !== 'object' || !SURVEY_TYPES.includes(raw.type as SurveyType)) throw fail('survey.type must be "csat" or "nps"');
    const type = raw.type as SurveyType;
    const days = raw.resurvey_days === undefined || raw.resurvey_days === null || raw.resurvey_days === '' ? DEFAULT_RESURVEY_DAYS[type] : Number(raw.resurvey_days);
    if (!Number.isInteger(days) || days < 0 || days > 3650) throw fail('survey.resurvey_days must be a whole number of days from 0 to 3650');
    survey = { type, resurvey_days: days };
  }

  const fields: FormField[] = [];
  const names = new Set<string>();
  const properties = new Set<string>();
  for (const [i, f] of (def.fields as Record<string, unknown>[]).entries()) {
    const where = `field ${i + 1}${typeof f?.label === 'string' && f.label ? ` ("${f.label}")` : ''}`;
    if (!f || typeof f !== 'object') throw fail(`${where} is not an object`);
    let prop: PropertyDef | null = null;
    let property: FormField['property'];
    if (f.property !== undefined && f.property !== null) {
      const ref = f.property as { object?: unknown; name?: unknown };
      if (!FORM_OBJECTS.includes(ref.object as FormObject)) throw fail(`${where}: forms can only fill contact and ticket properties`);
      // a survey answer is about the contact, never a new ticket
      if (survey && ref.object === 'tickets') {
        if (strict) throw fail(`${where}: CSAT and NPS surveys cannot fill ticket properties`);
        continue;
      }
      prop = formProperty(objects.get(ref.object as FormObject)!, String(ref.name));
      if (!prop) {
        if (strict) throw fail(`${where}: ${String(ref.object)} property "${String(ref.name)}" cannot be filled by a form`);
        continue;
      }
      property = { object: ref.object as FormObject, name: prop.api_name };
      const key = `${property.object}.${property.name}`;
      if (properties.has(key)) throw fail(`${where}: ${key} is on the form twice`);
      properties.add(key);
    }
    const name = property ? `${property.object === 'contacts' ? 'contact' : 'ticket'}_${property.name}` : String(f.name ?? '');
    if (!NAME_RE.test(name)) throw fail(`${where} needs a key like "favorite_color" (lowercase letters, digits, underscores)`);
    if (strict && (name === SMS_CONSENT || name === TERMS_CONSENT)) throw fail(`${where}: the key "${name}" is kept for the consent boxes, which forms with a phone number get by themselves (the terms are always required; require_consent ["sms"] requires the text one too)`);
    if (names.has(name)) throw fail(`${where}: key "${name}" is used twice`);
    if (!prop && /^(contact|ticket)_/.test(name) && strict) throw fail(`${where}: keys starting with contact_ or ticket_ are kept for property fields`);

    const given = (f.type ?? 'text') as FieldType;
    if (!FIELD_TYPES.includes(given)) throw fail(`${where} has unknown type "${String(f.type)}"`);
    const type = prop ? typeFor(prop, given) : given;
    if (type === 'rating') {
      if (prop) throw fail(`${where}: a rating question cannot fill a property`);
      if (!survey) throw fail(`${where}: rating questions are only for CSAT and NPS surveys`);
      if (name !== 'score' || fields.length !== 0) throw fail(`${where}: a survey has one rating question, its first field, with the key "score"`);
      if (f.hidden === true || f.from_url === true) throw fail(`${where}: the score question is always asked`);
      if (Array.isArray(f.conditions) && f.conditions.length) throw fail(`${where}: the score question is always shown`);
    } else if (survey && fields.length === 0) {
      throw fail('a survey starts with its score question (key "score", type "rating")');
    }

    // format: what a text answer must look like
    let format: TextFormat | undefined;
    const rawFormat = f.format;
    if (rawFormat !== undefined && rawFormat !== null && rawFormat !== '') {
      if (!TEXT_FORMATS.includes(rawFormat as TextFormat)) throw fail(`${where} has unknown format "${String(rawFormat)}"`);
      if (type !== 'text' && type !== 'textarea') throw fail(`${where}: only text fields can check a format`);
      format = rawFormat as TextFormat;
    }
    if (property?.object === 'contacts' && property.name === 'email') format = 'email';
    if (prop?.type === 'email' || prop?.type === 'phone') format = prop.type;
    let pattern: string | undefined;
    if (format === 'regex') {
      pattern = typeof f.pattern === 'string' ? f.pattern : '';
      if (!pattern || pattern.length > 500) throw fail(`${where}: the custom format needs a regular expression (up to 500 characters)`);
      try {
        patternRegExp(pattern);
      } catch {
        throw fail(`${where}: "${pattern}" is not a valid regular expression`);
      }
    }

    let options: FormField['options'];
    if (prop?.type === 'dropdown') {
      options = activeOptions(prop);
      if (options.length === 0) {
        if (strict) throw fail(`${where}: ${prop.label} has no options to choose from`);
        continue;
      }
    } else if (type === 'select' || type === 'multiselect') {
      const raw = Array.isArray(f.options) ? f.options : [];
      options = raw.map((o) => (typeof o === 'string' ? { value: o, label: o } : { value: String((o as { value?: unknown })?.value ?? ''), label: String((o as { label?: unknown })?.label ?? (o as { value?: unknown })?.value ?? '') }));
      options = options.filter((o) => o.value.trim()).map((o) => ({ value: o.value.trim().slice(0, 200), label: (o.label.trim() || o.value.trim()).slice(0, 200) }));
      if (options.length === 0 || options.length > 200) throw fail(`${where} needs 1 to 200 options`);
      if (new Set(options.map((o) => o.value)).size !== options.length) throw fail(`${where} lists an option twice`);
    }

    const field: FormField = {
      name,
      label: str(f.label, 300) ?? prop?.label ?? name,
      type,
      required: f.required === true,
      ...(str(f.placeholder, 200) ? { placeholder: str(f.placeholder, 200) } : {}),
      ...(str(f.help, 1000) ? { help: str(f.help, 1000) } : {}),
      ...(options ? { options } : {}),
      ...(format ? { format } : {}),
      ...(pattern ? { pattern } : {}),
      ...(pattern && str(f.pattern_message, 200) ? { pattern_message: str(f.pattern_message, 200) } : {}),
      ...(property ? { property } : {}),
      ...(prop && isMultiType(prop) ? { can_label: true } : {}),
      ...(type === 'rating' ? ratingAttributes(survey!.type, f) : {})
    };
    if (type === 'rating') field.required = true;

    if (f.from_url === true) {
      if (f.hidden === true) throw fail(`${where}: a field is either filled from the URL or set to a fixed value, not both`);
      if (property?.object === 'contacts' && property.name === 'email') throw fail(`${where}: the contact email must be asked on the form`);
      field.from_url = true;
      field.required = false;
      delete field.placeholder;
      delete field.help;
    }

    if (f.hidden === true) {
      if (!property) throw fail(`${where}: only contact and ticket property fields can be hidden`);
      field.hidden = true;
      field.required = false;
      try {
        field.value = cleanValue(field, f.value);
      } catch (err) {
        throw fail(`${where}: the hidden value ${(err as Error).message}`);
      }
      if (field.value === undefined) throw fail(`${where}: a hidden field needs a value`);
    }

    if (Array.isArray(f.conditions) && f.conditions.length) {
      if (field.hidden || field.from_url) throw fail(`${where}: hidden fields cannot have conditions`);
      const conditions: Condition[] = [];
      for (const c of f.conditions as Record<string, unknown>[]) {
        const source = fields.find((x) => x.name === c?.field);
        if (!source) {
          if (strict) throw fail(`${where}: a condition must point at a question earlier on the form`);
          continue;
        }
        const ops = OPERATORS[source.type];
        if (!ops || source.hidden) throw fail(`${where}: conditions can only use dropdown, checkbox and date questions ("${source.label}" is ${source.type})`);
        const operator = c.operator as ConditionOperator;
        if (!ops.includes(operator)) throw fail(`${where}: "${String(c.operator)}" does not work with "${source.label}"`);
        const cond: Condition = { field: source.name, operator };
        if (operator === 'is_any_of' || operator === 'is_none_of') {
          const values = (Array.isArray(c.value) ? c.value : [c.value]).map(String);
          const known = new Set(source.options ? source.options.map((o) => o.value) : scaleValues(source.scale!));
          const kept = values.filter((v) => known.has(v));
          if (kept.length === 0 || (strict && kept.length !== values.length)) {
            if (strict) throw fail(`${where}: pick one or more options of "${source.label}" for the condition`);
            continue;
          }
          cond.value = kept;
        } else if (operator === 'is_before' || operator === 'is_after' || operator === 'is_on') {
          if (typeof c.value !== 'string' || !DATE_RE.test(c.value)) throw fail(`${where}: the condition needs a date like 2026-12-31`);
          cond.value = c.value;
        } else if (operator === 'is_at_most' || operator === 'is_at_least') {
          const n = Number(c.value);
          const { min, max } = source.scale!;
          if (!Number.isInteger(n) || n < min || n > max) throw fail(`${where}: the condition needs a score from ${min} to ${max}`);
          cond.value = String(n);
        }
        conditions.push(cond);
      }
      if (conditions.length) field.conditions = conditions;
    }

    names.add(name);
    fields.push(field);
  }

  if (strict && fields.length === 0) throw fail('add at least one field');
  const contactFields = fields.filter((f) => f.property?.object === 'contacts');
  if (contactFields.length) {
    const email = contactFields.find((f) => f.property!.name === 'email');
    if (!email || email.hidden || email.from_url || email.conditions || !email.required) {
      throw fail('a form with contact properties needs the contact Email field, required and always shown (contacts are matched by email)');
    }
  }
  if (strict && !fields.some((f) => !f.hidden && !f.from_url)) throw fail('the form needs at least one field it asks');
  if (survey && !contactFields.some((f) => f.property!.name === 'email')) {
    throw fail('a survey needs the contact Email field, for people who open it without a personal link (it is skipped when they use one)');
  }
  const routing = await readRouting(def.routing, fields, strict, fail);
  let require: ConsentKind[] = [];
  if (def.require_consent !== undefined && def.require_consent !== null) {
    const given = Array.isArray(def.require_consent) ? def.require_consent : [def.require_consent];
    if (strict && given.some((x) => x !== 'terms' && !CONSENT_KINDS.includes(x as ConsentKind))) throw fail('require_consent is ["sms"] or left out (agreeing to the terms is always required)');
    require = CONSENT_KINDS.filter((k) => given.includes(k));
    if (strict && require.length && !asksForPhone(fields)) throw fail('require_consent needs a phone number question: only forms with one get the consent boxes');
  }
  let shown = fields;
  if (!strict && asksForPhone(fields)) {
    const s = await loadSmsConsentSettings();
    shown = withConsent(channelReady('whatsapp', await loadChannels()) ? withWhatsAppNotice(fields, s) : fields, s, require);
  }
  return {
    // shown and sent forms get the consent boxes; they are never saved
    fields: shown,
    submit_label: str(def.submit_label, 100) ?? 'Submit',
    success_message: str(def.success_message, 1000) ?? 'Thanks, your answers were sent.',
    ...(survey ? { survey } : {}),
    ...(def.address_lookup === true ? { address_lookup: true } : {}),
    ...(require.length ? { require_consent: require } : {}),
    ...(routing ? { routing } : {})
  };
}

// The routing block. Saving: every problem is an error. Serving: a block that
// no longer fits (the map was archived, a field was removed) is dropped, so
// the form still takes answers and shows its thank-you message.
async function readRouting(raw: unknown, fields: FormField[], strict: boolean, fail: (why: string) => ApiError): Promise<FormRouting | undefined> {
  if (raw === undefined || raw === null) return undefined;
  const problem = (why: string): undefined => {
    if (strict) throw fail(`routing: ${why}`);
    return undefined;
  };
  if (typeof raw !== 'object' || Array.isArray(raw)) return problem('must be an object');
  const r = raw as Record<string, unknown>;
  const mapId = String(r.map_id ?? '');
  if (!/^\d{1,18}$/.test(mapId)) return problem('map_id must be a territory map id');
  const map = await loadMap(pool, mapId).catch(() => null);
  if (!map) return problem('the territory map was not found (it may have been archived)');
  const contacts = await getObject('contacts');
  if (map.objectTypeId !== contacts.object_type_id) return problem('the territory map does not route contacts');
  // routing places the lead by where they are: the form must ask for the city,
  // state/province or zip/postal code of a contact address (the property's
  // part in an address group, Settings > Google Maps, not its label)
  const places = new Set((await addressGroups()).filter((g) => g.object === 'contacts')
    .flatMap((g) => [g.city, g.province, g.postal_code]).filter((n): n is string => !!n));
  if (!fields.some((f) => !f.hidden && f.property?.object === 'contacts' && places.has(f.property.name))) {
    return problem('the form needs a contact address field first: at least one of city, state/province or zip/postal code');
  }
  if (!fields.some((f) => f.property?.object === 'contacts' && f.property.name === map.keyProperty)) {
    const label = contacts.byName.get(map.keyProperty)?.label ?? map.keyProperty;
    return problem(`the form needs the contact field "${label}", which the map reads the zip from`);
  }
  let track: string | undefined;
  if (r.track !== undefined && r.track !== null && r.track !== '') {
    if (typeof r.track !== 'string' || !map.tracks.some((t) => t.key === r.track)) return problem('track must be one of the map\'s tracks');
    track = r.track;
  }
  let booking: FormRouting['booking'] = 'always';
  if (r.booking === 'never' || r.booking === 'always') booking = r.booking;
  else if (r.booking !== undefined && r.booking !== null) {
    const b = r.booking as Record<string, unknown>;
    const field = fields.find((f) => f.name === b?.field);
    if (!field || !['select', 'multiselect'].includes(field.type) || field.hidden) return problem('booking.field must be a dropdown question on the form');
    const values = Array.isArray(b.values) ? b.values.filter((v): v is string => typeof v === 'string' && v !== '') : [];
    if (!values.length || values.length > 50) return problem('booking.values must list 1 to 50 of that question\'s choices');
    booking = { field: field.name, values };
  }
  return { map_id: mapId, ...(track ? { track } : {}), booking };
}

const scaleValues = (scale: { min: number; max: number }) =>
  Array.from({ length: scale.max - scale.min + 1 }, (_, i) => String(scale.min + i));

// The scale and look of a survey's score question.
function ratingAttributes(type: SurveyType, f: Record<string, unknown>): Partial<FormField> {
  const style = type === 'csat' && RATING_STYLES.includes(f.style as RatingStyle) ? (f.style as RatingStyle) : 'numbers';
  const ends = type === 'nps' ? ['Not at all likely', 'Extremely likely'] : ['Very dissatisfied', 'Very satisfied'];
  return {
    scale: { ...SURVEY_SCALE[type] },
    style,
    low_label: str(f.low_label, 60) ?? ends[0],
    high_label: str(f.high_label, 60) ?? ends[1]
  };
}

// ---- surveys --------------------------------------------------------------------

// NPS: promoter 9-10, passive 7-8, detractor 0-6. CSAT: satisfied 4-5,
// neutral 3, dissatisfied 1-2.
export type ScoreGroup = 'promoter' | 'passive' | 'detractor' | 'satisfied' | 'neutral' | 'dissatisfied';
export function scoreGroup(type: SurveyType, score: number): ScoreGroup {
  if (type === 'nps') return score >= 9 ? 'promoter' : score >= 7 ? 'passive' : 'detractor';
  return score >= 4 ? 'satisfied' : score === 3 ? 'neutral' : 'dissatisfied';
}

// A new survey's starting definition: the score question, a comment box, and
// the contact Email (asked only when the survey is opened without a personal link).
export function defaultSurveyDefinition(type: SurveyType): Record<string, unknown> {
  return {
    survey: { type, resurvey_days: DEFAULT_RESURVEY_DAYS[type] },
    fields: [
      type === 'nps'
        ? { name: 'score', type: 'rating', label: 'How likely are you to recommend us to a friend or colleague?' }
        : { name: 'score', type: 'rating', label: 'How satisfied were you with our service?', style: 'numbers' },
      { name: 'comment', type: 'textarea', label: type === 'nps' ? 'What is the main reason for your score?' : 'Anything we could have done better?' },
      { property: { object: 'contacts', name: 'email' }, label: 'Email', required: true }
    ],
    submit_label: 'Send',
    success_message: 'Thank you for your feedback!'
  };
}

// What the browser gets: no hidden fields (their values may be internal, like
// an owner) and no property names.
// For a form with address lookup: which of its questions are parts of one
// address (by question name: the address group's number and the part), when
// the form asks for that address's street and suggestions are set up. The
// form page suggests addresses in the street box and fills the rest.
export async function addressFields(def: FormDefinition): Promise<Record<string, { group: number; part: string }> | null> {
  if (!def.address_lookup) return null;
  const groups = await activeAddressGroups();
  const out: Record<string, { group: number; part: string }> = {};
  groups.forEach((g, i) => {
    const found: [string, string][] = [];
    for (const f of def.fields) {
      if (f.hidden || f.from_url || !f.property || f.property.object !== g.object) continue;
      const part = (['street_1', 'street_2', 'city', 'province', 'postal_code', 'county', 'country'] as const).find((p) => g[p] === f.property!.name);
      if (part) found.push([f.name, part]);
    }
    if (found.some(([, part]) => part === 'street_1')) for (const [name, part] of found) out[name] = { group: i, part };
  });
  return Object.keys(out).length ? out : null;
}

// Questions the form page draws as one Address block: two or more asked
// questions in a row that are parts of the same address group, in the order
// the form lists them. label: the group's name ("Address" unless renamed in
// Settings > Google Maps). A form may ask only some parts (just the zip, or
// city and state); a lone part is drawn as an ordinary question.
export function addressBlocksOf(def: FormDefinition, groups: AddressGroup[]): { label: string; fields: string[] }[] {
  const asked = def.fields.filter((f) => !f.hidden && !f.from_url);
  const groupOf = (f: FormDefinition['fields'][number]) => {
    if (!f.property) return -1;
    return groups.findIndex((g) => g.object === f.property!.object &&
      (['street_1', 'street_2', 'city', 'province', 'postal_code', 'county', 'country'] as const).some((k) => g[k] === f.property!.name));
  };
  const out: { label: string; fields: string[] }[] = [];
  let run: { group: number; fields: string[] } | null = null;
  const flush = () => {
    if (run && run.fields.length >= 2) out.push({ label: groups[run.group].label?.trim() || 'Address', fields: run.fields });
    run = null;
  };
  for (const f of asked) {
    const g = groupOf(f);
    if (g < 0) { flush(); continue; }
    if (run && (run as { group: number }).group === g) (run as { fields: string[] }).fields.push(f.name);
    else { flush(); run = { group: g, fields: [f.name] }; }
  }
  flush();
  return out;
}

export async function addressBlocks(def: FormDefinition): Promise<{ label: string; fields: string[] }[]> {
  return addressBlocksOf(def, await addressGroups());
}

export function publicDefinition({ routing: _routing, address_lookup: _lookup, require_consent: _require, ...def }: FormDefinition) {
  return {
    ...def,
    fields: def.fields.filter((f) => !f.hidden).map(({ property: _p, hidden: _h, value: _v, ...f }) => f)
  };
}

// ---- conditions ----------------------------------------------------------------

const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : v === undefined || v === null || v === '' ? [] : [String(v)]);

export function conditionMet(c: Condition, v: unknown): boolean {
  const empty = v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && v.length === 0);
  switch (c.operator) {
    case 'is_empty': return empty;
    case 'is_not_empty': return !empty;
    case 'is_checked': return v === true;
    case 'is_not_checked': return v !== true;
    case 'is_any_of': return asList(v).some((x) => (c.value as string[]).includes(x));
    case 'is_none_of': return !asList(v).some((x) => (c.value as string[]).includes(x));
    case 'is_at_most': return typeof v === 'number' && v <= Number(c.value);
    case 'is_at_least': return typeof v === 'number' && v >= Number(c.value);
    default: {
      if (empty) return false;
      const day = String(v).slice(0, 10);
      const ref = String(c.value);
      return c.operator === 'is_before' ? day < ref : c.operator === 'is_after' ? day > ref : day === ref;
    }
  }
}

// Fields are shown in order; a field is shown when all its conditions hold,
// judged on the answers to fields that are themselves shown.
export function visibleFields(def: FormDefinition, values: Record<string, unknown>): Set<string> {
  const shown = new Set<string>();
  for (const f of def.fields) {
    if (f.hidden) continue;
    if ((f.conditions ?? []).every((c) => conditionMet(c, shown.has(c.field) ? values[c.field] : undefined))) shown.add(f.name);
  }
  return shown;
}

// ---- values --------------------------------------------------------------------

// One answer, checked and normalized; undefined means no answer. Throws a
// plain Error whose message completes "<label> ...".
function cleanValue(f: FormField, v: unknown): unknown {
  if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)) return undefined;
  switch (f.type) {
    case 'checkbox':
      if (v === true || v === 'true') return true;
      if (v === false || v === 'false') return undefined;
      throw new Error('must be checked or not');
    case 'number': {
      const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
      if (!Number.isFinite(n)) throw new Error('must be a number');
      return n;
    }
    case 'rating': {
      const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
      const { min, max } = f.scale!;
      if (!Number.isInteger(n) || n < min || n > max) throw new Error(`must be a score from ${min} to ${max}`);
      return n;
    }
    case 'select': {
      if (typeof v !== 'string' || !f.options!.some((o) => o.value === v)) throw new Error('must be one of the listed options');
      return v;
    }
    case 'multiselect': {
      const list = Array.isArray(v) ? v : [v];
      if (!list.every((x) => typeof x === 'string' && f.options!.some((o) => o.value === x))) throw new Error('must be among the listed options');
      return [...new Set(list as string[])];
    }
    case 'date': {
      if (typeof v !== 'string' || !DATE_RE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new Error('must be a date');
      return v;
    }
    case 'datetime': {
      const t = typeof v === 'string' ? Date.parse(v) : NaN;
      if (Number.isNaN(t)) throw new Error('must be a date and time');
      return new Date(t).toISOString();
    }
    default: {
      if (typeof v !== 'string') throw new Error('must be text');
      const s = v.trim();
      if (!s) return undefined;
      const max = FIELD_MAX[f.type] ?? 500;
      if (s.length > max) throw new Error(`must be at most ${max} characters`);
      if (f.type !== 'textarea' && /[\r\n]/.test(s)) throw new Error('must be a single line');
      if (f.format === 'email' && !EMAIL_RE.test(s)) throw new Error('must be an email address');
      if (f.format === 'email' && isGmailTypo(s)) throw new Error('looks like a typo: did you mean @gmail.com?');
      if (f.format === 'phone') {
        // stored as +18882345678ext9 (see phone.ts)
        const phone = checkPhone(s);
        if (!phone.valid) throw new Error(`must be a valid phone number (${phone.reason})`);
        return phone.value;
      }
      if (f.format === 'url' && !URL_RE.test(s)) throw new Error('must be a web address starting with http:// or https://');
      if (f.format === 'regex' && f.pattern && !patternMatches(f.pattern, s)) {
        // a custom message is shown as written, not after the label
        throw f.pattern_message ? Object.assign(new Error(f.pattern_message), { whole: true }) : new Error('is not in the expected format');
      }
      return s;
    }
  }
}

// Checks the visitor's answers: unknown keys are refused, answers to fields
// that are not shown are dropped, required shown fields must be answered.
// Hidden fields get their fixed values. skip: fields treated as not shown
// (the contact Email of a survey opened from a personal link).
export function cleanAnswers(def: FormDefinition, input: unknown, skip: ReadonlySet<string> = new Set()): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw badRequest('values must be an object');
  const given = input as Record<string, unknown>;
  const known = new Set(def.fields.filter((f) => !f.hidden && !skip.has(f.name)).flatMap((f) => (f.can_label ? [f.name, labelKey(f.name)] : [f.name])));
  const unknown = Object.keys(given).filter((k) => !known.has(k));
  if (unknown.length) throw badRequest(`unknown fields: ${unknown.join(', ')}`);

  // visibility depends on cleaned answers, so clean in order
  const out: Record<string, unknown> = {};
  const shown = new Set<string>();
  for (const f of def.fields) {
    if (f.hidden) {
      out[f.name] = f.value;
      continue;
    }
    if (skip.has(f.name)) continue;
    if (!(f.conditions ?? []).every((c) => conditionMet(c, shown.has(c.field) ? out[c.field] : undefined))) continue;
    shown.add(f.name);
    // from_url fields: whatever the page's URL carried, checked like any answer
    let v: unknown;
    try {
      v = cleanValue(f, given[f.name]);
    } catch (err) {
      const e = err as Error & { whole?: boolean };
      throw badRequest(e.whole ? e.message : `${f.label} ${e.message}`, { field: f.name });
    }
    if (v === undefined) {
      if (f.required) throw badRequest(f.consent ? 'Tick the required consent box to send this form.' : `${f.label} is required`, { field: f.name });
      continue;
    }
    out[f.name] = v;
    if (f.can_label) {
      let label: string | undefined;
      try {
        label = normalizeLabel(given[labelKey(f.name)] === '' ? undefined : given[labelKey(f.name)]);
      } catch (err) {
        if (err instanceof MultiValueError) throw badRequest(`${f.label}: ${err.message}`, { field: f.name });
        throw err;
      }
      if (label) out[labelKey(f.name)] = label;
    }
  }
  return out;
}

const PRESET_LABELS = new Set<string>([...MULTI_LABELS.email, ...MULTI_LABELS.phone]);

// "work" -> "Work"; the visitor's own words as typed
export function entryLabelText(label: string): string {
  return PRESET_LABELS.has(label) ? label.charAt(0).toUpperCase() + label.slice(1) : label;
}

function display(f: FormField, v: unknown, label?: unknown): string {
  if (typeof label === 'string' && label) return `${String(v)} (${entryLabelText(label)})`;
  if (f.type === 'checkbox') return v === true ? 'Yes' : 'No';
  if (f.options) return asList(v).map((x) => f.options!.find((o) => o.value === x)?.label ?? x).join(', ');
  return String(v);
}

export function summarize(def: FormDefinition, values: Record<string, unknown>) {
  return def.fields
    .filter((f) => values[f.name] !== undefined)
    .map((f) => ({
      name: f.name,
      label: f.label,
      value: display(f, values[f.name], f.can_label ? values[labelKey(f.name)] : undefined),
      ...(f.property ? { property: `${f.property.object}.${f.property.name}` } : {}),
      ...(f.hidden ? { hidden: true } : {})
    }));
}

// ---- submit --------------------------------------------------------------------

export interface SubmissionMeta {
  form: { id: string; name: string | null };
  pageUrl: string | null;
  origin: string;
  ip: string;
  userAgent: string | null;
  // more records the submission is associated with (a booking's booking page)
  associations?: { object: string; id: string }[];
  // the browser's page view visitor id (src/page-views.ts): ties its views to the contact
  visitorId?: string | null;
  // the contact a personal survey link names (survey-links.ts): used instead
  // of matching by the Email answer
  contactId?: string | null;
}

// Stores a submission and applies it: upserts the contact (by email), creates
// the ticket, and associates submission, form, contact and ticket. One transaction.
export async function applySubmission(
  client: pg.PoolClient, principal: Principal, def: FormDefinition, values: Record<string, unknown>, meta: SubmissionMeta
): Promise<{ submission: string; contact: string | null; ticket: string | null; routed: RouteResult | null; bookingKey: string | null }> {
  const props = (object: FormObject) => {
    const out: Record<string, unknown> = {};
    for (const f of def.fields) {
      if (f.property?.object !== object || values[f.name] === undefined) continue;
      // a labelled address or number is written as one entry (multi-values.ts toMulti)
      const label = f.can_label ? values[labelKey(f.name)] : undefined;
      out[f.property.name] = typeof label === 'string' && label ? { value: values[f.name], label } : values[f.name];
    }
    return out;
  };
  const plain = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as { value: unknown }).value : v);

  let contact: string | null = null;
  // a form with routing routes its own contact below, with its own track
  const upsertContact = (fn: () => Promise<void>) => (def.routing ? withoutAutoRouting(client, fn) : fn());
  await upsertContact(async () => {
  if (meta.contactId) {
    // a personal link: the contact is known; other contact answers update it
    contact = meta.contactId;
    const { email: _email, ...p } = props('contacts');
    if (Object.keys(p).length) {
      const contacts = await getObject('contacts');
      await updateRecord(client, contacts, principal, contact, await upsertProperties(client, contacts, 'email', contact, p));
    }
  } else if (def.fields.some((f) => f.property?.object === 'contacts')) {
    const contacts = await getObject('contacts');
    const p = props('contacts');
    contact = await findIdByUnique(client, contacts, 'email', plain(p.email));
    if (contact) {
      await updateRecord(client, contacts, principal, contact, await upsertProperties(client, contacts, 'email', contact, p));
    } else {
      contact = await createRecord(client, contacts, principal, p);
    }
  }
  });

  if (contact && agreedToTexts(def.fields, values)) await recordSmsConsent(client, contact);
  const whatsapp = contact && agreedToWhatsApp(def.fields, values);
  if (contact && whatsapp) await recordWhatsAppConsent(client, contact, `Form "${meta.form.name ?? 'Untitled'}": ${whatsapp}`);

  let routed: RouteResult | null = null;
  let booking: string | null = null;
  if (def.routing && contact) {
    routed = await routeRecord(client, principal, def.routing.map_id, contact, 'form', { track: def.routing.track ?? null, sourceId: meta.form.id });
    const want = def.routing.booking;
    const offer = want === 'always' || (want !== 'never' && asList(values[want.field]).some((v) => want.values.includes(v)));
    if (offer) booking = await bookingKey(client, routed.booking_page_id);
  }

  let ticket: string | null = null;
  if (def.fields.some((f) => f.property?.object === 'tickets')) {
    const tickets = await getObject('tickets');
    const p = props('tickets');
    const who = (plain(props('contacts').email) as string | undefined) ?? new Date().toISOString().slice(0, 10);
    if (p.name === undefined) p.name = `${meta.form.name ?? 'Form'}: ${who}`.slice(0, 200);
    ticket = await createRecord(client, tickets, principal, p, contact ? [{ object: 'contacts', id: contact }] : []);
  }

  const email = def.fields.find((f) => f.format === 'email' && typeof values[f.name] === 'string');
  const submissions = await getObject('form_submissions');
  const submission = await createRecord(client, submissions, principal, {
    name: `${meta.form.name ?? 'Form'}: ${email ? values[email.name] : new Date().toISOString().slice(0, 10)}`.slice(0, 200),
    form_id: meta.form.id,
    submitted_at: new Date().toISOString(),
    page_url: meta.pageUrl,
    ...trackingFromUrl(meta.pageUrl),
    submission_values: JSON.stringify(values),
    summary: JSON.stringify(summarize(def, values)),
    ...surveyColumns(def, values),
    ...routingColumns(routed, booking),
    origin: meta.origin,
    ip_address: meta.ip,
    user_agent: meta.userAgent
  }, [
    { object: 'forms', id: meta.form.id },
    ...(contact ? [{ object: 'contacts', id: contact }] : []),
    ...(ticket ? [{ object: 'tickets', id: ticket }] : []),
    ...(meta.associations ?? [])
  ]);
  if (contact && meta.visitorId) await identifyVisitor(client, meta.visitorId, contact);
  return { submission, contact, ticket, routed, bookingKey: booking };
}

// Where a form with territory routing sent the lead (migration 0203): the
// territory ("Everywhere else" when the map's fallback was used), the owner,
// and the booking page offered after sending (only when one was shown).
export function routingColumns(routed: RouteResult | null, bookingKey: string | null): Record<string, unknown> {
  if (!routed) return {};
  const territory = routed.territory ?? (routed.status === 'no_route' || routed.status === 'error' ? null : 'Everywhere else');
  return {
    ...(territory ? { routed_territory: territory } : {}),
    ...(routed.owner ? { routed_owner: routed.owner } : {}),
    ...(bookingKey && routed.booking_page_id ? { routed_booking_page_id: routed.booking_page_id } : {})
  };
}

// The submission's survey columns (migration 0193), for survey forms.
export function surveyColumns(def: FormDefinition, values: Record<string, unknown>): Record<string, unknown> {
  if (!def.survey || typeof values.score !== 'number') return {};
  const comment = typeof values.comment === 'string' && def.fields.some((f) => f.name === 'comment') ? values.comment : null;
  return { survey_type: def.survey.type, score: values.score, score_group: scoreGroup(def.survey.type, values.score), comment };
}

// ---- custom HTML -----------------------------------------------------------------

// What custom form HTML may contain: layout, text, images, form controls and
// <style>. No scripts, frames, event handlers or javascript: links. Forms lose
// action/method (the page posts to the API itself).
const HTML_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    'form', 'fieldset', 'legend', 'label', 'input', 'select', 'option', 'optgroup', 'textarea', 'button',
    'div', 'span', 'p', 'br', 'hr', 'section', 'header', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'u', 'small', 'a', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'style'
  ],
  allowedAttributes: {
    '*': ['class', 'id', 'style', 'title', 'hidden', 'role', 'data-*', 'aria-*'],
    form: ['novalidate'],
    label: ['for'],
    input: ['name', 'type', 'value', 'placeholder', 'required', 'checked', 'min', 'max', 'step', 'minlength', 'maxlength', 'pattern', 'autocomplete', 'size'],
    select: ['name', 'required', 'multiple', 'size'],
    option: ['value', 'selected', 'disabled'],
    textarea: ['name', 'rows', 'cols', 'placeholder', 'required', 'minlength', 'maxlength'],
    button: ['type'],
    a: ['href', 'target', 'rel'],
    img: ['src', 'alt', 'width', 'height'],
    th: ['colspan', 'rowspan'],
    td: ['colspan', 'rowspan']
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  // <style> is wanted (styling is the point); scripts stay out
  allowVulnerableTags: true,
  disallowedTagsMode: 'discard'
};

const MAX_HTML = 200_000;

type El = { name: string; attribs: Record<string, string> };

// Cleans the HTML and checks it against the form: a <form>, a control named
// after every field the form asks (of a kind that fits the field), a
// data-field wrapper for every field with conditions, a submit button, and no
// controls for unknown keys. Returns the cleaned HTML and what is wrong.
export function checkFormHtml(raw: string, def: FormDefinition): { html: string; problems: string[] } {
  const problems: string[] = [];
  if (raw.length > MAX_HTML) return { html: raw, problems: [`the HTML is longer than ${MAX_HTML} characters`] };
  const html = sanitizeHtml(raw, HTML_OPTIONS);
  const doc = parseDocument(html);
  const els = DomUtils.findAll(() => true, doc.children) as unknown as El[];
  const forms = els.filter((e) => e.name === 'form');
  if (forms.length !== 1) problems.push(forms.length ? 'use one <form> element, not several' : 'the HTML needs a <form> element');
  const inForm = forms.length ? (DomUtils.findAll(() => true, (forms[0] as unknown as { children: never[] }).children) as unknown as El[]) : els;

  const controls = inForm.filter((e) => ['input', 'select', 'textarea'].includes(e.name) && e.attribs.name);
  const byName = new Map<string, El[]>();
  for (const c of controls) byName.set(c.attribs.name, [...(byName.get(c.attribs.name) ?? []), c]);
  const type = (e: El) => (e.attribs.type ?? 'text').toLowerCase();

  // a labelable field may have its own label control ("<name>__label")
  const known = new Set(def.fields.filter((f) => !f.hidden).flatMap((f) => (f.can_label ? [f.name, labelKey(f.name)] : [f.name])));
  const unknown = [...byName.keys()].filter((n) => !known.has(n));
  if (unknown.length) problems.push(`controls with names that are not form fields: ${unknown.join(', ')}`);

  const missing: string[] = [];
  for (const f of def.fields) {
    // the form page adds the consent boxes itself when the HTML has none
    if (f.hidden || f.from_url || f.consent) continue;
    const found = byName.get(f.name) ?? [];
    if (found.length === 0) {
      missing.push(f.name);
      continue;
    }
    const fits =
      f.type === 'select' ? found.some((e) => e.name === 'select' || type(e) === 'radio')
      : f.type === 'multiselect' ? found.some((e) => (e.name === 'select' && 'multiple' in e.attribs) || type(e) === 'checkbox')
      : f.type === 'checkbox' ? found.some((e) => type(e) === 'checkbox')
      : f.type === 'textarea' ? found.some((e) => e.name === 'textarea' || e.name === 'input')
      : found.some((e) => e.name === 'input' || e.name === 'textarea');
    if (!fits) problems.push(`"${f.name}" (${f.label}) needs a ${f.type === 'select' ? '<select> or radio buttons' : f.type === 'multiselect' ? 'set of checkboxes or a <select multiple>' : f.type === 'checkbox' ? 'checkbox' : '<input> or <textarea>'}`);
    if (f.conditions?.length && !inForm.some((e) => e.attribs['data-field'] === f.name)) {
      problems.push(`"${f.name}" shows only under conditions, so wrap it in an element with data-field="${f.name}"`);
    }
  }
  if (missing.length) problems.push(`no control for these fields: ${missing.join(', ')}`);
  const submit = inForm.some((e) => (e.name === 'button' && (e.attribs.type ?? 'submit').toLowerCase() === 'submit') || (e.name === 'input' && type(e) === 'submit'));
  if (!submit) problems.push('the form needs a submit button');
  return { html, problems };
}

const one = (v: unknown) => (Array.isArray(v) ? v[0] : v);
const typeOfForm = (v: unknown): 'standard' | SurveyType => {
  const t = one(v);
  return t === 'csat' || t === 'nps' ? t : 'standard';
};
function definitionSurveyType(raw: unknown): SurveyType | null {
  try {
    const def = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const t = def?.survey?.type;
    return t === 'csat' || t === 'nps' ? t : null;
  } catch {
    return null;
  }
}

// A form's type is picked when it is made and never changes (its scores
// would mix). A new survey without a definition gets the starting one, and a
// definition must be a survey of the form's own type (or no survey for a
// standard form).
async function surveyType(properties: Record<string, unknown>, existing: Record<string, unknown> | null | undefined) {
  const type = existing ? typeOfForm(existing.form_type) : typeOfForm(properties.form_type);
  if (existing && 'form_type' in properties && typeOfForm(properties.form_type) !== type) {
    throw badRequest(`a form's type cannot change (this one is ${type === 'standard' ? 'a standard form' : `a ${type.toUpperCase()} survey`}). Make a new form of the type you want.`);
  }
  if (!existing && type !== 'standard' && (properties.definition === undefined || properties.definition === null || properties.definition === '')) {
    properties = { ...properties, definition: JSON.stringify(await readDefinition(defaultSurveyDefinition(type), true)) };
  }
  if (properties.definition !== undefined && properties.definition !== null && properties.definition !== '') {
    const given = definitionSurveyType(properties.definition);
    if ((type === 'standard' ? null : type) !== given) {
      throw badRequest(type === 'standard'
        ? 'this is a standard form, so its definition cannot be a survey. Make a new form with the type CSAT or NPS.'
        : `this form is a ${type.toUpperCase()} survey, so its definition needs "survey": {"type": "${type}"} and the score question first`);
    }
  }
  return properties;
}

// A form's page address (slug) is its only key (migration 0204): a new form
// without one gets a random one, 16 bytes as 32 hex characters, which the user
// can change; it can never be emptied.
export const newFormSlug = () => randomBytes(16).toString('hex');
function pageAddress(properties: Record<string, unknown>, existing: Record<string, unknown> | null | undefined) {
  if (!existing) return properties.slug ? properties : { ...properties, slug: newFormSlug() };
  if ('slug' in properties && !properties.slug) throw badRequest('A form needs a page address. Change it instead of removing it.', { property: 'slug' });
  return properties;
}

// The properties a stored definition fills, each with how it fills it.
function filledProperties(raw: unknown): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const def = typeof raw === 'string' ? JSON.parse(raw) : raw;
    for (const f of Array.isArray(def?.fields) ? def.fields : []) {
      if (f?.property) out.set(`${f.property.object}.${f.property.name}`, JSON.stringify([f.hidden === true, f.value ?? null, f.from_url === true]));
    }
  } catch {
    // not JSON: nothing is filled
  }
  return out;
}

// Answers are written with the form's own access, so whoever adds a property
// to a form must be able to change it themselves. What the form already filled
// stays as it is, and so may the contact Email, which every contact form needs.
async function assertMayFill(principal: Principal, raw: unknown, before: unknown): Promise<void> {
  if (!principal.permissions) return;
  const had = filledProperties(before);
  for (const [key, how] of filledProperties(raw)) {
    if (had.get(key) === how || key === 'contacts.email') continue;
    const [object, ...name] = key.split('.');
    if (!FORM_OBJECTS.includes(object as FormObject)) continue;
    const prop = (await getObject(object)).byName.get(name.join('.'));
    if (prop && propertyAccess(principal, prop) !== 'full') {
      throw forbidden(`your role cannot change the ${object === 'contacts' ? 'contact' : 'ticket'} property "${prop.api_name}", so you cannot add it to a form or change how a form fills it`);
    }
  }
}

// Every write to a form: when the HTML or the definition changes and the form
// has custom HTML, the HTML must still fit the definition. Stored cleaned.
onWrite('forms', async (_client, input, existing, _create, principal) => {
  const properties = await surveyType(pageAddress(cleanSlug(input), existing), existing);
  if ('definition' in properties) await assertMayFill(principal, properties.definition, existing?.definition);
  if (!('html' in properties) && !('definition' in properties)) return properties;
  const html = 'html' in properties ? properties.html : existing?.html;
  if (typeof html !== 'string' || !html.trim()) return 'html' in properties ? { ...properties, html: null } : properties;
  const rawDef = 'definition' in properties ? properties.definition : existing?.definition;
  if (typeof rawDef !== 'string' || !rawDef.trim()) throw badRequest('add the form fields in the builder before giving the form custom HTML');
  const def = await readDefinition(rawDef, false);
  const checked = checkFormHtml(html, def);
  if (checked.problems.length) {
    const what = 'html' in properties ? 'The HTML does not fit the form' : 'The form\'s custom HTML would no longer fit these fields';
    throw badRequest(`${what}: ${checked.problems.join('; ')}.`, { problems: checked.problems });
  }
  return 'html' in properties ? { ...properties, html: checked.html } : properties;
});
