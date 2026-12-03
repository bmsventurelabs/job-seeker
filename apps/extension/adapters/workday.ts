// Workday's apply wizard (<tenant>.wd<n>.myworkdayjobs.com, or myworkdaysite.com), reached after the person signs in to
// the employer's Workday account. It shows one page at a time: My Information, My Experience, Application Questions,
// Voluntary Disclosures, then Review. Each field is a [data-automation-id^="formField-"] box whose data-fkit-id names
// it ("name--legalName--firstName"), and a label ending in * is required. Dropdowns are buttons opening a listbox,
// "How did you hear about us?" and the phone code are search prompts, and the CV upload is file-upload-input-ref.
// Markup as atsfill documents it from live postings, November 2026: github.com/shbernal/atsfill, docs/adapters/workday.md.
import { isDemographic, keyFromLabel, type ProfileKey } from '@job-crawler/core';
import { type Control, listboxValue, optionLabel, readListbox, shown, text } from './dom';
import type { Adapter, ScannedField } from './types';

const HOSTS = /(^|\.)(myworkdayjobs|myworkdaysite|myworkday)\.com$/;

const applyPage = () => document.querySelector('[data-automation-id="applyFlowPage"]');

/** A Workday site, where the form appears only after the person signs in and presses Apply. */
export const onWorkday = () => HOSTS.test(location.hostname) || !!applyPage();

/** Workday's own ids for the profile fields; the rest are known by their label. */
const IDS: Record<string, ProfileKey> = {
  'name--legalName--firstName': 'firstName',
  'name--legalName--lastName': 'lastName',
  'phoneNumber--phoneNumber': 'phone',
  'socialNetworkAccounts--linkedInAccount': 'linkedin',
};

/** The person's own: equal-opportunity and disability forms, and consents, which only they may agree to. */
const PERSONS_OWN = /^(personalInfoPerson|selfIdentifiedDisabilityData|veteranStatus|ethnicity|termsAndConditions)/i;
/** An entry of a list on My Experience (a job, a school, a language), which Workday numbers its own way. */
const LIST_ENTRY = /^(workExperience|education|certification|language|website)s?(-\d+)?--/i;

const field = (box: Element, selector: string) =>
  `[data-fkit-id="${CSS.escape(box.getAttribute('data-fkit-id')!)}"] ${selector}`;

/** The phone number without the country code beside it, which Workday shows in its own field. */
function nationalNumber(phone: string): string {
  const shownCode = text(
    document.querySelector('[data-fkit-id="phoneNumber--countryPhoneCode"] [data-automation-id="selectedItem"]'),
  );
  const code = /\(\+(\d+)\)/.exec(shownCode)?.[1];
  const digits = phone.replace(/[^\d+]/g, '');
  return code && digits.startsWith(`+${code}`) ? digits.slice(code.length + 1) : phone;
}

interface Read {
  kind: ScannedField['kind'];
  control: Control | null;
  options: string[];
  /** Holds a value already. */
  filled: boolean;
}

/** What kind of control a field box holds, and its options. */
async function read(box: Element): Promise<Read> {
  const prompt = box.querySelector<HTMLInputElement>('input[data-uxi-widget-type="selectinput"]');
  if (prompt) {
    const filled = !!box.querySelector('[data-automation-id="selectedItem"]');
    return {
      kind: 'text',
      control: { type: 'prompt', selector: field(box, 'input[data-uxi-widget-type="selectinput"]') },
      options: [],
      filled,
    };
  }
  const button = box.querySelector<HTMLElement>('button[aria-haspopup="listbox"]');
  if (button) {
    const filled = !!listboxValue(button);
    return {
      kind: 'select',
      control: { type: 'listbox', selector: field(box, 'button[aria-haspopup="listbox"]') },
      options: filled ? [] : await readListbox(button),
      filled,
    };
  }
  const file = box.querySelector('input[type="file"]');
  if (file) {
    const filled = !!box.querySelector('[data-automation-id="file-upload-item"]');
    return { kind: 'file', control: { type: 'file', selector: field(box, 'input[type="file"]') }, options: [], filled };
  }
  // Dates are typed in parts (month, day, year): the person's.
  if (box.querySelector('[data-automation-id^="dateSection"]'))
    return { kind: 'text', control: null, options: [], filled: false };
  const radios = [...box.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
  if (radios.length) {
    return {
      kind: 'radio',
      control: { type: 'group', selector: field(box, 'input[type="radio"]') },
      options: radios.map(optionLabel),
      filled: radios.some((r) => r.checked),
    };
  }
  const boxes = [...box.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  if (boxes.length > 1) {
    return {
      kind: 'checkbox',
      control: { type: 'group', selector: field(box, 'input[type="checkbox"]') },
      options: boxes.map(optionLabel),
      filled: boxes.some((b) => b.checked),
    };
  }
  if (boxes.length === 1) {
    return {
      kind: 'checkbox',
      control: { type: 'box', selector: field(box, 'input[type="checkbox"]') },
      options: ['Yes', 'No'],
      filled: false,
    };
  }
  const input = box.querySelector<HTMLInputElement | HTMLTextAreaElement>('textarea, input:not([type="hidden"])');
  if (input) {
    return {
      kind: input instanceof HTMLTextAreaElement ? 'textarea' : 'text',
      control: { type: 'input', selector: field(box, input instanceof HTMLTextAreaElement ? 'textarea' : 'input') },
      options: [],
      filled: !!input.value.trim(),
    };
  }
  return { kind: 'text', control: null, options: [], filled: false };
}

export const workday: Adapter = {
  builder: 'workday',

  detect: () => !!applyPage(),

  step() {
    if (!applyPage()) return null;
    const active = document.querySelector('[data-automation-id="progressBarActiveStep"]');
    if (active) return text(active);
    // No progress bar: the page's fields stand for it.
    return [...document.querySelectorAll('[data-fkit-id]')].map((box) => box.getAttribute('data-fkit-id')).join(' ');
  },

  async scan() {
    const fields: ScannedField[] = [];
    for (const box of applyPage()?.querySelectorAll('[data-automation-id^="formField-"][data-fkit-id]') ?? []) {
      if (!shown(box)) continue;
      const id = box.getAttribute('data-fkit-id')!;
      const labelEl = box.querySelector('legend') ?? box.querySelector('label');
      const raw = text(labelEl);
      const label = raw.replace(/\s*\*\s*$/, '');
      if (!label) continue;
      const { kind, control, options, filled } = await read(box);
      const required = /\*\s*$/.test(raw) || box.querySelector('[aria-required="true"]') !== null;

      const key = IDS[id] ?? keyFromLabel(label);
      const plan =
        PERSONS_OWN.test(id) || LIST_ENTRY.test(id) || isDemographic(label) || !control
          ? 'left'
          : kind === 'file'
            ? filled
              ? 'done'
              : id.startsWith('resumeAttachments--')
                ? 'cv'
                : 'left'
            : filled
              ? 'done'
              : key
                ? 'profile'
                : 'question';
      fields.push({
        id,
        label,
        kind,
        required,
        options: options.slice(0, 300),
        plan,
        key: plan === 'profile' ? key : null,
        // Nothing to fill it with: never filled.
        control: control ?? { type: 'input', selector: field(box, ':not(*)') },
        ...(key === 'phone' ? { format: nationalNumber } : {}),
      });
    }
    return fields;
  },
};
