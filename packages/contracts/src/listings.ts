import { z } from 'zod';

export const JobId = z.uuid();

export const JOB_SOURCES = ['greenhouse', 'lever', 'ashby', 'jsearch', 'adzuna'] as const;
export const JobSource = z.enum(JOB_SOURCES);
export type JobSource = z.infer<typeof JobSource>;

/** Sources hand us these, and the extension will open them: a `javascript:` link must never get that far. */
const WebUrl = z.url({ protocol: /^https?$/ });
const Rand = z.number().int().positive().max(2_000_000_000).nullable();

/** One job as a source gives it, in the shape of the `jobs` table. */
export const NewJob = z.object({
  source: JobSource,
  externalId: z.string().min(1),
  url: WebUrl,
  applyUrl: WebUrl,
  title: z.string().min(1),
  company: z.string().min(1),
  location: z.string(),
  remote: z.boolean(),
  /** Rand a year. */
  salaryMin: Rand,
  salaryMax: Rand,
  description: z.string(),
  postedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type NewJob = z.infer<typeof NewJob>;

export const JobTier = z.enum(['High', 'Medium', 'Low']);
export type JobTier = z.infer<typeof JobTier>;

export const JobFeedbackAction = z.enum(['saved', 'not_for_me']);
export type JobFeedbackAction = z.infer<typeof JobFeedbackAction>;

export const JobFeedbackRequest = z.object({ action: JobFeedbackAction });
export type JobFeedbackRequest = z.infer<typeof JobFeedbackRequest>;

/** A row of the jobs list. */
export const JobSummary = z.object({
  id: JobId,
  source: JobSource,
  title: z.string(),
  company: z.string(),
  location: z.string(),
  remote: z.boolean(),
  salaryMin: z.number().nullable(),
  salaryMax: z.number().nullable(),
  postedAt: z.iso.datetime().nullable(),
  score: z.number().int(),
  tier: JobTier,
  /** The main reason, for the list. */
  reason: z.string().nullable(),
  saved: z.boolean(),
});
export type JobSummary = z.infer<typeof JobSummary>;

export const JOB_LIST_FILTERS = ['all', 'high', 'saved'] as const;

/** GET /profiles/:id/jobs: best chance first. */
export const JobListQuery = z.object({
  filter: z.enum(JOB_LIST_FILTERS).default('all'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type JobListQuery = z.infer<typeof JobListQuery>;

export const JobList = z.object({
  jobs: z.array(JobSummary),
  counts: z.object({ all: z.number().int(), high: z.number().int(), saved: z.number().int() }),
});
export type JobList = z.infer<typeof JobList>;

/** The detail screen. The score fields are null for a job this profile hasn't been scored on. */
export const JobDetail = z.object({
  id: JobId,
  source: JobSource,
  url: WebUrl,
  applyUrl: WebUrl,
  title: z.string(),
  company: z.string(),
  location: z.string(),
  remote: z.boolean(),
  salaryMin: z.number().nullable(),
  salaryMax: z.number().nullable(),
  description: z.string(),
  postedAt: z.iso.datetime().nullable(),
  score: z.number().int().nullable(),
  tier: JobTier.nullable(),
  reasons: z.array(z.string()),
  missingKeywords: z.array(z.string()),
  feedback: JobFeedbackAction.nullable(),
});
export type JobDetail = z.infer<typeof JobDetail>;
