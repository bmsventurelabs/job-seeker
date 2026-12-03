import { ExtensionId } from '@job-crawler/contracts';
import { StorageEnv } from '@job-crawler/storage';
import { z } from 'zod';

// Read once at startup; a missing or malformed variable stops the process with a clear message.
const Env = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    // Postgres on the compose network (deploy/compose.yml), or localhost in development.
    DATABASE_URL: z.url(),
    // Set by deploy/deploy.sh on every deploy: the commit running, and "production".
    GIT_COMMIT_SHA: z.string().optional(),
    APP_ENV: z.string().optional(),
    // Error reports: error-level log lines go to Sentry. Off when unset.
    SENTRY_DSN: z.url().optional(),
    // The api's address as browsers reach it: the Google callback, the access tokens' issuer.
    PUBLIC_URL: z.url().optional(),
    // HS256 key for access tokens; `openssl rand -base64 48`.
    AUTH_JWT_SECRET: z.string().min(32, 'AUTH_JWT_SECRET must be at least 32 characters'),
    // Google sign-in is off (503) until both are set.
    GOOGLE_CLIENT_ID: z.string().min(1).optional(),
    GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
    // OpenRouter, for Claude: the form-filler and the writer. Without it, autofill asks the person what their saved
    // answers don't cover, and cover letters and follow-ups aren't drafted.
    OPENROUTER_API_KEY: z.string().min(1).optional(),
    // PayFast, for the unlimited plan: upgrading answers 503 until all three are set. PAYFAST_SANDBOX=true for
    // sandbox.payfast.co.za.
    PAYFAST_MERCHANT_ID: z.string().min(1).optional(),
    PAYFAST_MERCHANT_KEY: z.string().min(1).optional(),
    PAYFAST_PASSPHRASE: z.string().min(1).optional(),
    PAYFAST_SANDBOX: z.stringbool().default(false),
    // The extensions a sign-in may hand its code to, comma-separated.
    EXTENSION_IDS: z
      .string()
      .transform((v) =>
        v
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      )
      .pipe(z.array(ExtensionId).min(1)),
  })
  .superRefine((env, ctx) => {
    if (!!env.GOOGLE_CLIENT_ID !== !!env.GOOGLE_CLIENT_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['GOOGLE_CLIENT_ID'],
        message: 'set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or neither',
      });
    }
    const payfast = [env.PAYFAST_MERCHANT_ID, env.PAYFAST_MERCHANT_KEY, env.PAYFAST_PASSPHRASE].filter(Boolean).length;
    if (payfast !== 0 && payfast !== 3) {
      ctx.addIssue({
        code: 'custom',
        path: ['PAYFAST_MERCHANT_ID'],
        message: 'set PAYFAST_MERCHANT_ID, PAYFAST_MERCHANT_KEY and PAYFAST_PASSPHRASE together, or none',
      });
    }
  })
  .transform((env) => ({ ...env, PUBLIC_URL: (env.PUBLIC_URL ?? `http://localhost:${env.PORT}`).replace(/\/+$/, '') }));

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
