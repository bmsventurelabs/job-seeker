// Greenhouse's job board form (job-boards.greenhouse.io, and its embed): text inputs with ids, react-select dropdowns
// whose options exist only while open, file uploads behind an "Attach" button, and the voluntary self-identification
// survey in its own section.
import { isDemographic, keyFromLabel, type ProfileKey } from '@job-crawler/core';
import {
  byId,
  byName,
  type Control,
  COVER_LETTER,
  kindOf,
  labelText,
  optionLabel,
  reactSelectOptions,
  shown,
  text,
} from './dom';
import type { Adapter, ScannedField } from './types';

/** Greenhouse's own ids for the profile fields; the rest are known by their label. */
const IDS: Record<string, ProfileKey> = {
  first_name: 'firstName',
  last_name: 'lastName',
  email: 'email',
  phone: 'phone',
  'candidate-location': 'location',
};

const form = () => document.querySelector<HTMLFormElement>('form#application-form');

/** A field is required when the page says so, or marks its label with an asterisk. */
function required(el: Element, label: Element | null): boolean {
  if (el.getAttribute('aria-required') === 'true' || (el as HTMLInputElement).required) return true;
  const group = el.closest('[aria-required]');
  if (group?.getAttribute('aria-required') === 'true') return true;
  return /[*✱]/.test(text(label));
}

function labelFor(el: HTMLElement): Element | null {
  if (el instanceof HTMLInputElement && el.type === 'file') {
    return (
      document.getElementById(`upload-label-${el.id}`) ?? el.closest('[role="group"]')?.querySelector('.label') ?? null
    );
  }
  const type = (el as HTMLInputElement).type;
  if (type === 'checkbox' || type === 'radio') return el.closest('fieldset')?.querySelector('legend') ?? null;
  return document.getElementById(`${el.id}-label`) ?? document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
}

export const greenhouse: Adapter = {
  builder: 'greenhouse',

  detect: () => !!form()?.querySelector('input, textarea, select'),

  async scan() {
    const root = form();
    if (!root) return [];
    const fields: ScannedField[] = [];
    const groups = new Set<string>();

    for (const el of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
      'input, textarea, select',
    )) {
      if (!shown(el) || (!el.id && !(el instanceof HTMLInputElement && el.name))) continue;
      const kind = kindOf(el);
      const isGroup = kind === 'checkbox' || kind === 'radio';
      // One field per group of checkboxes or radios.
      if (isGroup) {
        if (!el.name || groups.has(el.name)) continue;
        groups.add(el.name);
      }
      const labelEl = labelFor(el as HTMLElement);
      const label = labelText(labelEl) || el.getAttribute('aria-label') || '';
      if (!label) continue;

      const reactSelect = el instanceof HTMLInputElement && el.classList.contains('select__input');
      let control: Control;
      let options: string[] = [];
      if (reactSelect) {
        control = { type: 'react-select', selector: byId(el.id) };
        options = await reactSelectOptions(el);
      } else if (isGroup) {
        control = { type: 'group', selector: byName('input', (el as HTMLInputElement).name) };
        options = [...root.querySelectorAll<HTMLInputElement>(control.selector)].map(optionLabel);
      } else if (el instanceof HTMLSelectElement) {
        control = { type: 'select', selector: byId(el.id) };
        options = [...el.options].filter((o) => o.value).map((o) => text(o));
      } else if (kind === 'file') {
        control = { type: 'file', selector: byId(el.id) };
      } else {
        control = { type: 'input', selector: byId(el.id) };
      }

      const key = IDS[el.id] ?? keyFromLabel(label);
      const survey = !!el.closest('.eeoc__container') || isDemographic(label);
      const cover = el.id === 'cover_letter' || ((kind === 'textarea' || kind === 'file') && COVER_LETTER.test(label));
      const plan =
        kind === 'file'
          ? el.id === 'resume'
            ? 'cv'
            : cover
              ? 'cover'
              : 'left'
          : survey
            ? 'left'
            : cover
              ? 'cover'
              : key
                ? 'profile'
                : 'question';
      fields.push({
        id: isGroup ? `name:${(el as HTMLInputElement).name}` : el.id,
        label,
        kind: reactSelect ? 'select' : kind,
        required: required(el, labelEl),
        options: options.slice(0, 300),
        plan,
        key: plan === 'profile' ? key : null,
        control,
      });
    }
    return fields;
  },
};
