import { useEffect, useRef, useState, type CSSProperties } from 'react';
import flatpickr from 'flatpickr';
import type { Instance } from 'flatpickr/dist/types/instance';
import { friendlyDate } from '../lib/date-format';
import { useIsMobile } from '../lib/use-mobile';

// Calendar dropdown for date and datetime values (the same flatpickr setup as
// camo-cpq): the native date popup is browser chrome CSS can't restyle.
// Values use the native inputs' formats, "2026-10-31" and "2026-10-31T12:24"
// (local time), so it drops in where <input type="date|datetime-local"> was.
// While it is being edited the visible box shows "2026-10-31" or "2026-10-31
// 12:24" (24-hour) so a typed edit has an unambiguous format; otherwise it
// shows the date as the CRM does everywhere else ("Oct 31, 2026", "Oct 31,
// 2026, 12:24 PM"). flatpickr compares the box with its own format on blur,
// so the friendly text only goes in after blur and after the calendar closes.
// The calendar is rendered on <body> so flatpickr can keep it inside the
// window (it opens upward or right-aligned when there's no room); editors that
// close on outside clicks must treat clicks in `.flatpickr-calendar` as
// inside. onCommit fires with the final value when the calendar closes.
// flatpickr rewrites the DOM around its input, so React only owns the outer
// span and the input is made here.
// noPastDays greys out the days before today (the user's local date), except
// the value it opened with, so an old saved date still shows and isn't cleared.
// inputClassName and inputStyle go on the visible box (custom views give it
// their .v-input look and sizes).
// On a phone the box can't be typed in (the keyboard would cover the
// calendar): it is read-only, always shows the friendly date, and the
// calendar has a Clear button to empty it (and Done, for a date and time).
// Picking a day closes it for a date, and a tap anywhere outside closes it.
// Typed text that is not a date keeps the date that was there and shows the
// CRM's own message under the box until the next valid date.
export function localToday(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// What a typed date may look like: "2026-12-31", "2026-12-31 14:05" (or with a
// T), "12/31/2026", or anything the browser reads with a four-digit year
// ("Dec 31, 2026"). Anything else, and dates that don't exist (month 13, day
// 45), are not a date: flatpickr's own parser would guess one (12/31/2026
// became Jan 1, 2026) and save it.
export function parseTypedDate(text: string): Date | undefined {
  const s = text.trim();
  const real = (y: number, mo: number, d: number, h = 0, mi = 0) => {
    const date = new Date(y, mo - 1, d, h, mi, 0, 0);
    return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d && h < 24 && mi < 60 ? date : undefined;
  };
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::\d{2})?)?$/.exec(s);
  if (m) return real(+m[1], +m[2], +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0);
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return real(+m[3], +m[1], +m[2]);
  if (/\b\d{4}\b/.test(s) && /[a-z]/i.test(s)) {
    const date = new Date(s);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return undefined;
}

