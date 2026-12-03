// The AI fallback: any application form no adapter knows. It reads the plain HTML controls of the form most like an
// application (an email field or a file upload, and a few more), fills what the profile holds by the field's label,
// and sends everything else to the autofill workflow, whose form-filler drafts it or asks the person. Custom widgets it
// can't read are left to the person. A form with a password field is a sign-in or sign-up: never touched.
import { MAX_FORM_FIELDS } from '@job-crawler/contracts';
import { isDemographic, keyFromLabel } from '@job-crawler/core';
import { byId, byName, type Control, COVER_LETTER, kindOf, labelText, optionLabel, selectOptions, shown } from './dom';
import type { Adapter, ScannedField } from './types';

export type Fillable = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'search', 'password']);
const CV = /\b(cv|resume|résumé|curriculum vitae)\b/i;
/** Consents and declarations: only the person may agree to them. */
const CONSENT = /\b(agree|consent|terms|privacy|popia|gdpr|declare|declaration|certify|acknowledge)\b/i;
/** The fewest fields an application form has. */
const MIN_FIELDS = 3;

const controls = (root: ParentNode) =>
  [...root.querySelectorAll<Fillable>('input, textarea, select')].filter(
    (el) =>
      !(el instanceof HTMLInputElement && SKIP_TYPES.has(el.type)) &&
      !el.disabled &&
      !(el as HTMLInputElement).readOnly &&
      shown(el),
  );

/** The form most like an application on this page, or null. */
function findForm(): Element | null {
  const roots: Element[] = [...document.querySelectorAll('form')];
  if (!roots.length) roots.push(document.body);
  let best: { root: Element; count: number } | null = null;
  for (const root of roots) {
    if (root.querySelector('input[type="password"]')) continue;
    const found = controls(root);
    const looksLikeApplication = found.some(
      (el) => el instanceof HTMLInputElement && (el.type === 'email' || el.type === 'file'),
    );
    if (looksLikeApplication && found.length >= MIN_FIELDS && found.length > (best?.count ?? 0)) {
      best = { root, count: found.length };
    }
  }
  return best?.root ?? null;
}

/** The text that names a control: its label, aria label, the fieldset it is in, or its placeholder. */
function labelFor(el: Fillable, group: boolean): string {
  if (group) {
    const legend = el.closest('fieldset')?.querySelector('legend');
    if (legend) return labelText(legend);
    const labelled = el.closest('[role="radiogroup"], [role="group"]')?.getAttribute('aria-labelledby');
    if (labelled) return labelText(document.getElementById(labelled));
  }
  const byFor = el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null;
  const named =
    labelText(byFor) ||
    (group ? '' : labelText(el.closest('label'))) ||
    el.getAttribute('aria-label') ||
    labelText(document.getElementById(el.getAttribute('aria-labelledby') ?? '')) ||
    el.getAttribute('placeholder') ||
    '';
  return named.trim();
}

let marked = 0;

/** A selector that finds the control again: its id, its name, or a mark Job Crawler puts on it. */
function selectorFor(el: Fillable): string {
  if (el.id) return byId(el.id);
  if (el.name && document.querySelectorAll(byName(el.tagName.toLowerCase(), el.name)).length === 1) {
    return byName(el.tagName.toLowerCase(), el.name);
  }
  if (!el.dataset.jobcrawlerField) el.dataset.jobcrawlerField = String(++marked);
  return `[data-jobcrawler-field="${el.dataset.jobcrawlerField}"]`;
}

/**
 * Every plain control in `root` as a field, by its label. `skip`: controls the caller reads itself. Also used by the
 * adapters of sites whose questions are plain HTML (Careers24, PNet).
 */
export function scanControls(root: Element, skip: (el: Fillable) => boolean = () => false): ScannedField[] {
  const fields: ScannedField[] = [];
  const groups = new Set<string>();
  for (const el of controls(root)) {
    if (fields.length >= MAX_FORM_FIELDS) break;
    if (skip(el)) continue;
    const kind = kindOf(el);
    const isGroup =
      (kind === 'radio' || kind === 'checkbox') &&
      !!el.name &&
      root.querySelectorAll(byName('input', el.name)).length > 1;
    if (isGroup) {
      if (groups.has(el.name)) continue;
      groups.add(el.name);
    }
    const label = labelFor(el, isGroup);
    if (!label) continue;

    let control: Control;
    let options: string[] = [];
    if (isGroup) {
      control = { type: 'group', selector: byName('input', el.name) };
      options = [...root.querySelectorAll<HTMLInputElement>(control.selector)].map(optionLabel);
    } else if (el instanceof HTMLSelectElement) {
      control = { type: 'select', selector: selectorFor(el) };
      options = selectOptions(el);
    } else if (kind === 'checkbox') {
      control = { type: 'box', selector: selectorFor(el) };
      options = ['Yes', 'No'];
    } else if (kind === 'file') {
      control = { type: 'file', selector: selectorFor(el) };
    } else {
      control = { type: 'input', selector: selectorFor(el) };
    }

    const key = keyFromLabel(label);
    const required =
      (el as HTMLInputElement).required || el.getAttribute('aria-required') === 'true' || /[*✱]\s*$/.test(label);
    const hasValue =
      kind === 'radio' || kind === 'checkbox'
        ? isGroup
          ? [...root.querySelectorAll<HTMLInputElement>(byName('input', el.name))].some((i) => i.checked)
          : (el as HTMLInputElement).checked
        : kind !== 'file' && !!el.value.trim() && !(el instanceof HTMLSelectElement && !el.selectedOptions[0]?.value);
    const plan =
      kind === 'file'
        ? CV.test(label)
          ? 'cv'
          : COVER_LETTER.test(label)
            ? 'cover'
            : 'left'
        : kind === 'textarea' && !hasValue && COVER_LETTER.test(label)
          ? 'cover'
          : isDemographic(label) || (kind === 'checkbox' && CONSENT.test(label))
            ? 'left'
            : hasValue
              ? 'done'
              : key
                ? 'profile'
                : 'question';
    fields.push({
      id: isGroup ? `name:${el.name}` : control.selector,
      label,
      kind: kind === 'checkbox' && !isGroup ? 'checkbox' : kind,
      required,
      options: options.slice(0, 300),
      plan,
      key: plan === 'profile' ? key : null,
      control,
    });
  }
  return fields;
}

export const generic: Adapter = {
  builder: 'generic',

  detect: () => !!findForm(),

  async scan() {
    const root = findForm();
    return root ? scanControls(root) : [];
  },
};
