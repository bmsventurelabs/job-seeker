// What every adapter needs from the page: reading a control, and setting it so the page's own scripts (React, mostly)
// see the change as if the person had typed or clicked. Runs in the content script's isolated world.
import type { FieldKind } from '@job-crawler/contracts';
import { cleanLabel, matchOption } from '@job-crawler/core';

/** How to find a field's control again when filling, and how to set it. */
export type Control =
  | { type: 'input'; selector: string }
  /** A text input that suggests values as you type, from the elements `results` finds. */
  | { type: 'autocomplete'; selector: string; results: string }
  | { type: 'select'; selector: string }
  /** A react-select dropdown, found by its text input. */
  | { type: 'react-select'; selector: string }
  /** Checkboxes or radios: every input of the group. */
  | { type: 'group'; selector: string }
  /** One checkbox, answered Yes or No. */
  | { type: 'box'; selector: string }
  /** Toggle buttons standing for options (Ashby's Yes / No), pressed by `aria-pressed`. */
  | { type: 'buttons'; selector: string }
  /** Radios drawn without inputs: elements with role=radio and aria-checked (SuccessFactors). */
  | { type: 'aria-radio'; selector: string }
  /**
   * A text box whose button opens a listbox it names in aria-owns, one link per option (SuccessFactors' picklists). The
   * first option is the placeholder.
   */
  | { type: 'picklist'; selector: string }
  /** An attachment opened by a button, whose file input appears in a dialog (SuccessFactors' documents). */
  | { type: 'attach-dialog'; selector: string }
  /** A textarea a rich-text editor (TinyMCE) draws over, in a frame named after it: `<id>_ifr`. */
  | { type: 'rich-text'; selector: string }
  /** A button that opens a listbox of options (Workday's dropdowns). */
  | { type: 'listbox'; selector: string }
  /** A search box that picks items from a list as you type and press Enter (Workday's prompts). */
  | { type: 'prompt'; selector: string }
  | { type: 'file'; selector: string };

export const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

/** A field for a cover letter: by its label, whatever the form calls it. */
export const COVER_LETTER = /\bcover(ing)?[\s-]*(letter|note)\b|\bmotivation(al)?[\s-]*letter\b/i;

/** A CSS selector for an element with this id or name, safe whatever characters they hold. */
export const byId = (id: string) => `[id="${CSS.escape(id)}"]`;
export const byName = (tag: string, name: string) => `${tag}[name="${CSS.escape(name)}"]`;

/** Shown to the person: not hidden by the page. A file input is usually hidden behind its button, so it always counts. */
export function shown(el: Element): boolean {
  if (el instanceof HTMLInputElement && el.type === 'file') return true;
  if (el instanceof HTMLInputElement && el.type === 'hidden') return false;
  return el.getClientRects().length > 0;
}

export function kindOf(el: Element): FieldKind {
  if (el instanceof HTMLTextAreaElement) return 'textarea';
  if (el instanceof HTMLSelectElement) return 'select';
  if (el instanceof HTMLInputElement) {
    if (el.type === 'checkbox') return 'checkbox';
    if (el.type === 'radio') return 'radio';
    if (el.type === 'file') return 'file';
  }
  return 'text';
}

/** A label as the person sees it, without the required mark. */
export const labelText = (el: Element | null | undefined) => cleanLabel(text(el));

export function selectOptions(select: HTMLSelectElement): string[] {
  return [...select.options].filter((o) => o.value !== '' && !o.disabled).map((o) => text(o));
}

