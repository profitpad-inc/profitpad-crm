import { el, publicApi, pageUrlWith, queryParamsFromLocation, PublicApiError, type BookingResult, type ManagedMeeting, type PublicBookingPage } from './public-api';
import { injectFormCss, renderForm } from './form-renderer';
import { enhanceSelect } from './dropdown';
import { visitorField } from './visitor';
import { isGmailTypo } from '../lib/email-typo';

const GUEST_EMAIL_RE = /^(?!.*\.\.)[^@\s<>(),;:"[\]\\]+@[^@\s<>(),;:"[\]\\]+\.[^@\s<>(),;:"[\]\\]+$/;

// "15 min", "1 hr", "1 hr 30 min"
function lengthLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h ? `${h} hr` : '', m ? `${m} min` : ''].filter(Boolean).join(' ');
}

// The booking flow, drawn into a container: the hosted page (/p/book/,
// book.ts) and booking pages embedded in other websites (embed.js, inside a
// shadow root). Steps: the form before the time (if the page has one), a
// month calendar with open times in the visitor's time zone, the form after
// the time (if any), then the booking. Answers stay in the page until the
// booking is sent; the API checks them again and applies both forms in the
// same transaction as the booking.
//
// Embedded, every request comes from the website itself, so the API only
// answers websites listed in Settings -> Embed domains (the same list as forms).

export interface BookingMountOptions {
  apiBase: string;
  key: string;
  embedded: boolean;
  // where the form styles go: the page, or the embed's shadow root
  styleTarget: Document | ShadowRoot;
  onTheme: (theme: Record<string, string>) => void;
  // answers to start the page's forms with, by field name, instead of the
  // page's query parameters (shown after a form that routed the lead here)
  prefill?: URLSearchParams;
}

