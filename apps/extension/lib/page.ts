// What the service worker and the content script say to each other about a job page. The content script reads only
// form fields and acts only on a request, which the service worker sends only after the person pressed Autofill.
import type { FormBuilder, FormField, GuideField } from '@job-crawler/contracts';
import type { ProfileKey } from '@job-crawler/core';

/**
 * What to do with a field. profile: the adapter knows which profile value it takes. cv: attach the CV file. cover: the
 * cover letter, once the person has one (typed in, or attached as a text file). question: the autofill workflow's.
 * left: the person's own (demographic questions, consents, other files). done: the page already holds a value (a saved
 * draft's, or a default), which stays.
 */
export type FillPlan = 'profile' | 'cv' | 'cover' | 'question' | 'left' | 'done';

export interface PageField extends FormField {
  plan: FillPlan;
  /** For plan 'profile'. */
  key: ProfileKey | null;
}

export type PageScan =
  /** `dialog`: a dialog or pop-up is open over the page, which the page guide reads. */
  | { form: true; builder: FormBuilder; fields: PageField[]; dialog: boolean }
  /** `embedded`: the origin of a known form builder's frame on this page, which the extension may not read yet. */
  | { form: false; embedded: string | null };

export interface FillValue {
  fieldId: string;
  value: string;
}

export interface PageFile {
  name: string;
  /** Base64: messages to a page carry JSON only. */
  base64: string;
}

export type FileValue = PageFile & { fieldId: string };

export type PageRequest =
  /** `guide`: the page guide's reading of a page no adapter knows; its fields are read and filled as it says. */
  | { type: 'jobcrawler.scan'; guide?: GuideField[] }
  /** The page's outline, for the page guide (adapters/outline.ts). */
  | { type: 'jobcrawler.outline' }
  /** Presses the button or link the person chose in the panel: never one that submits. */
  | { type: 'jobcrawler.act'; ref: string }
  /** `files` are attached first, in order: an upload can draw the form again, dropping what was typed before it. */
  | { type: 'jobcrawler.fill'; values: FillValue[]; files: FileValue[] };

/** From the content script, unasked: the form moved on to another page (Workday's next step), to be scanned. */
export interface PageChanged {
  type: 'jobcrawler.page-changed';
}

/** Per field: whether the value is on the page now. */
export type FillReport = Record<string, boolean>;

/** What pressing an action did. `open`: a link to open in a new tab, which the page may not open itself. */
export interface ActReport {
  done: boolean;
  open: string | null;
}
