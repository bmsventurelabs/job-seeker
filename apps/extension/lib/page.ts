// What the service worker and the content script say to each other about a job page. The content script reads only
// form fields and acts only on a request, which the service worker sends only after the person pressed Autofill.
import type { FormBuilder, FormField } from '@job-seeker/contracts';
import type { ProfileKey } from '@job-seeker/core';

/**
 * What to do with a field. profile: the adapter knows which profile value it takes. cv: attach the CV file. question:
 * the autofill workflow's. left: the person's own (demographic questions, other files).
 */
export type FillPlan = 'profile' | 'cv' | 'question' | 'left';

export interface PageField extends FormField {
  plan: FillPlan;
  /** For plan 'profile'. */
  key: ProfileKey | null;
}

export type PageScan =
  | { form: true; builder: FormBuilder; fields: PageField[] }
  /** `embedded`: the origin of a known form builder's frame on this page, which the extension may not read yet. */
  | { form: false; embedded: string | null };

export interface FillValue {
  fieldId: string;
  value: string;
}

export interface CvFile {
  name: string;
  /** Base64: messages to a page carry JSON only. */
  base64: string;
}

export type PageRequest =
  | { type: 'jobseeker.scan' }
  | { type: 'jobseeker.fill'; values: FillValue[]; cv: (CvFile & { fieldId: string }) | null };

/** Per field: whether the value is on the page now. */
export type FillReport = Record<string, boolean>;