export function DatePicker({ value, onChange, withTime, autoFocus, onCommit, ariaLabel, noPastDays, inputClassName, inputStyle }: {
  value: string; onChange: (v: string) => void; withTime?: boolean; autoFocus?: boolean;
  onCommit?: (value: string) => void; ariaLabel?: string; noPastDays?: boolean; inputClassName?: string; inputStyle?: CSSProperties;
}) {
  const hostRef = useRef<HTMLSpanElement>(null);
  const fp = useRef<Instance | null>(null);
  const showFriendlyRef = useRef<(() => void) | null>(null);
  const latest = useRef({ onChange, onCommit });
  latest.current = { onChange, onCommit };
  const mobile = useIsMobile();
  // typed text that was not a date (parseTypedDate): the message under the box
  const [rejected, setRejected] = useState(false);

  useEffect(() => {
    const host = hostRef.current!;
    const input = document.createElement('input');
    input.placeholder = withTime ? 'YYYY-MM-DD HH:MM' : 'YYYY-MM-DD'; // copied to the visible box
    host.appendChild(input);
    // flatpickr places the calendar against the page, so follow scrolling containers
    const follow = (e: Event) => {
      if (instance.calendarContainer.contains(e.target as Node)) return;
      instance._positionCalendar();
      keepClear();
    };
    // The calendar must never cover the box being typed in. flatpickr sizes
    // the calendar from its parts, without the calendar's own padding and
    // border, and places it once on opening, before an editor row has settled
    // (it grows as it opens), so a calendar opened above the box could end up
    // over it. Checked after it opens and whenever it moves: covering the box,
    // it goes just above it, or just below when there is no room above.
    const GAP = 4;
    const keepClear = () => {
      const cal = instance.calendarContainer;
      const box = instance.altInput ?? instance.input;
      if (!instance.isOpen || !box) return;
      const b = box.getBoundingClientRect();
      const c = cal.getBoundingClientRect();
      if (c.bottom <= b.top || c.top >= b.bottom) return;
      const roomAbove = b.top - GAP >= c.height;
      const top = cal.classList.contains('arrowBottom') && roomAbove ? b.top - c.height - GAP : b.bottom + GAP;
      cal.style.top = `${window.scrollY + top}px`;
    };
    const settle = () => {
      requestAnimationFrame(() => {
        instance._positionCalendar();
        keepClear();
        // once more after the row's own layout (editor buttons, scroll into view)
        requestAnimationFrame(() => { instance._positionCalendar(); keepClear(); });
      });
    };
    const opened = value.slice(0, 10);
    // what was last typed in the box, and whether the last parse refused it:
    // the refused parse hands flatpickr the kept date, whose onChange must not
    // clear the message
    let typed = '';
    let justRejected = false;
    // the box holds text that is not a date: closing then does not commit,
    // so an inline editor stays open and shows the message
    let holdsRejected = false;
    const altFormat = withTime ? 'Y-m-d H:i' : 'Y-m-d';
    // A tap or click outside closes the calendar. flatpickr listens for
    // touchstart only when the browser has touch events (phones, and laptops
    // with a touch screen), so a mouse click outside did nothing there, and a
    // tap whose event an editor stopped never reached it. In capture, before
    // anything can stop it; where flatpickr listens for mousedown itself (no
    // touch events) it is left to flatpickr, as before.
    const onOutside = (e: PointerEvent) => {
      if (!('ontouchstart' in window)) return;
      const t = e.target as Node | null;
      if (!instance.isOpen || !t || instance.calendarContainer.contains(t) || host.contains(t)) return;
      // what flatpickr does on an outside click: typed text counts first
      if (!mobile) instance.setDate(instance._input.value, false, altFormat);
      instance.close();
    };
    // Escape with the calendar open closes only the calendar: in capture on the
    // window, before an inline editor (which cancels the edit on Escape) or a
    // dialog can hear it, and without committing, so a second Escape, with the
    // calendar shut, reaches the editor and cancels as usual. defaultPrevented
    // tells a Modal around it to stay open too.
    let escaping = false;
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !instance.isOpen) return;
      e.preventDefault();
      e.stopPropagation();
      escaping = true;
      instance.close();
      escaping = false;
    };
    const instance = flatpickr(input, {
      disable: noPastDays ? [(d: Date) => { const day = localToday(d); return day < localToday() && day !== opened; }] : [],
      dateFormat: withTime ? 'Y-m-d\\TH:i' : 'Y-m-d',
      altInput: true,
      // the month is changed with the arrows: flatpickr's month list is a native select
      monthSelectorType: 'static',
      // typed text that is not a date keeps the date that was there (see parseTypedDate)
      parseDate: (text: string) => {
        const date = parseTypedDate(text);
        if (date) {
          holdsRejected = false;
          setRejected(false);
          return date;
        }
        holdsRejected = !!text.trim();
        if (text.trim()) {
          justRejected = true;
          setRejected(true);
        }
        const kept = fp.current?.selectedDates[0];
        return kept ? new Date(kept.getTime()) : (undefined as unknown as Date);
      },
      ...(inputClassName !== undefined ? { altInputClass: inputClassName } : {}),
      altFormat,
      allowInput: !mobile,
      enableTime: withTime,
      time_24hr: true,
      minuteIncrement: 1,
      disableMobile: true,
      defaultDate: value || undefined,
      onChange: (_dates, dateStr) => {
        // a day picked, a valid date typed, or the box emptied on purpose clears the message
        if (justRejected) justRejected = false;
        else if (dateStr || !typed.trim()) { holdsRejected = false; setRejected(false); }
        latest.current.onChange(dateStr);
        // a phone: picking a day closes the calendar for a date (flatpickr does it too; this makes sure)
        if (mobile && !withTime && dateStr && instance.isOpen) instance.close();
      },
      onOpen: () => {
        window.addEventListener('scroll', follow, true);
        window.addEventListener('keydown', onEscape, true);
        document.addEventListener('pointerdown', onOutside, true);
        settle();
      },
      onClose: (_dates, dateStr) => {
        window.removeEventListener('scroll', follow, true);
        window.removeEventListener('keydown', onEscape, true);
        document.removeEventListener('pointerdown', onOutside, true);
        if (!escaping && !holdsRejected) latest.current.onCommit?.(dateStr);
        setTimeout(showFriendly);
      },
      onValueUpdate: () => showFriendly()
    });
    fp.current = instance;
    const box = instance.altInput;
    // the box's text: friendly when idle, flatpickr's own format while editing
    function showFriendly() {
      if (!box || (!mobile && (document.activeElement === box || instance.isOpen))) return;
      box.value = friendlyDate(instance.input.value, withTime);
    }
    function showEditable() {
      if (mobile) return;
      if (box) box.value = instance.input.value ? instance.input.value.replace('T', ' ') : '';
    }
    const onBlur = () => setTimeout(showFriendly);
    const onType = () => { typed = box?.value ?? ''; holdsRejected = false; };
    box?.addEventListener('focus', showEditable);
    box?.addEventListener('blur', onBlur);
    box?.addEventListener('input', onType);
    showFriendly();
    showFriendlyRef.current = showFriendly;
    if (ariaLabel) instance.altInput?.setAttribute('aria-label', ariaLabel);
    // nothing to backspace on a phone, so the calendar empties the date itself;
    // with a time, picking a day keeps it open for the time, so Done closes it
    if (mobile) {
      const actions = document.createElement('div');
      actions.className = 'date-picker-actions';
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'date-picker-clear';
      clear.textContent = 'Clear';
      clear.addEventListener('click', () => {
        instance.clear();
        instance.close();
      });
      actions.appendChild(clear);
      if (withTime) {
        const done = document.createElement('button');
        done.type = 'button';
        done.className = 'date-picker-clear date-picker-done';
        done.textContent = 'Done';
        done.addEventListener('click', () => instance.close());
        actions.appendChild(done);
      }
      instance.calendarContainer.appendChild(actions);
    }
    if (autoFocus) {
      instance.altInput?.focus();
      instance.open();
    }
    return () => {
      box?.removeEventListener('focus', showEditable);
      box?.removeEventListener('blur', onBlur);
      box?.removeEventListener('input', onType);
      showFriendlyRef.current = null;
      window.removeEventListener('scroll', follow, true);
      window.removeEventListener('keydown', onEscape, true);
      document.removeEventListener('pointerdown', onOutside, true);
      instance.destroy(); // turns the hidden input back into a text box,
      fp.current = null;
      host.replaceChildren(); // so remove it (the ref may already be cleared here)
    };
  }, [withTime, noPastDays, mobile]); // eslint-disable-line react-hooks/exhaustive-deps

  // class and inline styles on the visible box, kept current
  useEffect(() => {
    const box = fp.current?.altInput;
    if (!box) return;
    if (inputClassName !== undefined) box.className = inputClassName;
    box.removeAttribute('style');
    for (const [k, v] of Object.entries(inputStyle ?? {})) {
      if (v == null || v === '') continue;
      const css = k.startsWith('--') ? k : k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
      box.style.setProperty(css, typeof v === 'number' && !/^(opacity|z-index|flex|flex-grow|flex-shrink|order|font-weight|line-height)$/.test(css) ? `${v}px` : String(v));
    }
  });

  // follow value changes made outside the calendar
  useEffect(() => {
    const instance = fp.current;
    if (instance && instance.input.value !== value) {
      instance.setDate(value || [], false);
      showFriendlyRef.current?.();
    }
  }, [value]);

  // the message sits after the box (a sibling, since flatpickr owns what is inside the span)
  return (
    <>
      <span ref={hostRef} className="date-picker" />
      {rejected && !mobile && (
        <div className="error prop-error date-picker-error" role="alert">
          {withTime ? 'Enter a date and time like 2026-12-31 14:30.' : 'Enter a date like 2026-12-31.'}
        </div>
      )}
    </>
  );
}
