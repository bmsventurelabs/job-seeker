import { z } from 'zod';

// Background jobs: queue name → payload schema. The worker handles them. Payloads carry ids, never content.
export const Jobs = {
  // Daily: deletes spent login codes and long-dead sessions.
  'auth.cleanup': z.object({}),
  // Runs the worker's Mastra ping workflow: proves pg-boss → Mastra → Postgres.
  'mastra.ping': z.object({}),
  // Runs the parse-cv workflow on a profile's uploaded CV.
  'cv.parse': z.object({ profileId: z.uuid() }),
  // Embeds a profile for matching, after the person saves it.
  'profile.embed': z.object({ profileId: z.uuid() }),
  // Every few hours: runs the ingest-jobs workflow.
  'jobs.ingest': z.object({}),
  // Every morning: queues jobs.rank for every profile with a vector whose person hasn't chosen "Only when I ask".
  'jobs.rank-all': z.object({}),
  // Every afternoon: the same, for those who chose "Twice a day".
  'jobs.rank-afternoon': z.object({}),
  // A job saved from a page: embeds it, then ranks the profile, which always scores the person's saved pages.
  'jobs.page-saved': z.object({ profileId: z.uuid() }),
  // Runs the rank-jobs workflow for one profile.
  'jobs.rank': z.object({ profileId: z.uuid() }),
};
export type JobName = keyof typeof Jobs;
export type JobData<N extends JobName> = z.infer<(typeof Jobs)[N]>;