export async function waitFor<T>(find: () => T | null | undefined, ms = 2_000): Promise<T | null> {
  const end = Date.now() + ms;
  for (;;) {
    const found = find();
    if (found) return found;
    if (Date.now() > end) return null;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Sets a value through the element's own setter and announces it, so React's change tracking picks it up. */
function setValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = Object.getPrototypeOf(el) as object;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

const key = (el: Element, name: string) =>
  el.dispatchEvent(new KeyboardEvent('keydown', { key: name, code: name, bubbles: true, cancelable: true }));

/** A click with the pointer and mouse events before it, which some pages listen for instead. */
function press(el: HTMLElement) {
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
    const Event = type.startsWith('pointer') && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
    el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
  }
  el.click();
}

/** A checkbox or radio as the person reads it: its label, wrapping it or pointing at it. */
export function optionLabel(input: HTMLInputElement): string {
  const pointing = input.id ? document.querySelector(`label[for="${CSS.escape(input.id)}"]`) : null;
  return text(input.closest('label')) || text(pointing) || input.value;
}

const PLACEHOLDER = /^(select one|select\.*|choose\.*)$/i;

/** The options of an open listbox, without its placeholder. */
const listboxOptions = (list: Element) =>
  [...list.querySelectorAll<HTMLElement>('[role="option"]')].filter(
    (o) => o.getAttribute('aria-disabled') !== 'true' && text(o) && !PLACEHOLDER.test(text(o)),
  );

/** The listbox a dropdown button opened: the one it names, which some pages name only once it is open. */
function openList(button: HTMLElement): HTMLElement | null {
  const id = button.getAttribute('aria-controls');
  const list = id ? document.getElementById(id) : null;
  return list && listboxOptions(list).length ? list : null;
}

/** Opens a dropdown and waits for its options, which arrive a moment after the list. */
async function openListbox(button: HTMLElement): Promise<HTMLElement | null> {
  press(button);
  return waitFor(() => openList(button), 1_500);
}

const closeListbox = (list: HTMLElement) => key(list, 'Escape');

/** A dropdown button's value: its text, unless that is the placeholder. */
export function listboxValue(button: Element): string {
  const value = text(button);
  return PLACEHOLDER.test(value) ? '' : value;
}

/** Opens a dropdown, reads its options and closes it again. */
export async function readListbox(button: HTMLElement): Promise<string[]> {
  const list = await openListbox(button);
  if (!list) return [];
  const options = listboxOptions(list).map((o) => text(o));
  closeListbox(list);
  return options;
}

async function pickListbox(button: HTMLElement, value: string): Promise<boolean> {
  const list = await openListbox(button);
  if (!list) return false;
  const options = listboxOptions(list);
  const chosen = matchOption(
    options.map((o) => text(o)),
    value,
  );
  const option = options.find((o) => text(o) === chosen);
  if (!option) {
    closeListbox(list);
    return false;
  }
  press(option);
  return !!(await waitFor(() => (text(button) === chosen ? true : null), 1_500));
}

/** The items a prompt holds now, and the list its search shows. */
const pickedItems = (input: HTMLElement) =>
  [
    ...(input.closest('[data-fkit-id]') ?? input.parentElement!).querySelectorAll(
      '[data-automation-id="selectedItem"]',
    ),
  ].map((item) => text(item));
const promptResults = () => [
  ...document.querySelectorAll<HTMLElement>('[data-automation-id="activeListContainer"] [role="option"]'),
];

/**
 * Searches a prompt for the value and picks the item that means it. Enter picks the only item that matches; with more,
 * the matching item is clicked in the list.
 */
async function pickPrompt(input: HTMLInputElement, value: string): Promise<boolean> {
  const has = () => (matchOption(pickedItems(input), value) ? true : null);
  input.focus();
  setValue(input, value);
  key(input, 'Enter');
  if (!(await waitFor(has, 800))) {
    const item = await waitFor(() => {
      const results = promptResults();
      const chosen = matchOption(
        results.map((r) => text(r)),
        value,
      );
      return results.find((r) => text(r) === chosen);
    }, 1_200);
    if (item) press(item);
  }
  const picked = await waitFor(has, 1_500);
  key(input, 'Escape');
  if (!picked) setValue(input, '');
  input.blur();
  return !!picked;
}

/** react-select renders its options with ids from its instance id, which Greenhouse sets to the input's id. */
const reactOptions = (input: HTMLInputElement) =>
  [...document.querySelectorAll(`[id^="react-select-${CSS.escape(input.id)}-option-"]`)] as HTMLElement[];

/** Opens a react-select's menu and reads its options. Async ones (a location search) have none until typed into. */
export async function reactSelectOptions(input: HTMLInputElement): Promise<string[]> {
  input.focus();
  key(input, 'ArrowDown');
  const options = await waitFor(() => (reactOptions(input).length ? reactOptions(input) : null), 600);
  const texts = (options ?? []).map((o) => text(o)).filter(Boolean);
  key(input, 'Escape');
  input.blur();
  return texts;
}

/** Picks the option that means `value`, typing it first so long lists and searches narrow to it. */
async function pickReactOption(input: HTMLInputElement, value: string): Promise<boolean> {
  input.focus();
  key(input, 'ArrowDown');
  setValue(input, value);
  const find = () => {
    const options = reactOptions(input);
    const chosen = matchOption(
      options.map((o) => text(o)),
      value,
    );
    return chosen ? options.find((o) => text(o) === chosen) : null;
  };
  let option = await waitFor(find, 1_500);
  // Nothing matched: a search (a city) offers what it found, and its first hit is the closest if it starts the same.
  if (!option) {
    const first = reactOptions(input)[0];
    if (first && text(first).toLowerCase().startsWith(value.toLowerCase().slice(0, 3))) option = first;
  }
  if (!option) {
    setValue(input, '');
    key(input, 'Escape');
    input.blur();
    return false;
  }
  option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  option.click();
  input.blur();
  return true;
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const FILE_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
};

/** Whether a file input takes this kind of file: its `accept` names the extension or the type, or nothing. */
function accepts(input: HTMLInputElement, name: string, type: string): boolean {
  const allowed = input.accept
    .split(',')
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean);
  const extension = `.${name.split('.').pop()?.toLowerCase() ?? ''}`;
  return (
    !allowed.length ||
    allowed.some((a) => a === extension || a === type || (a.endsWith('/*') && type.startsWith(a.slice(0, -1))))
  );
}

