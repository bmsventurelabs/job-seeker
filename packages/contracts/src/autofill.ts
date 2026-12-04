import { z } from 'zod';
import { JobId } from './listings';

// Autofill: the content script reads the form, the adapter fills what the profile knows, and the fields it can't go to
// the api's autofill workflow. Everything read from a page is written by whoever runs the page, so it is limited here.

/** The form builders with a hand-written adapter, and `generic`: any other form, read by the AI fallback. */
export const FORM_BUILDERS = [
  'greenhouse',
  'lever',
  'workday',
  'ashby',
  'successfactors',
  'pnet',
  'careers24',
  'generic',
] as const;
export const FormBuilder = z.enum(FORM_BUILDERS);
export type FormBuilder = z.infer<typeof FormBuilder>;

export const FIELD_KINDS = ['text', 'textarea', 'select', 'radio', 'checkbox', 'file'] as const;
export const FieldKind = z.enum(FIELD_KINDS);
export type FieldKind = z.infer<typeof FieldKind>;

/** One field on the page, as the adapter read it. `id` is the adapter's own key for it, stable while the page is open. */
export const FormField = z.object({
  id: z.string().min(1).max(200),
  label: z.string().trim().min(1).max(1_000),
  kind: FieldKind,
  required: z.boolean(),
  /** The choices of a select, radio group or checkbox group, as the page shows them. */
  options: z.array(z.string().max(300)).max(300),
});
export type FormField = z.infer<typeof FormField>;

/** Most fields one form sends: more than any real application has. */
export const MAX_FORM_FIELDS = 80;

/** POST /profiles/:id/autofill: the fields the adapter couldn't fill from the profile. */
export const StartAutofillRequest = z.object({
  /** The job being applied for, when it came from the jobs list: its description helps draft answers. */
  jobId: JobId.nullable(),
  fields: z.array(FormField).max(MAX_FORM_FIELDS),
});
export type StartAutofillRequest = z.infer<typeof StartAutofillRequest>;

// saved: from the person's saved answers. ai: the form-filler agent's, to review. you: what they answered just now.
export const ANSWER_SOURCES = ['saved', 'ai', 'you'] as const;
export const AnswerSource = z.enum(ANSWER_SOURCES);
export type AnswerSource = z.infer<typeof AnswerSource>;

/** A value for one field. For a choice, it is one of the field's options. */
export const FieldAnswer = z.object({ fieldId: z.string(), value: z.string(), source: AnswerSource });
export type FieldAnswer = z.infer<typeof FieldAnswer>;

/**
 * Where a run stands: every answer so far, and the next question for the person, or null when the run is done. A
 * required field with no answer becomes a question; an optional one is left for the person.
 */
export const AutofillStep = z.object({
  runId: z.uuid(),
  answers: z.array(FieldAnswer),
  question: FormField.nullable(),
  /** Optional fields left empty. */
  left: z.array(z.string()),
});
export type AutofillStep = z.infer<typeof AutofillStep>;

export const MAX_ANSWER_CHARS = 5_000;

/** POST /autofill/:runId/answer. */
export const AutofillAnswerRequest = z.object({
  answer: z.string().trim().min(1).max(MAX_ANSWER_CHARS),
  /** Keep it in the profile's saved answers, for the next form that asks. */
  save: z.boolean(),
});
export type AutofillAnswerRequest = z.infer<typeof AutofillAnswerRequest>;

/** GET /profiles/:id/cv/file: where the extension reads the CV to attach it. */
export const CvFileResponse = z.object({ url: z.url(), fileName: z.string() });
export type CvFileResponse = z.infer<typeof CvFileResponse>;

/** POST /profiles/:id/answer-suggestion: a draft answer to one open question, for the person to edit. */
export const SuggestAnswerRequest = z.object({
  /** The job being applied for, when it came from the jobs list: the answer can speak to it. */
  jobId: JobId.nullable(),
  question: z.string().trim().min(1).max(1_000),
});
export type SuggestAnswerRequest = z.infer<typeof SuggestAnswerRequest>;

/**
 * The draft, with [bracketed] gaps for what only the person knows; an empty answer when the question is theirs to
 * answer (the law, eligibility, consent, pay, or who they are).
 */
export const SuggestedAnswer = z.object({ answer: z.string().max(MAX_ANSWER_CHARS) });
export type SuggestedAnswer = z.infer<typeof SuggestedAnswer>;

/** A [bracketed] gap the person still has to fill in. */
export const hasAnswerGap = (answer: string) => /\[[^\]\n]{2,}\]/.test(answer);

/** PUT /profiles/:id/saved-answers: an answer kept for the next form that asks the same question. */
export const SaveAnswerRequest = z.object({
  question: z.string().trim().min(1).max(1_000),
  answer: z.string().trim().min(1).max(MAX_ANSWER_CHARS),
});
export type SaveAnswerRequest = z.infer<typeof SaveAnswerRequest>;
