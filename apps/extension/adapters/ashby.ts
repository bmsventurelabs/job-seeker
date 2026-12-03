// Ashby's job board form (jobs.ashbyhq.com/<company>/<id>/application, and its embed): no <form>, one
// .ashby-application-form-field-entry per field named by data-field-path (_systemfield_name, or a question's id), Yes / No
// questions as a pair of toggle buttons, a location search, choices as fieldsets of radios or checkboxes, and the
// diversity survey in .ashby-survey-form-container. Markup as on a live posting, 2026-11-08.
import { isDemographic, keyFromLabel, type ProfileKey } from '@job-crawler/core';
import { type Control, COVER_LETTER, labelText, optionLabel, selectOptions, shown, text } from './dom';
import type { Adapter, ScannedField } from './types';

/** Ashby's own paths for the profile fields; the rest are known by their label. */
const PATHS: Record<string, ProfileKey> = {
  _systemfield_name: 'fullName',
  _systemfield_email: 'email',
  _systemfield_phone: 'phone',
  _systemfield_location: 'location',
};

const form = () => document.querySelector('.ashby-application-form-container');

const RESULTS = '.ashby-application-form-input-autocomplete-popup-result';

export const ashby: Adapter = {
  builder: 'ashby',

  detect: () => !!form()?.querySelector('.ashby-application-form-field-entry'),

  async scan() {
    const fields: ScannedField[] = [];
    // The survey has a form container of its own, inside the application's.
    for (const entry of document.querySelectorAll<HTMLElement>('.ashby-application-form-field-entry')) {
      if (!shown(entry)) continue;
      const title = entry.querySelector(':scope > .ashby-application-form-question-title');
      const label = labelText(title);
      // A fieldset has no path: its title points at the question's id.
      const id = entry.getAttribute('data-field-path') ?? title?.getAttribute('for');
      if (!label || !id) continue;
      const at = entry.hasAttribute('data-field-path')
        ? `[data-field-path="${CSS.escape(id)}"]`
        : `fieldset:has(> label[for="${CSS.escape(id)}"])`;
      const required =
        /_required/.test(title?.className ?? '') ||
        !!entry.querySelector('[required], [aria-required="true"]') ||
        /[*✱]\s*$/.test(text(title));

      let kind: ScannedField['kind'] = 'text';
      let control: Control;
      let options: string[] = [];
      const file = entry.querySelector<HTMLInputElement>('input[type="file"]');
      const select = entry.querySelector('select');
      if (entry.querySelector('.ashby-application-form-input-yesno')) {
        kind = 'radio';
        control = { type: 'buttons', selector: `${at} .ashby-application-form-input-yesno-option` };
        options = [...entry.querySelectorAll('.ashby-application-form-input-yesno-option')].map((b) => text(b));
      } else if (file) {
        kind = 'file';
        control = { type: 'file', selector: `${at} input[type="file"]` };
      } else if (entry.querySelector('input[role="combobox"]')) {
        control = { type: 'autocomplete', selector: `${at} input[role="combobox"]`, results: RESULTS };
      } else if (entry.querySelector('input[type="radio"], input[type="checkbox"]')) {
        const inputs = [...entry.querySelectorAll<HTMLInputElement>('input[type="radio"], input[type="checkbox"]')];
        kind = inputs[0]!.type === 'radio' ? 'radio' : 'checkbox';
        control = { type: 'group', selector: `${at} input[type="${inputs[0]!.type}"]` };
        options = inputs.map(optionLabel);
      } else if (select) {
        kind = 'select';
        control = { type: 'select', selector: `${at} select` };
        options = selectOptions(select);
      } else if (entry.querySelector('textarea')) {
        kind = 'textarea';
        control = { type: 'input', selector: `${at} textarea` };
      } else if (entry.querySelector('input')) {
        control = { type: 'input', selector: `${at} input` };
      } else continue;

      const key = PATHS[id] ?? keyFromLabel(label);
      const survey = !!entry.closest('.ashby-survey-form-container') || isDemographic(label);
      const plan =
        kind === 'file'
          ? id === '_systemfield_resume'
            ? 'cv'
            : COVER_LETTER.test(label)
              ? 'cover'
              : 'left'
          : survey
            ? 'left'
            : kind === 'textarea' && COVER_LETTER.test(label)
              ? 'cover'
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
        control,
      });
    }
    return fields;
  },
};
