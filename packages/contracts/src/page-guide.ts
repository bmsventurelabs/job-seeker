import { z } from 'zod';
import { FieldKind } from './autofill';

// The page guide: on a page of an application flow no adapter knows, the AI says what kind of step it is, what the
// person should do next, and which of its fields take profile values. It sees an outline of the page (labels, buttons,
// headings), never what is typed into it, and the extension scrubs the person's name, email and phone out of it first.

/** Most fields and buttons one outline sends: more than any real page needs. */
export const MAX_OUTLINE_FIELDS = 80;
export const MAX_OUTLINE_ACTIONS = 40;
const Line = z.string().max(300);

/** A field of the page, by the id the content script fills it by. */
export const OutlineField = z.object({
  id: z.string().min(1).max(200),
  label: Line,
  kind: FieldKind,
  required: z.boolean(),
  /** A select's or a group's first options. */
  options: z.array(z.string().max(100)).max(20),
  /** The page holds a value already. */
  filled: z.boolean(),
});
export type OutlineField = z.infer<typeof OutlineField>;

/** A button or link the person could press, by a mark the content script put on it. */
export const OutlineAction = z.object({
  ref: z.string().regex(/^a\d{1,4}$/),
  label: z.string().min(1).max(100),
  /** A link's destination host, when it leaves this site. */
  opensHost: z.string().max(200).nullable(),
  inDialog: z.boolean(),
});
export type OutlineAction = z.infer<typeof OutlineAction>;

export const PageOutline = z.object({
  /** Origin and path only: a query string can hold tokens. */
  url: z.string().max(500),
  title: Line,
  headings: z.array(Line).max(15),
  /** The text of an open dialog or pop-up, which often says what the page wants. */
  dialogs: z.array(z.string().max(600)).max(3),
  hasPassword: z.boolean(),
  /** An "are you human" check: only the person can pass it. */
  hasCaptcha: z.boolean(),
  /** A camera, microphone or recording widget: an interview or assessment. */
  hasMedia: z.boolean(),
  fields: z.array(OutlineField).max(MAX_OUTLINE_FIELDS),
  actions: z.array(OutlineAction).max(MAX_OUTLINE_ACTIONS),
});
export type PageOutline = z.infer<typeof PageOutline>;

/**
 * application: a form to fill. job_ad: the ad, with a way to apply. sign_in / create_account: the person signs in or
 * signs up themselves. gate: something in the way (a pop-up, an email alert, a cookie banner). profile: a site's own
 * profile to complete before applying (PNet). assessment: a test or interview, the person's own. review: the last look
 * before submitting. done: applied. other: none of these.
 */
export const PAGE_KINDS = [
  'application',
  'job_ad',
  'sign_in',
  'create_account',
  'gate',
  'profile',
  'assessment',
  'review',
  'done',
  'other',
] as const;
export const PageKind = z.enum(PAGE_KINDS);
export type PageKind = z.infer<typeof PageKind>;

/** Pages whose fields Job Crawler leaves alone: they are the person's own to do. */
export const HANDS_OFF_KINDS: readonly PageKind[] = ['sign_in', 'create_account', 'assessment', 'done'];

export const GuideField = z.object({
  id: z.string().min(1).max(200),
  /** profile: takes `key`. question: for the autofill workflow to draft or ask. left: the person's (or not a field). */
  use: z.enum(['profile', 'question', 'left']),
  key: z
    .enum([
      'firstName',
      'lastName',
      'fullName',
      'email',
      'phone',
      'location',
      'linkedin',
      'website',
      'currentCompany',
      'currentTitle',
    ])
    .nullable(),
});
export type GuideField = z.infer<typeof GuideField>;

export const PageGuide = z.object({
  kind: PageKind,
  /** One or two plain sentences to the person: what this page is and what they do here. */
  message: z.string().max(300),
  /** The button or link that moves the application on, for the person to press from the panel; never a final submit. */
  next: z.object({ ref: z.string(), label: z.string().max(100), opensHost: z.string().max(200).nullable() }).nullable(),
  fields: z.array(GuideField).max(MAX_OUTLINE_FIELDS),
});
export type PageGuide = z.infer<typeof PageGuide>;

/** POST /page-guide. */
export const PageGuideRequest = z.object({ outline: PageOutline });
export type PageGuideRequest = z.infer<typeof PageGuideRequest>;

/**
 * Buttons Job Crawler never presses, whatever the guide says: sending the application, paying, agreeing, signing up,
 * or anything that can't be taken back. "Apply" alone opens an application; "Submit application" sends one.
 */
export const FINAL_ACTION =
  /\b(submit|send|finish|complete (my |the |your )?application|confirm|pay|purchase|buy|subscribe|checkout|delete|remove|withdraw|sign ?up|register|create (an |my )?account|agree|accept|allow|start (the )?(interview|assessment|test|recording)|record|log ?(in|out)|sign ?(in|out))\b/i;

/** Whether the panel may offer to press this action for the person. */
export const safeNext = (label: string) => !FINAL_ACTION.test(label);

/**
 * The guide as far as the outline bears it out: a next step that is one of the page's own actions and safe to press,
 * and fields the page has, each once. Fields the guide skipped are the person's.
 */
export function fitGuide(guide: PageGuide, outline: PageOutline): PageGuide {
  const action = guide.next && outline.actions.find((a) => a.ref === guide.next!.ref);
  const said = new Map(guide.fields.map((field) => [field.id, field]));
  return {
    kind: guide.kind,
    message: guide.message.trim(),
    next:
      action && safeNext(action.label) ? { ref: action.ref, label: action.label, opensHost: action.opensHost } : null,
    fields: outline.fields.map((field) => {
      const one = said.get(field.id);
      if (!one || (one.use === 'profile' && !one.key)) return { id: field.id, use: 'left', key: null };
      return { id: field.id, use: one.use, key: one.use === 'profile' ? one.key : null };
    }),
  };
}