/** Attaches a file as if chosen in the file picker; not when the input says it takes another kind. */
function attach(input: HTMLInputElement, name: string, base64: string): boolean {
  const type = FILE_TYPES[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';
  if (!accepts(input, name, type)) return false;
  const transfer = new DataTransfer();
  transfer.items.add(new File([base64ToBytes(base64)], name, { type }));
  input.files = transfer.files;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return input.files?.length === 1;
}

/** A picklist's open options, without the placeholder ("No Selection"), which comes first. */
function picklistOptions(input: HTMLElement): HTMLElement[] {
  const id = input.getAttribute('aria-owns') ?? input.getAttribute('aria-controls');
  const list = id ? document.getElementById(id) : null;
  return list ? [...list.querySelectorAll<HTMLElement>('li[role="option"]')].slice(1).filter((o) => text(o)) : [];
}

const picklistButton = (input: HTMLElement) =>
  input.parentElement?.querySelector<HTMLElement>('.rcmpaginatedselectbutton, button') ?? input;

async function openPicklist(input: HTMLElement): Promise<HTMLElement[]> {
  press(picklistButton(input));
  return (await waitFor(() => (picklistOptions(input).length ? picklistOptions(input) : null), 2_000)) ?? [];
}

/** Opens a picklist, reads its options and closes it again. */
export async function readPicklist(input: HTMLElement): Promise<string[]> {
  const options = (await openPicklist(input)).map((o) => text(o));
  key(input, 'Escape');
  return options;
}

async function pickPicklist(input: HTMLInputElement, value: string): Promise<boolean> {
  const options = await openPicklist(input);
  const chosen = matchOption(
    options.map((o) => text(o)),
    value,
  );
  const option = options.find((o) => text(o) === chosen);
  if (!option) {
    key(input, 'Escape');
    return false;
  }
  press(option.querySelector<HTMLElement>('a') ?? option);
  return !!(await waitFor(() => (input.value === chosen ? true : null), 1_500));
}

/** Opens an attachment's dialog and chooses the file in it; done once the page names the file. */
async function attachInDialog(field: Element, name: string, base64: string): Promise<boolean> {
  const opener = field.querySelector<HTMLElement>('[id$="_attachIcon"], .addAttachments');
  if (!opener) return false;
  press(opener);
  const input = await waitFor(
    () => document.querySelector<HTMLInputElement>('[role="dialog"] input[type="file"]'),
    3_000,
  );
  if (!input || !attach(input, name, base64)) return false;
  return !!(await waitFor(
    () => (text(field.querySelector('[id$="_attachDownloadLabelLink"]')).includes(name) ? true : null),
    15_000,
  ));
}

/** Puts a value in a field. → whether it is there now. */
export async function fill(control: Control, value: string, file?: { name: string; base64: string }): Promise<boolean> {
  switch (control.type) {
    case 'input': {
      const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(control.selector);
      if (!el) return false;
      // Focused and left as the person would: some pages save a value only when the field loses focus.
      el.focus();
      setValue(el, value);
      el.blur();
      return el.value === value;
    }
    case 'autocomplete': {
      const el = document.querySelector<HTMLInputElement>(control.selector);
      if (!el) return false;
      el.focus();
      setValue(el, value);
      const start = value.toLowerCase().split(/[\s,]/)[0] ?? '';
      const suggestion = await waitFor(
        () =>
          [...document.querySelectorAll<HTMLElement>(control.results)].find(
            (s) => shown(s) && text(s).toLowerCase().startsWith(start),
          ),
        1_500,
      );
      suggestion?.click();
      el.blur();
      // Without a suggestion the typed value stands, which the form takes.
      return !!el.value;
    }
    case 'select': {
      const el = document.querySelector<HTMLSelectElement>(control.selector);
      if (!el) return false;
      const chosen = matchOption(selectOptions(el), value);
      const option = [...el.options].find((o) => text(o) === chosen);
      if (!option) return false;
      setValue(el, option.value);
      return el.value === option.value;
    }
    case 'react-select': {
      const el = document.querySelector<HTMLInputElement>(control.selector);
      return el ? pickReactOption(el, value) : false;
    }
    case 'group': {
      const inputs = [...document.querySelectorAll<HTMLInputElement>(control.selector)];
      const chosen = matchOption(inputs.map(optionLabel), value);
      const input = inputs.find((i) => optionLabel(i) === chosen);
      if (!input) return false;
      if (!input.checked) input.click();
      return input.checked;
    }
    case 'box': {
      const el = document.querySelector<HTMLInputElement>(control.selector);
      const yes = matchOption(['Yes', 'No'], value);
      if (!el || !yes) return false;
      if (el.checked !== (yes === 'Yes')) el.click();
      return el.checked === (yes === 'Yes');
    }
    case 'buttons': {
      const buttons = [...document.querySelectorAll<HTMLElement>(control.selector)];
      const chosen = matchOption(
        buttons.map((b) => text(b)),
        value,
      );
      const button = buttons.find((b) => text(b) === chosen);
      if (!button) return false;
      if (button.getAttribute('aria-pressed') !== 'true') press(button);
      return !!(await waitFor(() => (button.getAttribute('aria-pressed') === 'true' ? true : null), 1_000));
    }
    case 'aria-radio': {
      const radios = [...document.querySelectorAll<HTMLElement>(control.selector)];
      const chosen = matchOption(
        radios.map((r) => text(r)),
        value,
      );
      const radio = radios.find((r) => text(r) === chosen);
      if (!radio) return false;
      if (radio.getAttribute('aria-checked') !== 'true') press(radio);
      return !!(await waitFor(() => (radio.getAttribute('aria-checked') === 'true' ? true : null), 1_000));
    }
    case 'picklist': {
      const el = document.querySelector<HTMLInputElement>(control.selector);
      return el ? pickPicklist(el, value) : false;
    }
    case 'attach-dialog': {
      const el = document.querySelector(control.selector);
      return el && file ? attachInDialog(el, file.name, file.base64) : false;
    }
    case 'rich-text': {
      const el = document.querySelector<HTMLTextAreaElement>(control.selector);
      if (!el) return false;
      setValue(el, value);
      // The editor shows (and on submit sends) what is in its frame's body.
      const body = (document.getElementById(`${el.id}_ifr`) as HTMLIFrameElement | null)?.contentDocument?.body;
      if (body) {
        body.replaceChildren(
          ...value.split(/\n{2,}/).map((paragraph) => {
            const p = body.ownerDocument.createElement('p');
            p.innerText = paragraph;
            return p;
          }),
        );
      }
      return el.value === value;
    }
    case 'listbox': {
      const el = document.querySelector<HTMLElement>(control.selector);
      return el ? pickListbox(el, value) : false;
    }
    case 'prompt': {
      const el = document.querySelector<HTMLInputElement>(control.selector);
      return el ? pickPrompt(el, value) : false;
    }
    case 'file': {
      const el = document.querySelector<HTMLInputElement>(control.selector);
      return el && file ? attach(el, file.name, file.base64) : false;
    }
  }
}
