// Careers24's own apply page (www.careers24.com/jobs/apply/<id>), reached once the person is signed in to Careers24:
// a choice of the CVs saved to their Careers24 account or an upload (#cv-file, sent to their account as soon as it is
// chosen), a cover note in a rich-text editor (#CoverNote), and the ad's questions as plain HTML. Their name and contact
// details come from the Careers24 profile, not this form. Ads that apply on the employer's own site hand off there
// (/VacancyApplication/ExternalApplication/<id>), where another adapter or the fallback takes over. Markup from the
// live site and its apply.min.js, 2026-11-08; the signed-in form itself could not be seen.
import { optionLabel, shown, text } from './dom';
import { type Fillable, scanControls } from './generic';
import type { Adapter, ScannedField } from './types';

const APPLY_PATH = /\/jobs\/apply\/\d+/i;
const SAVED_CV = 'input[data-control="cv"]';

const upload = () => document.querySelector<HTMLInputElement>('input#cv-file');

/** Read by this adapter, not as questions: the CV choice and upload, and the cover note's editor. */
const own = (el: Fillable) =>
  el.id === 'cv-file' || el.id === 'CoverNote' || el.matches(SAVED_CV) || !!el.closest('.tox, .mce-tinymce');

export const careers24: Adapter = {
  builder: 'careers24',

  // The path and Careers24's own data-control marks: specific enough without the host, which a saved copy lacks.
  detect: () => APPLY_PATH.test(location.pathname) && !!document.querySelector('[data-control="cvs"]'),

  async scan() {
    const input = upload();
    const root =
      input?.closest('form') ?? document.querySelector('[data-control="cvs"]')?.closest('form') ?? document.body;
    const fields: ScannedField[] = [];

    // The CV: one already chosen from the account stays; otherwise the profile's is uploaded.
    const chosen = [...document.querySelectorAll<HTMLInputElement>(SAVED_CV)].find((cv) => cv.checked);
    if (chosen || input) {
      fields.push({
        id: 'cv',
        label: chosen ? `CV · ${optionLabel(chosen)}` : 'CV',
        kind: 'file',
        required: true,
        options: [],
        plan: chosen ? 'done' : 'cv',
        key: null,
        control: { type: 'file', selector: 'input#cv-file' },
      });
    }
    // The cover note is a TinyMCE editor drawn over the textarea.
    const cover = document.getElementById('CoverNote');
    if (cover && (shown(cover) || cover.closest('form'))) {
      fields.push({
        id: 'CoverNote',
        label: text(document.querySelector('label[for="CoverNote"]')) || 'Cover note',
        kind: 'textarea',
        required: false,
        options: [],
        plan: 'cover',
        key: null,
        control: { type: 'rich-text', selector: '#CoverNote' },
      });
    }
    return [...fields, ...scanControls(root, own)];
  },
};
