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
};
export type JobName = keyof typeof Jobs;
export type JobData<N extends JobName> = z.infer<(typeof Jobs)[N]>;
