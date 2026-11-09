import { z } from 'zod';

// The tracker: applications the person made, added by "I submitted" on the autofill screen or by hand. Manual by
// design: status, notes and follow-up dates are the person's edits.

export const APPLICATION_STATUSES = ['applied', 'follow_up', 'interview', 'offer', 'closed'] as const;
export const ApplicationStatus = z.enum(APPLICATION_STATUSES);
export type ApplicationStatus = z.infer<typeof ApplicationStatus>;

/** A follow-up is suggested this many days after applying. */
export const FOLLOW_UP_AFTER_DAYS = 7;
export const MAX_APPLICATION_NOTES_CHARS = 4_000;

export const ApplicationId = z.uuid();
/** A day, as YYYY-MM-DD in South African time. */
export const Day = z.iso.date();
const WebUrl = z.url({ protocol: /^https?$/ });

export const Application = z.object({
  id: ApplicationId,
  /** The job it was made for, when it came from the jobs list; null once that job is gone or for one added by hand. */
  jobId: z.uuid().nullable(),
  profileId: z.uuid().nullable(),
  title: z.string(),
  company: z.string(),
  url: WebUrl.nullable(),
  status: ApplicationStatus,
  appliedAt: Day,
  followUpOn: Day.nullable(),
  notes: z.string(),
  /** The cover letter sent with it is kept with it. */
  hasCoverLetter: z.boolean(),
});
export type Application = z.infer<typeof Application>;

export const ApplicationList = z.object({ applications: z.array(Application) });
export type ApplicationList = z.infer<typeof ApplicationList>;

const Title = z.string().trim().min(1).max(300);
const Notes = z.string().max(MAX_APPLICATION_NOTES_CHARS);

/** POST /applications: one made through the extension (a job and the profile used), or one added by hand. */
export const NewApplication = z.union([
  z.object({ jobId: z.uuid(), profileId: z.uuid() }),
  z.object({
    title: Title,
    company: Title,
    url: WebUrl.nullable().default(null),
    status: ApplicationStatus.default('applied'),
    appliedAt: Day.optional(),
    notes: Notes.default(''),
  }),
]);
export type NewApplication = z.input<typeof NewApplication>;

/** PATCH /applications/:id. */
export const ApplicationUpdate = z
  .object({
    title: Title,
    company: Title,
    url: WebUrl.nullable(),
    status: ApplicationStatus,
    appliedAt: Day,
    followUpOn: Day.nullable(),
    notes: Notes,
  })
  .partial();
export type ApplicationUpdate = z.infer<typeof ApplicationUpdate>;

/** POST /applications/:id/follow-up-email: a draft for the person to copy and send themselves. */
export const FollowUpEmail = z.object({ text: z.string() });
export type FollowUpEmail = z.infer<typeof FollowUpEmail>;
