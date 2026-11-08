// What every adapter needs from the page: reading a control, and setting it so the page's own scripts (React, mostly)
// see the change as if the person had typed or clicked. Runs in the content script's isolated world.
import type { FieldKind } from '@job-seeker/contracts';
import { cleanLabel, matchOption } from '@job-seeker/core';

/** How to find a field's control again when filling, and how to set it. */
export type Control =
  | { type: 'input'; selector: string }
  /** A text input that suggests values as you type, from the elements `results` finds. */
  | { type: 'autocomplete'; selector: string; results: string }
  | { type: 'select'; selector: string }
  /** A react-select dropdown, found by its text input. */
  | { type: 'react-select'; selector: string }
  /** Checkboxes or radios sharing a name. */
  | { type: 'group'; selector: string }
  | { type: 'file'; selector: string };

export const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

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

/** Attaches a file as if chosen in the file picker. */
function attach(input: HTMLInputElement, name: string, base64: string): boolean {
  const type = FILE_TYPES[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';
  const transfer = new DataTransfer();
  transfer.items.add(new File([base64ToBytes(base64)], name, { type }));
  input.files = transfer.files;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return input.files?.length === 1;
}

/** Puts a value in a field. → whether it is there now. */
export async function fill(control: Control, value: string, file?: { name: string; base64: string }): Promise<boolean> {
  switch (control.type) {
    case 'input': {
      const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(control.selector);
      if (!el) return false;
      setValue(el, value);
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
      const labelOf = (input: HTMLInputElement) => text(input.closest('label')) || input.value;
      const chosen = matchOption(inputs.map(labelOf), value);
      const input = inputs.find((i) => labelOf(i) === chosen);
      if (!input) return false;
      if (!input.checked) input.click();
      return input.checked;
    }
    case 'file': {
      const el = document.querySelector<HTMLInputElement>(control.selector);
      return el && file ? attach(el, file.name, file.base64) : false;
    }
  }
}
