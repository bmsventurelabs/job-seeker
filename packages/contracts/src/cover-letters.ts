import { z } from 'zod';
import { JobId } from './listings';

// Cover letters: the writer agent drafts one for a job from the profile, the person edits it, and autofill puts it in
// the form's cover letter field. One per profile and job, kept in the bucket.

/** Longer than any cover letter: about 900 words. */
export const MAX_COVER_LETTER_CHARS = 6_000;

/** POST /profiles/:id/cover-letter: the job's letter, written now unless one is kept, or written again (`fresh`). */
export const CoverLetterRequest = z.object({ jobId: JobId, fresh: z.boolean().default(false) });
export type CoverLetterRequest = z.input<typeof CoverLetterRequest>;

export const CoverLetter = z.object({ text: z.string().max(MAX_COVER_LETTER_CHARS) });
export type CoverLetter = z.infer<typeof CoverLetter>;

/** PUT /profiles/:id/cover-letter: the letter as the person edited it. */
export const SaveCoverLetterRequest = z.object({
  jobId: JobId,
  text: z.string().trim().min(1).max(MAX_COVER_LETTER_CHARS),
});
export type SaveCoverLetterRequest = z.infer<typeof SaveCoverLetterRequest>;
