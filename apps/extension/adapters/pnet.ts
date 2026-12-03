// PNet's own application (www.pnet.co.za/job/<id>/application/..., StepStone's apply app), for "Easy Apply" ads, once
// the person is signed in to PNet. Name and email come from the PNet profile and are shown read-only. The CV is a
// document saved to the account or an upload; screening questions and consents follow in sections. "Smart apply" is
// one page; "dynamic apply" goes section by section (Continue, then Send application), each scanned as it appears.
// Ads applying on the employer's own site hand off there. Element ids are React's own (genesis-form-element-:rb:) and
// class names are generated, so fields are found by data-testid, name and label. Markup from PNet's live apply bundles
// and a live ad, 2026-11-08; the signed-in form itself could not be seen.
import { optionLabel, shown, text } from './dom';
import { type Fillable, scanControls } from './generic';
import type { Adapter, ScannedField } from './types';

const APPLY_PATH = /\/job\/[0-9a-f-]{36}\/application\/(smart-apply|dynamic-apply|external\/cv-upload)/i;
const ROOTS =
  '[data-testid="smart-apply-form-container"], [data-testid="cv-upload-form"], [data-testid="dynamic-apply-form"]';

/** The CV section: its upload and the saved documents to choose from. */
const CV_SECTION = '[data-testid="cvUpload"], [data-testid="uploaderDropbox"], [data-testid*="cv" i]';
/** Consents for PNet's own use of the profile (searchable by recruiters, application history): the person's. */
const CONSENT_NAME = /^(candidateConsents|atsiConsents|searchabilityConsent)/;

function root(): Element | null {
  const marked = document.querySelector(ROOTS);
  if (marked) return marked;
  return APPLY_PATH.test(location.pathname) ? document.querySelector('main form, form') : null;
}

const CODE_PICKERS = '[data-testid="phoneCodeSelect"], [data-testid="select-phoneNumber-code"]';

/** The country code chosen beside the phone number: "+27". */
function phoneCode(): string {
  const select = document.querySelector<HTMLSelectElement>(`select:is(${CODE_PICKERS}), :is(${CODE_PICKERS}) select`);
  if (select) return select.selectedOptions[0]?.text ?? '';
  return text(document.querySelector(CODE_PICKERS));
}

/** The phone number without the country code chosen beside it. */
function nationalNumber(phone: string): string {
  const code = /\+(\d{1,4})/.exec(phoneCode())?.[1];
  const digits = phone.replace(/[^\d+]/g, '');
  return code && digits.startsWith(`+${code}`) ? digits.slice(code.length + 1) : phone;
}

const inCvSection = (el: Element) => !!el.closest(CV_SECTION);

export const pnet: Adapter = {
  builder: 'pnet',

  detect: () => !!root()?.querySelector('input, textarea, select, [data-testid="fileName"]'),

  step() {
    const form = root();
    if (!form) return null;
    // Each section of a dynamic application has its own fields.
    return [...form.querySelectorAll('input[name], textarea[name], select[name]')]
      .map((el) => el.getAttribute('name'))
      .join(' ');
  },

  async scan() {
    const form = root();
    if (!form) return [];
    const fields: ScannedField[] = [];

    // The CV: a document already chosen from the account stays; otherwise the profile's is uploaded.
    const section = form.querySelector(CV_SECTION) ?? (form.matches('[data-testid="cv-upload-form"]') ? form : null);
    if (section) {
      const saved = text(section.querySelector('[data-testid="fileName"]'));
      const chosen = [...section.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((r) => r.checked);
      const upload = section.querySelector<HTMLInputElement>('input[type="file"]');
      if (upload) upload.dataset.jobcrawlerField = 'pnet-cv';
      if (saved || chosen || upload) {
        const done = !!(saved || chosen);
        fields.push({
          id: 'cv',
          label: done ? `CV · ${saved || optionLabel(chosen!)}` : 'CV',
          kind: 'file',
          required: true,
          options: [],
          plan: done ? 'done' : upload ? 'cv' : 'left',
          key: null,
          control: { type: 'file', selector: '[data-jobcrawler-field="pnet-cv"]' },
        });
      }
    }

    const skip = (el: Fillable) => inCvSection(el) || CONSENT_NAME.test(el.name);
    for (const field of scanControls(form, skip)) {
      // Files other than the CV and the cover letter are the person's.
      if (field.kind === 'file' && field.plan !== 'cover') field.plan = 'left';
      if (field.key === 'phone') field.format = nationalNumber;
      fields.push(field);
    }
    for (const consent of form.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
      if (!CONSENT_NAME.test(consent.name) || !shown(consent)) continue;
      fields.push({
        id: `name:${consent.name}`,
        label: optionLabel(consent) || 'Consent',
        kind: 'checkbox',
        required: false,
        options: ['Yes', 'No'],
        plan: 'left',
        key: null,
        control: { type: 'box', selector: `input[name="${CSS.escape(consent.name)}"]` },
      });
    }
    return fields;
  },
};
