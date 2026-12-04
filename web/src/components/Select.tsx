import { Children, Fragment, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

// A single-choice dropdown drawn like the app's menus (Menu in ui.tsx): a
// field-like button that opens a list of choices on <body>, so scrolling
// containers cannot clip it. Used for every dropdown in the app and in custom
// views (view-runtime/kit.tsx), so it has no imports beyond React.
//
// Choices come from `options` or from <option> children (inside fragments or
// <optgroup>s too), so it reads like a native <select>. Lists longer than 10
// get a search box, which matches labels, and puts a choice whose value is
// exactly the search (any case, so "on" finds Ontario's ON) first. Keyboard: arrows, Home/End, Enter, Escape, and typing a
// letter jumps to the next choice starting with it. onBlur fires when focus
// leaves both the button and the open list, like a native select's blur.
// While `loading`, the list shows the spinner instead of its choices, and so
// does the closed button unless it has a `face`. With `onSearch` the search
// box is always there and the caller finds the choices (a server search): the
// list shows `options` as given, and the box stays while they load.

// hint: greyed text after the label, in brackets (not searched)
export interface SelectOption { value: string; label: string; disabled?: boolean; hint?: string }

const SEARCH_FROM = 11;

// .spinner in the app, .v-spinner in custom views
const spinner = (
  <>
    <span className="spinner v-spinner select-spinner" aria-hidden="true" />
    <span className="sr-only v-sr-only">Loading</span>
  </>
);

function optionsFrom(children: ReactNode): SelectOption[] {
  const out: SelectOption[] = [];
  const walk = (nodes: ReactNode) => Children.forEach(nodes, (c) => {
    if (!isValidElement(c)) return;
    const el = c as ReactElement<{ children?: ReactNode; value?: string | number; disabled?: boolean }>;
    if (el.type === Fragment || el.type === 'optgroup') walk(el.props.children);
    else if (el.type === 'option') {
      const label = Children.toArray(el.props.children).join('');
      out.push({ value: String(el.props.value ?? label), label, disabled: el.props.disabled });
    }
  });
  walk(children);
  return out;
}

// A choice with no value whose label is blank or reads like a prompt ("Pick
// values", "Choose a list", "Select…") is the dropdown's placeholder, not a
// choice: it is left out of the open list while nothing is picked, so the list
// never shows it ticked. Empty-value choices that mean something ("None",
// "All events", "No label") stay, ticked when they are the value. The
// `placeholder` prop makes the empty value a placeholder whatever its label.
const PROMPT = /^(pick|choose|select)\b|…$|\.\.\.$/i;
const isPlaceholder = (o: SelectOption, placeholder: string | undefined) => o.value === '' && (placeholder !== undefined || o.label.trim() === '' || PROMPT.test(o.label.trim()));

export function Select({ value: raw, onChange, options, children, id, className, style, disabled, autoFocus, openOnMount, openOnTab, onBlur, title, face, search, onSearch, loading, placeholder, 'aria-label': ariaLabel }: {
  // shown greyed on the closed button while the value is '' (and the empty
  // choice is then never listed)
  placeholder?: string;
  value: string | number; onChange: (value: string) => void; options?: SelectOption[]; children?: ReactNode;
  id?: string; className?: string; style?: CSSProperties; disabled?: boolean; autoFocus?: boolean; onBlur?: () => void; title?: string;
  // shown on the closed button instead of the picked choice's label
  face?: ReactNode;
  // open the list as soon as it shows (a property being edited: the click
  // that started the edit was already the click on the dropdown). Escape then
  // also reaches whatever is around it, so one press ends the edit.
  openOnMount?: boolean;
  // open the list when the keyboard moves focus onto the button (Tab from the
  // box before it), not on a click or when focus comes back from the list
  openOnTab?: boolean;
  // force the search box on or off (default: on for long lists)
  search?: boolean;
  // options are still coming: show the spinner (Loading.tsx's ring, inlined so
  // this file stays import-free for custom views)
  loading?: boolean;
  // the search text as it changes (and '' each time the list opens); the
  // caller answers with new `options`
  onSearch?: (query: string) => void;
  'aria-label'?: string;
}) {
  const value = String(raw);
  const given = options ?? optionsFrom(children);
  const current = given.find((o) => o.value === value);
  // the placeholder is not listed while it is the value (see isPlaceholder);
  // once something is picked it comes back as the way to clear it, unless the
  // caller gave `placeholder`
  const all = given.filter((o) => !(isPlaceholder(o, placeholder) && (value === '' || placeholder !== undefined)));
  const showPlaceholder = value === '' && (placeholder !== undefined || (current !== undefined && isPlaceholder(current, undefined)));
  const baseId = useId();
  const listId = `${baseId}-list`;
  const optionId = (i: number) => `${baseId}-opt-${i}`;
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const faceRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const open = rect !== null;
  const searchable = onSearch ? true : !loading && (search ?? all.length >= SEARCH_FROM);
  const q = query.trim().toLowerCase();
  const exact = q ? all.filter((o) => o.value.toLowerCase() === q) : [];
  const shown = loading ? [] : onSearch ? all : q ? [...exact, ...all.filter((o) => !exact.includes(o) && o.label.toLowerCase().includes(q))] : all;

  // when the list last opened by itself (openOnMount), to tell the tap that
  // started the edit from a tap meant for the button
  const openedAt = useRef(0);
  const close = () => setRect(null);
  // from: which choice is highlighted when nothing is picked yet (ArrowUp on
  // the closed button starts at the bottom)
  const openList = (from: 'first' | 'last' = 'first') => {
    if (disabled || !faceRef.current) return;
    setQuery('');
    onSearch?.('');
    const picked = all.findIndex((o) => o.value === value);
    const enabled = all.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0);
    setActive(picked >= 0 ? picked : (from === 'last' ? enabled[enabled.length - 1] : enabled[0]) ?? 0);
    setRect(faceRef.current.getBoundingClientRect());
  };
  const pick = (o: SelectOption | undefined) => {
    if (!o || o.disabled) return;
    close();
    faceRef.current?.focus();
    if (o.value !== value) onChange(o.value);
  };
  const leave = (e: React.FocusEvent) => {
    const to = e.relatedTarget as Node | null;
    if (to && (faceRef.current?.contains(to) || popRef.current?.contains(to))) return;
    close();
    onBlur?.();
  };

  useEffect(() => {
    if (!openOnMount) return;
    openList();
    openedAt.current = performance.now();
    // the frame around it may still be sliding in (panel-in): place the list
    // again under the button once it settles
    const face = faceRef.current;
    const moving = document.getAnimations().filter((a) => {
      const target = (a.effect as KeyframeEffect | null)?.target;
      return target instanceof Element && target.contains(face);
    });
    if (moving.length) {
      void Promise.all(moving.map((a) => a.finished)).then(
        () => setRect((r) => (r && faceRef.current ? faceRef.current.getBoundingClientRect() : r)),
        () => undefined
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onBlurRef = useRef(onBlur);
  onBlurRef.current = onBlur;

  useEffect(() => {
    if (!open) return;
    // on touch screens the search box waits for a tap: focusing it would open the keyboard over the list
    if (searchable && !window.matchMedia('(hover: none)').matches) searchRef.current?.focus();
    // Closing the list removes the search box; if focus was in it, it vanishes
    // without a blur event, so `leave` never runs. Hand focus back to the button
    // instead, or, for a click outside, treat it as leaving the whole dropdown.
    const focusInList = () => !!popRef.current?.contains(document.activeElement);
    const dismiss = () => {
      if (focusInList()) faceRef.current?.focus();
      close();
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (faceRef.current?.contains(t) || popRef.current?.contains(t)) return;
      const wasInList = focusInList();
      close();
      if (wasInList) onBlurRef.current?.();
    };
    // On a touch screen the page moves under an open list by itself: the
    // property being edited is scrolled to the top (lib/pin-editor.ts) and the
    // keyboard for the search box resizes the window. The list follows the
    // button there instead of closing; with a mouse, scrolling closes it.
    const touch = window.matchMedia('(pointer: coarse)').matches;
    const follow = () => {
      if (faceRef.current) setRect(faceRef.current.getBoundingClientRect());
    };
    const onScroll = (e: Event) => {
      if (popRef.current?.contains(e.target as Node)) return;
      if (touch) follow();
      else dismiss();
    };
    const onResize = () => (touch ? follow() : dismiss());
    // a click inside an iframe never reaches mousedown above; the window
    // loses focus to the frame instead (same as lib/frame-focus.ts)
    const onWindowBlur = () => setTimeout(() => {
      if (document.activeElement instanceof HTMLIFrameElement) close();
    });
    document.addEventListener('mousedown', onDown);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('resize', onResize);
      window.visualViewport?.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, searchable]);

  // keep the list inside the window when it is wider than the button
  useLayoutEffect(() => {
    const pop = popRef.current;
    if (!pop || !rect) return;
    const over = rect.left + pop.offsetWidth - (window.innerWidth - 8);
    pop.style.left = `${Math.max(8, over > 0 ? rect.left - over : rect.left)}px`;
  }, [rect, shown.length]);

  useEffect(() => {
    if (open) listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const move = (from: number, step: number) => {
    for (let i = from + step; i >= 0 && i < shown.length; i += step) if (!shown[i].disabled) return setActive(i);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (!open) {
      // ArrowDown opens the list with the picked choice (or the first one)
      // highlighted; the arrows then move through it from the button or the
      // search box alike
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        openList(e.key === 'ArrowUp' ? 'last' : 'first');
      }
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); move(active, 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(active, -1); }
    else if (e.key === 'Home') { e.preventDefault(); move(-1, 1); }
    else if (e.key === 'End') { e.preventDefault(); move(shown.length, -1); }
    else if (e.key === 'Enter' || (e.key === ' ' && !searchable)) { e.preventDefault(); pick(shown[active]); }
    else if (e.key === 'Escape') {
      // stops a modal around it closing too (not when it opened by itself,
      // see openOnMount)
      if (!openOnMount) {
        e.preventDefault();
        e.stopPropagation();
      }
      close();
      faceRef.current?.focus();
    }
    else if (e.key === 'Tab') { close(); faceRef.current?.focus(); }
    else if (!searchable && e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
      const k = e.key.toLowerCase();
      const n = shown.length;
      for (let s = 1; s <= n; s++) {
        const i = (active + s) % n;
        if (!shown[i].disabled && shown[i].label.toLowerCase().startsWith(k)) return setActive(i);
      }
    }
  };

  // the list and its search box are named after the dropdown
  const listName = ariaLabel || title || 'Choices';
  // room is measured in what is on screen: on a phone the keyboard covers the
  // bottom of the window without making it shorter
  const vv = window.visualViewport;
  const seenTop = vv ? vv.offsetTop : 0;
  const seenBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
  const below = rect ? seenBottom - rect.bottom - 8 : 0;
  const above = rect ? rect.top - seenTop - 8 : 0;
  const up = below < 240 && above > below;
  const popStyle: CSSProperties | undefined = rect
    ? {
        left: rect.left,
        minWidth: rect.width,
        maxHeight: Math.min(340, up ? above - 4 : below - 4),
        ...(up ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 })
      }
    : undefined;

  return (
    <>
      <button
        type="button"
        ref={faceRef}
        id={id}
        className={`select-face${className ? ` ${className}` : ''}`}
        style={style}
        title={title}
        disabled={disabled}
        autoFocus={autoFocus}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        // the highlighted choice, read out as the arrows move (focus stays here)
        aria-activedescendant={open && shown[active] ? optionId(active) : undefined}
        onClick={() => {
          // a phone sends the tap that opened the editor on to the button
          // that appears under the finger; it must not close the list again
          if (open && performance.now() - openedAt.current < 600) return;
          if (open) close();
          else openList();
        }}
        onKeyDown={onKey}
        onFocus={openOnTab ? (e) => {
          const from = e.relatedTarget as Node | null;
          if (open || (from && popRef.current?.contains(from)) || !e.currentTarget.matches(':focus-visible')) return;
          openList();
        } : undefined}
        onBlur={leave}
      >
        <span className="select-face-label">
          {face ?? (loading ? spinner : showPlaceholder ? <span className="muted v-muted select-placeholder">{placeholder ?? current?.label}</span> : current?.label ?? value)}
        </span>
      </button>
      {rect &&
        createPortal(
          <div
            className="menu select-menu"
            ref={popRef}
            style={popStyle}
            onBlur={leave}
            onKeyDown={onKey}
            // clicks inside keep focus where it is (the button or the search box)
            onMouseDown={(e) => e.target !== searchRef.current && e.preventDefault()}
          >
            {searchable && (
              <input
                ref={searchRef}
                className="select-search"
                value={query}
                placeholder="Search"
                aria-label={`Search ${listName.toLowerCase()}`}
                aria-controls={listId}
                aria-activedescendant={shown[active] ? optionId(active) : undefined}
                aria-autocomplete="list"
                onChange={(e) => { setQuery(e.target.value); setActive(0); onSearch?.(e.target.value); }}
              />
            )}
            <div className="select-options" role="listbox" id={listId} aria-label={listName} ref={listRef}>
              {shown.map((o, i) => (
                <button
                  key={o.value}
                  id={optionId(i)}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={o.value === value}
                  disabled={o.disabled}
                  className={`${i === active ? 'active' : ''}${o.value === value ? ' selected' : ''}`}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pick(o)}
                >
                  <span>{o.label || ' '}{o.hint && <span className="select-hint"> ({o.hint})</span>}</span>
                  {o.value === value && (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                  )}
                </button>
              ))}
            </div>
            {loading ? <p className="select-none select-loading" role="status">{spinner}</p>
              : shown.length === 0 && <p className="select-none">No matches</p>}
          </div>,
          document.body
        )}
    </>
  );
}
