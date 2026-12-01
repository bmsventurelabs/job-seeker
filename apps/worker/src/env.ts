import { StorageEnv } from '@job-seeker/storage';
import { z } from 'zod';

// Read once at startup; a missing or malformed variable stops the process with a clear message.
const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  // Postgres on the compose network (deploy/compose.yml), or localhost in development.
  DATABASE_URL: z.url(),
  // Set by deploy/deploy.sh on every deploy: the commit running, and "production".
  GIT_COMMIT_SHA: z.string().optional(),
  APP_ENV: z.string().optional(),
  // Error reports: error-level log lines (a job that failed for good) go to Sentry. Off when unset.
  SENTRY_DSN: z.url().optional(),
  // Health check (compose healthcheck, deploy.sh): GET /healthz answers on this port while the worker is connected.
  PORT: z.coerce.number().int().positive().optional(),
  // Claude for the agents. Without it, a CV job fails with a message saying so.
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  // Vectors for matching. Without it, profiles parse and save but aren't embedded.
  OPENROUTER_API_KEY: z.string().min(1).optional(),
  // Job sources. Each is off without its key; the public company boards need none.
  JSEARCH_API_KEY: z.string().min(1).optional(),
  ADZUNA_APP_ID: z.string().min(1).optional(),
  ADZUNA_APP_KEY: z.string().min(1).optional(),
  // Tavily web search, which also needs ANTHROPIC_API_KEY: Claude reads the pages it finds.
  TAVILY_API_KEY: z.string().min(1).optional(),
});
export type Env = z.infer<typeof Env> & {
  /** The bucket, when S3_ENDPOINT is set (all S3_* variables are then required). */
  storage?: StorageEnv;
};

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = Env.safeParse(source);
  if (!parsed.success) throw new Error(`Invalid environment:\n${z.prettifyError(parsed.error)}`);
  if (!source.S3_ENDPOINT) return parsed.data;
  const storage = StorageEnv.safeParse(source);
  if (!storage.success) throw new Error(`Invalid environment:\n${z.prettifyError(storage.error)}`);
  return { ...parsed.data, storage: storage.data };
}