export function mountBooking(root: HTMLElement, opts: BookingMountOptions): void {
  const api = publicApi(opts.apiBase);
  const key = opts.key;
  // the visitor's manage link (#manage/<key>): reschedule or cancel a meeting
  const manageKey = key.startsWith('manage/') ? key.slice('manage/'.length) : null;
  let meeting: ManagedMeeting | null = null;
  let locationDetails: string | null = null;
  const loadedAt = Date.now();

  const LOCATION: Record<string, string> = { google_meet: 'Google Meet', teams: 'Microsoft Teams', zoom: 'Zoom', phone: 'Phone call', in_person: 'In person' };
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  let page: PublicBookingPage;
  let tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  let beforeValues: Record<string, unknown> | null = null;
  let afterValues: Record<string, unknown> | null = null;
  let honeypot = '';
  // guests the visitor added (chips) and the address still being typed, kept while they move between steps
  let guests: string[] = [];
  let guestText = '';
  let guestsOpen = false;
  let guestError: HTMLElement | null = null;
  let chosen: string | null = null;
  // the meeting length picked (minutes); the page's default at first
  let duration = 0;
  let notice: string | null = null;
  // calendar: the month shown (in the visitor's zone) and its open times by day
  let month = { y: 0, m: 0 };
  let slotsByDay = new Map<string, string[]>();
  let pickedDay: string | null = null;
  let loadingSlots = false;
  let slotError: string | null = null;

  // one formatter per zone and look: making one takes far longer than using it
  const formatters = new Map<string, Intl.DateTimeFormat>();
  const formatter = (locale: string | undefined, o: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => {
    const k = `${locale}|${tz}|${JSON.stringify(o)}`;
    const f = formatters.get(k) ?? new Intl.DateTimeFormat(locale, { timeZone: tz, ...o });
    formatters.set(k, f);
    return f;
  };
  const dayKey = (d: Date) => formatter('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const fmt = (o: Intl.DateTimeFormatOptions) => formatter(undefined, o);
  const longDate = (d: Date) => fmt({ weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(d);
  const clock = (d: Date) => fmt({ hour: 'numeric', minute: '2-digit' }).format(d);
  // A time zone as a place: "Toronto, Eastern Time" (the IANA name, such as
  // America/Toronto, is kept as the value and shown on hover)
  const zoneLabels = new Map<string, string>();
  const zoneLabel = (z: string): string => {
    const known = zoneLabels.get(z);
    if (known) return known;
    const city = (z.split('/').pop() ?? z).replace(/_/g, ' ');
    let label = city;
    try {
      const generic = new Intl.DateTimeFormat(undefined, { timeZone: z, timeZoneName: 'longGeneric' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value;
      if (generic && generic !== city) label = `${city}, ${generic}`;
    } catch { /* an unknown zone keeps its city */ }
    zoneLabels.set(z, label);
    return label;
  };
  const zones = (): string[] => (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [tz];

  // the page the visitor is on: the hosted page, or the website embedding it
  function pageUrl(): string {
    return pageUrlWith(queryParamsFromLocation());
  }

  function message(text: string): void {
    root.replaceChildren(el('main', { class: 'pp-page' }, el('div', { class: 'pp-card pp-center' }, el('p', {}, text))));
  }

  type Step = 'before' | 'time' | 'after' | 'done' | 'manage';
  let lastStep: Step | null = null;

  function shell(step: Step, ...content: (Node | null)[]): void {
    render(step, content, null);
  }

  // side: a column on the right that starts at the top of the card and takes
  // its height from the main column (it scrolls inside, never grows the card)
  function render(step: Step, content: (Node | null)[], side: HTMLElement | null): void {
    const steps: [Step, string][] = [
      ...(page.form_before ? [['before', 'Your details'] as [Step, string]] : []),
      ['time', 'Time'],
      ...(page.form_after ? [['after', 'A few questions'] as [Step, string]] : []),
      ['done', 'Booked']
    ];
    const facts = [lengthsText(), page.host_name ? `with ${page.host_name}` : null, page.location_type ? LOCATION[page.location_type] : null].filter(Boolean);
    const main = [
      el('h1', {}, page.name ?? 'Book a meeting'),
      el('div', { class: 'bk-facts' }, ...facts.map((f) => el('span', { class: 'bk-fact' }, f as string))),
      page.description ? el('p', { class: 'pp-muted bk-intro' }, page.description) : null,
      step === 'done' || manageKey ? null : stepPills(steps, step),
      notice ? el('p', { class: 'pp-error', role: 'alert' }, notice) : null,
      el('div', { class: 'bk-step' }, ...content)
    ];
    root.replaceChildren(el('main', { class: 'pp-page bk-page' }, side
      ? el('div', { class: 'pp-card bk-split' }, el('div', { class: 'bk-main' }, ...main), el('aside', { class: 'bk-side' }, el('div', { class: 'bk-side-inner' }, side)))
      : el('div', { class: 'pp-card' }, ...main)));
    notice = null;
    // embedded: bring the top of a new step into view
    if (opts.embedded && lastStep !== null && step !== lastStep && root.getBoundingClientRect().top < 0) {
      const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      root.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
    }
    lastStep = step;
  }

  // Steps with ">" between them; earlier steps can be clicked to go back.
  function stepPills(steps: [Step, string][], current: Step): HTMLElement {
    const at = steps.findIndex(([s]) => s === current);
    const back: Partial<Record<Step, () => void>> = { before: showBefore, time: () => void showPicker() };
    const parts: HTMLElement[] = [];
    steps.forEach(([s, label], i) => {
      if (i > 0) parts.push(el('span', { class: 'bk-step-sep', 'aria-hidden': 'true' }, '›'));
      const go = i < at ? back[s] : undefined;
      if (go) {
        const b = el('button', { class: 'bk-step-pill', type: 'button' }, label);
        b.addEventListener('click', go);
        parts.push(b);
      } else {
        parts.push(el('span', { class: `bk-step-pill${s === current ? ' on' : ''}`, 'aria-current': s === current ? 'step' : undefined }, label));
      }
    });
    return el('nav', { class: 'bk-steps', 'aria-label': 'Steps' }, ...parts);
  }

  // "30 min", or "15 min, 30 min or 1 hr" when the visitor can pick
  function lengthsText(): string {
    const all = (page.durations?.length ? page.durations : [page.duration_minutes]).map(lengthLabel);
    return all.length > 1 ? `${all.slice(0, -1).join(', ')} or ${all[all.length - 1]}` : all[0];
  }

  function formFor(which: 'before' | 'after') {
    const f = which === 'before' ? page.form_before! : page.form_after!;
    return { ...f, description: null, theme: page.theme };
  }

  // ---- step 1: form before the time ----------------------------------------------------

  function showBefore(): void {
    const holder = el('div', {});
    shell('before', holder);
    renderForm(holder, {
      apiBase: opts.apiBase,
      key,
      form: formFor('before'),
      ...(opts.prefill ? { params: opts.prefill } : {}),
      checkPhone: (n) => api.bookingPhone(key, n),
      submitLabel: 'Next',
      initialValues: beforeValues ?? undefined,
      onSubmit: async (values, bot) => {
        await api.bookingBefore(key, values);
        beforeValues = values;
        honeypot ||= bot.hp;
        await showPicker(!month.y);
      }
    });
  }

  // ---- step 2: date and time -------------------------------------------------------------

  // this month's times, asked for together with the page itself (load)
  let early: { month: string; at: number; answer: Promise<{ slots: string[] }> } | null = null;
  const thisMonth = () => {
    const [y, m] = dayKey(new Date()).split('-').map(Number);
    return { y, m };
  };
  // every day the grid shows, widened for any time zone
  function shownDays(): [number, number] {
    const { start, cells } = grid();
    return [Math.max(Date.now(), start - 14 * 3600000), start + cells * 86400000 + 14 * 3600000];
  }
  function askEarly(): void {
    month = thisMonth();
    const [from, to] = shownDays();
    const answer = api.bookingSlots(key, new Date(from), new Date(to));
    answer.catch(() => undefined); // loadMonth says what went wrong
    early = { month: monthKey(month.y, month.m), at: Date.now(), answer };
    month = { y: 0, m: 0 };
  }

  async function loadMonth(): Promise<void> {
    loadingSlots = true;
    slotError = null;
    const [from, until] = shownDays();
    const to = Math.min(until, Date.now() + (page.max_days_ahead + 1) * 86400000);
    // used once, in its first minute, for the page's own meeting length
    const asked = early;
    early = null;
    const known = asked && asked.month === monthKey(month.y, month.m) && Date.now() - asked.at < 60000 && duration === page.duration_minutes ? asked.answer : null;
    slotsByDay = new Map();
    if (to > from) {
      try {
        const { slots } = manageKey ? await api.manageSlots(manageKey, new Date(from), new Date(to), duration) : await (known ?? api.bookingSlots(key, new Date(from), new Date(to), duration));
        for (const s of slots) {
          const k = dayKey(new Date(s));
          slotsByDay.set(k, [...(slotsByDay.get(k) ?? []), s]);
        }
      } catch (err) {
        slotError = (err as Error).message;
      }
    }
    loadingSlots = false;
  }

  const monthKey = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`;
  const utcDayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);

  // The month's grid: whole weeks from the Sunday on or before the 1st to the
  // Saturday on or after the last day (start as a UTC midnight).
  function grid(): { start: number; cells: number } {
    const first = Date.UTC(month.y, month.m - 1, 1);
    const lead = new Date(first).getUTCDay();
    const days = new Date(Date.UTC(month.y, month.m, 0)).getUTCDate();
    return { start: first - lead * 86400000, cells: Math.ceil((lead + days) / 7) * 7 };
  }
  const inMonth = (k: string) => k.startsWith(monthKey(month.y, month.m));

  function shiftMonth(by: number): void {
    const d = new Date(Date.UTC(month.y, month.m - 1 + by, 1));
    month = { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1 };
    pickedDay = null;
  }

  async function showPicker(first = false): Promise<void> {
    if (!month.y || first) month = thisMonth();
    render('time', [el('p', { class: 'pp-muted' }, 'Finding open times…')], el('div', {}));
    await loadMonth();
    // nothing left this month: start on the next one
    if (first && ![...slotsByDay.keys()].some(inMonth) && !slotError) {
      shiftMonth(1);
      await loadMonth();
    }
    if (!pickedDay || !slotsByDay.has(pickedDay)) pickedDay = [...slotsByDay.keys()].filter(inMonth).sort()[0] ?? null;
    drawPicker();
  }

  function drawPicker(): void {
    const today = dayKey(new Date());
    const [ty, tm] = today.split('-').map(Number);
    const last = new Date(Date.now() + page.max_days_ahead * 86400000);
    const [ly, lm] = dayKey(last).split('-').map(Number);
    const canBack = month.y * 12 + month.m > ty * 12 + tm;
    const canNext = month.y * 12 + month.m < ly * 12 + lm;
    const title = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(month.y, month.m - 1, 1)));

    const { start, cells: count } = grid();
    const cells: HTMLElement[] = DOW.map((d) => el('div', { class: 'bk-dow', 'aria-hidden': 'true' }, d));
    // the bar under each open day: its number of open times against the busiest day shown
    const most = Math.max(1, ...[...slotsByDay.values()].map((t) => t.length));
    const dayName = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
    for (let i = 0; i < count; i++) {
      const k = utcDayKey(start + i * 86400000);
      const open = slotsByDay.has(k);
      const n = slotsByDay.get(k)?.length ?? 0;
      // days of the months before and after are shown faded; open ones can still be picked
      const other = !inMonth(k);
      const name = dayName.format(new Date(start + i * 86400000));
      const b = el('button', {
        class: `bk-date${open ? ' open' : ''}${other ? ' other' : ''}${k === pickedDay ? ' picked' : ''}${k === today ? ' today' : ''}`,
        type: 'button', disabled: !open,
        'aria-label': open ? `${name}, ${n} open ${n === 1 ? 'time' : 'times'}` : `${name}, no open times`,
        'aria-pressed': open ? String(k === pickedDay) : undefined,
        'aria-current': k === today ? 'date' : undefined,
        style: open ? `--fill: ${Math.max(0.15, n / most).toFixed(2)}` : undefined
      }, String(Number(k.slice(8))));
      if (open) b.addEventListener('click', () => { pickedDay = k; drawPicker(); });
      cells.push(b);
    }
    const back = el('button', { class: 'bk-nav', type: 'button', disabled: !canBack || loadingSlots, 'aria-label': 'Previous month' }, '‹');
    const next = el('button', { class: 'bk-nav', type: 'button', disabled: !canNext || loadingSlots, 'aria-label': 'Next month' }, '›');
    back.addEventListener('click', async () => { shiftMonth(-1); await loadMonth(); drawPicker(); });
    next.addEventListener('click', async () => { shiftMonth(1); await loadMonth(); drawPicker(); });

    const times = pickedDay ? slotsByDay.get(pickedDay) ?? [] : [];
    // the day's times as a timetable: morning, afternoon, evening (in the visitor's zone)
    const hourOf = (s: string) => Number(fmt({ hour: 'numeric', hourCycle: 'h23' }).format(new Date(s)));
    const parts: [string, string[]][] = [['Morning', []], ['Afternoon', []], ['Evening', []]];
    for (const s of times) {
      const h = hourOf(s);
      parts[h < 12 ? 0 : h < 17 ? 1 : 2][1].push(s);
    }
    const timeList = el('div', { class: 'bk-times' },
      ...parts.filter(([, list]) => list.length).map(([label, list]) => el('div', { class: 'bk-part', role: 'group', 'aria-label': label },
        el('p', { class: 'bk-part-title', 'aria-hidden': 'true' }, label),
        el('div', { class: 'bk-part-times' }, ...list.map((s) => {
          const b = el('button', { class: 'bk-time', type: 'button' }, clock(new Date(s)));
          b.addEventListener('click', () => pick(s));
          return b;
        })))),
      ...(!pickedDay ? [el('p', { class: 'pp-muted' }, slotsByDay.size ? 'Pick a day.' : 'No open times this month.')] : []));
    // a fade at the bottom while there are more times below
    const timesBox = el('div', { class: 'bk-times-box' }, timeList);
    const fade = () => timesBox.classList.toggle('more', timeList.scrollTop + timeList.clientHeight < timeList.scrollHeight - 4);
    timeList.addEventListener('scroll', fade);
    new ResizeObserver(fade).observe(timeList);

    const zoneSelect = el('select', { 'aria-label': 'Time zone' }, el('option', { value: tz, selected: true, title: tz }, zoneLabel(tz)));
    // some 400 zones, and the browser takes a while to name them: only when the list is opened
    const zonePicker = enhanceSelect(zoneSelect, {
      fill: () => {
        if (zoneSelect.options.length > 1) return;
        zoneSelect.append(...zones().filter((z) => z !== tz).map((z) => el('option', { value: z, title: z }, zoneLabel(z))));
      }
    });
    zoneSelect.addEventListener('change', async () => {
      tz = zoneSelect.value;
      await loadMonth();
      if (pickedDay && !slotsByDay.has(pickedDay)) pickedDay = [...slotsByDay.keys()].filter(inMonth).sort()[0] ?? null;
      drawPicker();
    });

    // the visitor's choice of length, when the page offers more than one
    const lengths = page.durations?.length > 1 ? el('div', { class: 'bk-lengths', role: 'radiogroup', 'aria-label': 'Meeting length' },
      ...page.durations.map((n) => {
        const b = el('button', { class: `bk-length${n === duration ? ' on' : ''}`, type: 'button', role: 'radio', 'aria-checked': String(n === duration) }, lengthLabel(n));
        b.addEventListener('click', async () => {
          if (n === duration) return;
          duration = n;
          await loadMonth();
          if (!pickedDay || !slotsByDay.has(pickedDay)) pickedDay = [...slotsByDay.keys()].filter(inMonth).sort()[0] ?? null;
          drawPicker();
        });
        return b;
      })) : null;

    // right column, from the top of the card: time zone, length, the day's times
    render('time', [
      slotError ? el('p', { class: 'pp-error', role: 'alert' }, slotError) : null,
      el('div', { class: 'bk-month-head' }, back, el('strong', {}, title), next),
      el('div', { class: 'bk-grid' }, ...cells),
      manageKey ? backLink('Keep the current time', showManage) : page.form_before ? backLink('Change your details', showBefore) : null
    ], el('div', { class: 'bk-side-col' },
      el('div', { class: 'bk-tz' }, 'Times are shown in', zonePicker.element),
      lengths,
      pickedDay ? el('div', { class: 'bk-day' },
        el('strong', { class: 'bk-day-title' }, longDate(new Date(times[0]))),
        el('span', { class: 'bk-day-count' }, `${times.length} open ${times.length === 1 ? 'time' : 'times'}`)) : null,
      timesBox));
  }

  function backLink(text: string, to: () => void): HTMLElement {
    const b = el('button', { class: 'bk-link', type: 'button' }, text);
    b.addEventListener('click', to);
    return el('p', {}, b);
  }

  function chosenBox(): HTMLElement {
    const change = el('button', { class: 'bk-link', type: 'button' }, 'Change');
    change.addEventListener('click', () => void showPicker());
    const d = new Date(chosen!);
    return el('div', { class: 'bk-chosen' }, el('strong', {}, `${longDate(d)}, ${clock(d)} (${tz.replace(/_/g, ' ')}), ${lengthLabel(duration)}`), change);
  }

  function pick(start: string): void {
    chosen = start;
    if (manageKey) showMove();
    else if (page.form_after) showAfter();
    else showConfirm();
  }

  // ---- guests: extra people on the invite (pages that allow them) -----------------------

  function guestsBox(): HTMLElement | null {
    const max = page.max_guests ?? 0;
    if (max <= 0) return null;
    const box = el('div', { class: 'bk-guests' });
    guestError = el('div', { class: 'pcrm-error', role: 'alert' });
    const draw = () => {
      if (!guestsOpen) {
        const add = el('button', { class: 'pp-btn', type: 'button' }, '+ Add guests');
        add.addEventListener('click', () => {
          guestsOpen = true;
          draw();
          box.querySelector('input')?.focus();
        });
        box.replaceChildren(el('p', {}, add));
        return;
      }
      // the address chips and a borderless input, outlined together as one box
      const input = el('input', { id: 'bk-guest-emails', type: 'text', inputmode: 'email', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' }) as HTMLInputElement;
      const chips = el('div', { class: 'bk-emails' });
      const setError = (text: string) => {
        guestError!.textContent = text;
        chips.classList.toggle('pcrm-invalid', !!text);
      };
      const drawChips = () => {
        input.value = guestText;
        input.placeholder = guests.length ? '' : 'jane@example.com, john@example.com';
        // only the chips are redrawn: moving the input would take the focus out of it
        chips.querySelectorAll('.bk-chip').forEach((c) => c.remove());
        if (input.parentElement !== chips) chips.append(input);
        input.before(...guests.map((email, i) => {
          const x = el('button', { class: 'bk-chip-x', type: 'button', 'aria-label': `Remove ${email}` }, '×');
          x.addEventListener('click', (e) => {
            e.stopPropagation();
            guests.splice(i, 1);
            setError('');
            drawChips();
            input.focus();
          });
          return el('span', { class: 'bk-chip' }, email, x);
        }));
      };
      // Each finished address becomes a chip; one that fails stays in the box to be fixed.
      const commit = (parts: string[], rest: string) => {
        let bad: string | null = null;
        for (const part of parts) {
          if (bad) { bad += `, ${part}`; continue; }
          try {
            addGuest(part);
          } catch (err) {
            setError((err as Error).message);
            bad = part;
          }
        }
        if (!bad) setError('');
        guestText = bad ? (rest ? `${bad}, ${rest}` : bad) : rest;
        drawChips();
      };
      input.addEventListener('input', (e) => {
        // a typed space is left alone (macOS text replacement fires on it); the next key ends the address
        if ((e as InputEvent).inputType === 'insertText' && /^\s+$/.test((e as InputEvent).data || '')) return;
        const parts = input.value.split(/[\s,;]+/);
        const rest = parts.pop() ?? '';
        if (parts.some(Boolean)) commit(parts.filter(Boolean), rest);
        else {
          guestText = input.value;
          if (guestError!.textContent) setError('');
        }
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (input.value.trim()) commit([input.value.trim()], '');
        } else if (e.key === 'Backspace' && !input.value && guests.length) {
          guests.pop();
          setError('');
          drawChips();
        }
      });
      input.addEventListener('blur', () => {
        if (input.value.trim()) commit([input.value.trim()], '');
      });
      chips.addEventListener('click', () => input.focus());
      drawChips();
      // drawn like the forms' fields
      const field = el('div', { class: 'pcrm-form' }, el('div', { class: 'pcrm-field' },
        el('label', { class: 'pcrm-label', for: 'bk-guest-emails' }, 'Guest emails'),
        el('div', { class: 'pcrm-help' }, `They get the calendar invite too. Press comma or Enter after each address, up to ${max}.`),
        chips,
        guestError));
      if (page.theme.primary) field.style.setProperty('--pcrm-primary', page.theme.primary);
      box.replaceChildren(field);
    };
    draw();
    return box;
  }

  // Checks one address the way the API does and adds it (a repeat is ignored).
  function addGuest(raw: string): void {
    const max = page.max_guests ?? 0;
    const email = raw.trim().toLowerCase();
    if (!email) return;
    if (email.length > 254 || !GUEST_EMAIL_RE.test(email)) throw new Error(`${raw.trim()} is not a valid email address.`);
    if (isGmailTypo(email)) throw new Error(`${raw.trim()}: did you mean @gmail.com? Please check the address.`);
    if (guests.includes(email)) return;
    if (guests.length >= max) throw new Error(`You can add up to ${max} guest${max === 1 ? '' : 's'}.`);
    guests.push(email);
  }

  function showGuestError(text: string): void {
    if (!guestError) return;
    guestError.textContent = text;
    guestError.parentElement?.querySelector('.bk-emails')?.classList.add('pcrm-invalid');
  }

  // The guest addresses, with anything still typed in the box added first.
  function readGuests(): string[] {
    if ((page.max_guests ?? 0) <= 0) return [];
    const parts = guestText.split(/[\s,;]+/).filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      try {
        addGuest(parts[i]);
      } catch (err) {
        guestText = parts.slice(i).join(', ');
        throw err;
      }
    }
    guestText = '';
    return [...guests];
  }

  // ---- step 3: form after the time, or a plain confirm ---------------------------------

  function showAfter(): void {
    const holder = el('div', {});
    shell('after', chosenBox(), guestsBox(), holder);
    renderForm(holder, {
      apiBase: opts.apiBase,
      key,
      form: formFor('after'),
      ...(opts.prefill ? { params: opts.prefill } : {}),
      checkPhone: (n) => api.bookingPhone(key, n),
      submitLabel: 'Book',
      initialValues: afterValues ?? undefined,
      onSubmit: async (values, bot) => {
        afterValues = values;
        honeypot ||= bot.hp;
        await book();
      }
    });
  }

  function showConfirm(): void {
    const button = el('button', { class: 'pp-btn primary', type: 'button' }, 'Book');
    const error = el('p', { class: 'pp-error', role: 'alert' });
    button.addEventListener('click', async () => {
      button.disabled = true;
      error.textContent = '';
      try {
        await book();
      } catch (err) {
        error.textContent = (err as Error).message;
        button.disabled = false;
      }
    });
    shell('after', chosenBox(), guestsBox(), error, el('div', { class: 'pp-actions' }, button));
  }

  // ---- booking -------------------------------------------------------------------------

  // Errors on the after form are thrown back to it (shown under the field);
  // others send the visitor back to the step that needs fixing.
  async function book(): Promise<void> {
    let guestList: string[];
    try {
      guestList = readGuests();
    } catch (err) {
      showGuestError((err as Error).message);
      throw new Error('Please check the guest email addresses.');
    }
    let res: BookingResult;
    try {
      res = await api.book(key, {
        start: chosen!,
        duration,
        ...(guestList.length ? { guests: guestList } : {}),
        // the visitor's time zone, for the times in their emails
        timezone: tz,
        ...(page.form_before ? { before: { values: beforeValues ?? {} } } : {}),
        ...(page.form_after ? { after: { values: afterValues ?? {} } } : {}),
        page_url: pageUrl(),
        ...visitorField(),
        _hp: honeypot,
        _elapsed: Date.now() - loadedAt
      });
    } catch (err) {
      const e = err as PublicApiError;
      if (e.status === 409) {
        notice = 'That time was just taken. Pick another.';
        chosen = null;
        void showPicker();
        return;
      }
      if (e.field === 'guests') {
        showGuestError(e.message);
        throw new Error('Please check the guest email addresses.');
      }
      if (e.form === 'before' && page.form_before) {
        notice = e.message;
        showBefore();
        return;
      }
      throw err;
    }
    showDone(res);
  }

  // ---- manage link: the meeting, cancel, reschedule -----------------------------------

  const when = (start: Date, end: Date) => `${longDate(start)}, ${clock(start)} to ${clock(end)}`;

  function meetingFacts(start: Date, end: Date, url: string | null, details: string | null): HTMLElement {
    const where = url
      ? el('a', { href: url, target: '_blank', rel: 'noreferrer' }, url)
      : details ?? (page.location_type ? LOCATION[page.location_type] : null);
    return el('dl', { class: 'pp-meta' },
      el('dt', {}, 'When'), el('dd', {}, when(start, end)),
      el('dt', {}, 'Time zone'), el('dd', {}, zoneLabel(tz)),
      ...(where ? [el('dt', {}, 'Where'), el('dd', {}, where)] : []));
  }

  function showManage(): void {
    const m = meeting!;
    const start = new Date(m.start);
    if (m.status === 'cancelled') {
      shell('manage', el('div', { class: 'bk-done' }, el('h2', {}, 'This meeting was cancelled'), meetingFacts(start, new Date(m.end), null, null)));
      return;
    }
    if (!m.can_change) {
      shell('manage', el('div', { class: 'bk-done' }, el('h2', {}, 'Your meeting'), meetingFacts(start, new Date(m.end), m.meeting_url, locationDetails),
        el('p', { class: 'pp-muted' }, 'This meeting can no longer be changed online.')));
      return;
    }
    const move = el('button', { class: 'pp-btn primary', type: 'button' }, 'Reschedule');
    move.addEventListener('click', () => void showPicker(true));
    const cancel = el('button', { class: 'pp-btn', type: 'button' }, 'Cancel meeting');
    cancel.addEventListener('click', showCancel);
    shell('manage', el('div', { class: 'bk-done' },
      el('h2', {}, m.attendee_name ? `Your meeting, ${m.attendee_name}` : 'Your meeting'),
      meetingFacts(start, new Date(m.end), m.meeting_url, locationDetails),
      el('div', { class: 'pp-actions' }, m.can_reschedule ? move : null, cancel)));
  }

  function showCancel(): void {
    const reason = el('textarea', { rows: '3', maxlength: '2000', placeholder: 'Optional' });
    const confirm = el('button', { class: 'pp-btn bk-danger', type: 'button' }, 'Cancel meeting');
    const keep = el('button', { class: 'pp-btn', type: 'button' }, 'Keep it');
    const error = el('p', { class: 'pp-error', role: 'alert' });
    keep.addEventListener('click', showManage);
    confirm.addEventListener('click', async () => {
      confirm.disabled = true;
      error.textContent = '';
      try {
        await api.cancelMeeting(manageKey!, reason.value.trim());
        meeting = { ...meeting!, status: 'cancelled', can_change: false };
        shell('done', el('div', { class: 'bk-done' },
          el('h2', {}, 'Your meeting is cancelled'),
          el('p', { class: 'pp-muted' }, 'A cancellation is on its way to your email.')));
      } catch (err) {
        error.textContent = (err as Error).message;
        confirm.disabled = false;
      }
    });
    const m = meeting!;
    shell('manage', el('div', { class: 'bk-done' },
      el('h2', {}, 'Cancel this meeting?'),
      meetingFacts(new Date(m.start), new Date(m.end), null, null),
      el('label', { class: 'bk-reason' }, 'Reason', reason),
      error,
      el('div', { class: 'pp-actions' }, confirm, keep)));
  }

  function showMove(): void {
    const button = el('button', { class: 'pp-btn primary', type: 'button' }, 'Move my meeting');
    const error = el('p', { class: 'pp-error', role: 'alert' });
    button.addEventListener('click', async () => {
      button.disabled = true;
      error.textContent = '';
      try {
        const res = await api.rescheduleMeeting(manageKey!, chosen!, duration);
        meeting = { ...meeting!, start: res.start, end: res.end };
        showDone(res, true);
      } catch (err) {
        if ((err as PublicApiError).status === 409 && (err as PublicApiError).message.includes('taken')) {
          notice = 'That time was just taken. Pick another.';
          chosen = null;
          void showPicker();
          return;
        }
        error.textContent = (err as Error).message;
        button.disabled = false;
      }
    });
    const m = meeting!;
    shell('manage',
      el('p', { class: 'pp-muted' }, `Now: ${when(new Date(m.start), new Date(m.end))}`),
      chosenBox(), error, el('div', { class: 'pp-actions' }, button));
  }

  function showDone(res: BookingResult, moved = false): void {
    const start = new Date(res.start);
    const where = res.meeting_url
      ? el('a', { href: res.meeting_url, target: '_blank', rel: 'noreferrer' }, res.meeting_url)
      : res.location_details ?? (res.location_type ? LOCATION[res.location_type] : null);
    shell('done', el('div', { class: 'bk-done' },
      el('h2', {}, moved ? 'Your meeting was moved' : 'You are booked'),
      el('dl', { class: 'pp-meta' },
        el('dt', {}, 'When'), el('dd', {}, `${longDate(start)}, ${clock(start)} to ${clock(new Date(res.end))}`),
        el('dt', {}, 'Time zone'), el('dd', {}, zoneLabel(tz)),
        ...(where ? [el('dt', {}, 'Where'), el('dd', {}, where)] : [])),
      res.location_details && res.meeting_url ? el('p', { class: 'bk-message' }, res.location_details) : null,
      el('p', { class: 'pp-muted' }, moved ? 'An updated invite is on its way to your email.' : 'A calendar invite is on its way to your email.'),
      res.confirmation_message ? el('p', { class: 'bk-message' }, res.confirmation_message) : null,
      // embedded, the link opens the hosted page in a new tab
      res.manage_url ? el('p', {}, el('a', { href: res.manage_url, ...(opts.embedded ? { target: '_blank', rel: 'noreferrer' } : {}) }, 'Reschedule or cancel')) : null));
  }

  // ---- start ---------------------------------------------------------------------------

  async function load(): Promise<void> {
    if (!key) return message('This link is missing its booking page key.');
    try {
      if (manageKey) {
        const res = await api.manage(manageKey);
        meeting = res.meeting;
        locationDetails = res.page.location_details;
        page = { ...res.page, theme: res.theme };
      } else {
        askEarly();
        page = await api.booking(key);
      }
      duration = page.duration_minutes;
      opts.onTheme(page.theme);
      if (!opts.embedded) document.title = page.name ?? 'Book a meeting';
      injectFormCss(opts.styleTarget);
      if (manageKey) showManage();
      else if (page.form_before) showBefore();
      else await showPicker(true);
    } catch (err) {
      const status = (err as { status?: number }).status;
      // embedded on a website not in Settings -> Embed domains, the browser blocks the answer (status 0)
      message(status === 404 ? (manageKey ? 'This meeting link is not valid.' : 'This booking page is not available.')
        : opts.embedded && status === 0 ? 'This booking page is not available on this website.' : (err as Error).message);
    }
  }

  void load();
}
