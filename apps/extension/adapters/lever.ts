// Lever's apply page (jobs.lever.co/<company>/<id>/apply): one list item per question, plain HTML controls with
// stable names, the resume upload first, and the demographic survey in its own sections.
import { isDemographic, keyFromLabel, type ProfileKey } from '@job-crawler/core';
import { byName, type Control, COVER_LETTER, kindOf, labelText, optionLabel, selectOptions, shown, text } from './dom';
import type { Adapter, ScannedField } from './types';

/** Lever's own names for the profile fields; the rest are known by their label. */
const NAMES: Record<string, ProfileKey> = {
  name: 'fullName',
  email: 'email',
  phone: 'phone',
  location: 'location',
  org: 'currentCompany',
  'urls[LinkedIn]': 'linkedin',
  'urls[Portfolio]': 'website',
};

const SURVEY_SECTION = /demographic|diversity|equal|eeo|self.?identif/i;
const SURVEY_NAME = /^(eeo\[|surveysResponses\[)/;

const form = () => document.querySelector<HTMLFormElement>('form#application-form');

export const lever: Adapter = {
  builder: 'lever',

  detect: () => !!form()?.querySelector('.application-question'),

  async scan() {
    const root = form();
    if (!root) return [];
    const fields: ScannedField[] = [];
    const seen = new Set<string>();

    for (const question of root.querySelectorAll<HTMLElement>('.application-question')) {
      const el = [
        ...question.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
          'input, textarea, select',
        ),
      ].find((c) => c.name && shown(c));
      if (!el || seen.has(el.name)) continue;
      seen.add(el.name);
      const labelEl =
        question.querySelector('.application-label .text') ?? question.querySelector('.application-label');
      const label = labelText(labelEl);
      if (!label) continue;

      const kind = kindOf(el);
      let control: Control;
      let options: string[] = [];
      if (kind === 'checkbox' || kind === 'radio') {
        control = { type: 'group', selector: byName('input', el.name) };
        options = [...question.querySelectorAll<HTMLInputElement>(control.selector)].map(optionLabel);
      } else if (el instanceof HTMLSelectElement) {
        control = { type: 'select', selector: byName('select', el.name) };
        options = selectOptions(el);
      } else if (kind === 'file') {
        control = { type: 'file', selector: byName('input', el.name) };
      } else if (el.name === 'location') {
        // Lever suggests places as you type; the first is taken when it matches.
        control = { type: 'autocomplete', selector: byName('input', el.name), results: '.dropdown-results > *' };
      } else {
        control = { type: 'input', selector: byName(el.tagName.toLowerCase(), el.name) };
      }

      const key = NAMES[el.name] ?? keyFromLabel(label);
      const section = question.closest('.application-form, .section');
      const survey =
        SURVEY_NAME.test(el.name) || SURVEY_SECTION.test(text(section?.querySelector('h4'))) || isDemographic(label);
      // Lever's "Additional information" box asks for a cover letter in its placeholder.
      const cover = el.name === 'comments' || (kind !== 'radio' && kind !== 'checkbox' && COVER_LETTER.test(label));
      const plan =
        kind === 'file'
          ? el.name === 'resume'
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
        id: el.name,
        label,
        kind,
        required:
          ('required' in el && el.required) ||
          !!question.querySelector('.application-label .required, .required-field'),
        options: options.slice(0, 300),
        plan,
        key: plan === 'profile' ? key : null,
        control,
      });
    }
    return fields;
  },
};
