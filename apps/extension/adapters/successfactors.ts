// SAP SuccessFactors Recruiting's application (career<n>.successfactors.com / .eu / sapsf.com, reached from an
// employer's career site), once the person has signed in to that employer's candidate account: one page of collapsible
// sections in form#careerform, each field an .RCMFormField with its label. Text boxes have stable names (firstName,
// contactEmail, cellPhone); element ids are renumbered on every draw, so they are never kept. Dropdowns are picklists
// whose options a button opens, questions' radios are spans with role=radio, and documents are attached through a
// dialog. Markup as documented from live applications by atsfill (github.com/shbernal/atsfill,
// docs/adapters/successfactors.md, 2026-10-27) and ezapply (github.com/wwilliamx07/ezapply, 2026-11-06). The newer
// step-by-step "reimagined" application (body.cxApplyEnabled) is not mapped by anyone yet: the AI fallback reads it.
import { isDemographic, keyFromLabel, type ProfileKey } from '@job-crawler/core';
import {
  byName,
  type Control,
  COVER_LETTER,
  labelText,
  optionLabel,
  readPicklist,
  selectOptions,
  shown,
  text,
} from './dom';
import type { Adapter, ScannedField } from './types';

/** SuccessFactors' own names for the profile fields; the rest are known by their label. */
const NAMES: Record<string, ProfileKey> = {
  firstName: 'firstName',
  lastName: 'lastName',
  candidateName: 'fullName',
  contactEmail: 'email',
  cellPhone: 'phone',
  city: 'location',
};

/** Signatures, disclaimers and consents: only the person may give them. */
const PERSONS_OWN = /\b(signature|disclaimer|acknowledg|declar|consent|privacy|popia|agree|certify)\w*/i;
const CV = /\b(cv|resume|résumé|curriculum vitae)\b/i;

const root = () => document.querySelector('#rcmJobApplicationCtr') ?? document.querySelector('form#careerform');

let marked = 0;
/** Ids change on every draw: a field is found again by its name, or by a mark Job Crawler puts on it. */
function mark(el: Element): string {
  const element = el as HTMLElement;
  if (!element.dataset.jobcrawlerField) element.dataset.jobcrawlerField = `sf${++marked}`;
  return `[data-jobcrawler-field="${element.dataset.jobcrawlerField}"]`;
}

export const successfactors: Adapter = {
  builder: 'successfactors',

  detect: () =>
    !document.body.classList.contains('cxApplyEnabled') &&
    !!root()?.querySelector('.RCMFormField') &&
    !!document.querySelector('#career_company, #rcmJobApplicationCtr'),

  async scan() {
    const fields: ScannedField[] = [];
    for (const field of root()?.querySelectorAll<HTMLElement>('.RCMFormField') ?? []) {
      if (!shown(field)) continue;
      const labelEl = field.querySelector('label.rcmFormFieldLabel, label.rcmFormQuestionLabel, label');
      const label = labelText(labelEl) || field.querySelector('[aria-label]')?.getAttribute('aria-label') || '';
      if (!label) continue;
      const required = !!labelEl?.querySelector('.requiredField') || !!field.querySelector('[aria-required="true"]');
      // A row of a list (a job, a school), which the person adds themselves.
      const listRow = !!field.closest('.rcmSectionComponent');

      let kind: ScannedField['kind'] = 'text';
      let control: Control | null = null;
      let options: string[] = [];
      let filled = false;
      let name: string | null = null;
      const picklist = field.querySelector<HTMLInputElement>('input.rcmpaginatedselectinput');
      const ariaRadios = [...field.querySelectorAll<HTMLElement>('[role="radio"]')].filter(
        (r) => !(r instanceof HTMLInputElement),
      );
      const radios = [...field.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
      const select = field.querySelector('select');
      const input = field.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        'textarea, input[type="text"], input:not([type])',
      );

      if (field.classList.contains('attachmentField')) {
        kind = 'file';
        control = { type: 'attach-dialog', selector: mark(field) };
        filled =
          !!field.querySelector('.removeAttachments') ||
          !!text(field.querySelector('[id$="_attachDownloadLabelLink"]'));
      } else if (field.querySelector('[ui5-date-picker], [data-testid*="date" i]')) {
        // Dates come in their own widget: the person's.
      } else if (picklist) {
        kind = 'select';
        control = { type: 'picklist', selector: mark(picklist) };
        filled = !!picklist.value.trim() && !/^no selection$/i.test(picklist.value.trim());
        if (!filled && !listRow) options = await readPicklist(picklist);
      } else if (ariaRadios.length) {
        kind = 'radio';
        control = { type: 'aria-radio', selector: `${mark(field)} [role="radio"]` };
        options = ariaRadios.map((r) => text(r));
        filled = ariaRadios.some((r) => r.getAttribute('aria-checked') === 'true');
      } else if (radios.length) {
        kind = 'radio';
        control = radios[0]!.name
          ? { type: 'group', selector: byName('input', radios[0]!.name) }
          : { type: 'group', selector: `${mark(field)} input[type="radio"]` };
        options = radios.map(optionLabel);
        filled = radios.some((r) => r.checked);
      } else if (select) {
        kind = 'select';
        control = { type: 'select', selector: select.name ? byName('select', select.name) : mark(select) };
        options = selectOptions(select);
        filled = !!select.value;
      } else if (input) {
        kind = input instanceof HTMLTextAreaElement ? 'textarea' : 'text';
        name = input.getAttribute('name');
        control = {
          type: 'input',
          selector: name ? byName(input.tagName.toLowerCase(), name) : mark(input),
        };
        filled = !!input.value.trim();
      }

      const key = (name && NAMES[name]) || keyFromLabel(label);
      const plan = !control
        ? 'left'
        : kind === 'file'
          ? filled
            ? 'done'
            : CV.test(label)
              ? 'cv'
              : COVER_LETTER.test(label)
                ? 'cover'
                : 'left'
          : listRow || isDemographic(label) || PERSONS_OWN.test(label)
            ? 'left'
            : filled
              ? 'done'
              : key
                ? 'profile'
                : 'question';
      fields.push({
        id: name ?? `label:${label}`.slice(0, 200),
        label,
        kind,
        required,
        options: options.slice(0, 300),
        plan,
        key: plan === 'profile' ? key : null,
        control: control ?? { type: 'input', selector: ':not(*)' },
      });
    }
    // Two fields with one label (two "Yes / No" rows of a list): ids must be unique.
    const seen = new Map<string, number>();
    for (const field of fields) {
      const count = seen.get(field.id) ?? 0;
      seen.set(field.id, count + 1);
      if (count) field.id = `${field.id}#${count + 1}`;
    }
    return fields;
  },
};
