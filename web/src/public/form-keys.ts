// Keys on a public form (form-renderer.ts), the same as the CRM's create panel
// (web/src/components/CreateRecordPanel.tsx):
// - Enter moves to the next field (after the last one it lands on the submit
//   button, so a second Enter sends the form)
// - Shift+Enter moves back up a field, except in a multi-line box, where it is a new line
// - Cmd+Enter (Mac) or Ctrl+Enter sends the form, from any field or open list
// - landing on a dropdown with Enter or Shift+Enter opens its list
// The stops are the answers themselves: not an email or phone's label menu, its
// "Other" label box or a phone's country picker, and a group of checkboxes or
// radio buttons is one stop.

const CONTROLS = "input:not([type='hidden']):not([type='submit']):not([type='button']):not([type='reset']):not([type='file']), textarea, .pcrm-dd-face";

function isGroupInput(el: Element): el is HTMLInputElement {
  return el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio');
}

function stops(form: HTMLFormElement): HTMLElement[] {
  const seen = new Set<string>();
  return [...form.querySelectorAll<HTMLElement>(CONTROLS)].filter((el) => {
    if (el.closest('.pcrm-hp, .pcrm-entry-row .pcrm-dd, .pcrm-phone .pcrm-dd, .pcrm-dd-list')) return false;
    if (el.classList.contains('pcrm-entry-custom')) return false;
    if ((el as HTMLInputElement).disabled || el.getAttribute('aria-disabled') === 'true' || el.tabIndex < 0) return false;
    if (!el.getClientRects().length) return false; // hidden, or in a field whose conditions hide it
    if (isGroupInput(el) && el.name) {
      if (seen.has(el.name)) return false;
      seen.add(el.name);
    }
    return true;
  });
}

// The stop after (step 1) or before (step -1) a control, by place on the page,
// so the boxes that are not stops themselves (an "Other" label box, a label
// menu) still step on from where they are. A checkbox stands for its group.
function step(list: HTMLElement[], el: HTMLElement, dir: 1 | -1): HTMLElement | null {
  const group = isGroupInput(el) && el.name ? list.find((s) => isGroupInput(s) && s.name === el.name) : undefined;
  const from = group ?? el;
  const i = list.indexOf(from);
  if (i >= 0) return list[i + dir] ?? null;
  if (dir === 1) return list.find((s) => from.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING) ?? null;
  return [...list].reverse().find((s) => from.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_PRECEDING) ?? null;
}

function land(el: HTMLElement): void {
  el.focus();
  if (el.classList.contains('pcrm-dd-face')) el.click();
}

export function formKeys(form: HTMLFormElement): void {
  const submitButton = () => form.querySelector<HTMLElement>('button[type=submit], button:not([type]), input[type=submit]');
  // capture: before a dropdown's own Enter (which opens it) and the browser's
  // Enter (which sends the form)
  form.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    const t = e.target as HTMLElement;
    if (e.metaKey || e.ctrlKey) {
      e.preventDefault();
      e.stopPropagation();
      // not while it is being sent (the button is disabled then)
      const button = submitButton();
      if (!(button && (button as HTMLButtonElement).disabled)) form.requestSubmit();
      return;
    }
    if (e.altKey) return;
    // inside an open list: Enter picks, as before
    if (t.closest('.pcrm-dd-list')) return;
    const list = stops(form);
    const submit = submitButton();
    if (!t.matches(CONTROLS) && t !== submit) return;
    if (e.shiftKey) {
      if (t instanceof HTMLTextAreaElement) return; // a new line
      e.preventDefault();
      e.stopPropagation();
      const prev = t === submit ? list.at(-1) : step(list, t, -1);
      if (prev) land(prev);
      return;
    }
    // a closed dropdown: Enter opens it; the submit button sends, as before
    if (t.classList.contains('pcrm-dd-face') || t === submit) return;
    e.preventDefault();
    e.stopPropagation();
    const next = step(list, t, 1);
    if (next) land(next);
    else submit?.focus();
  }, true);
}
