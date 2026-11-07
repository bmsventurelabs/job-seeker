// Error reporting for the api and the worker: Sentry, fed by the logs. Every
// error-level log line becomes a Sentry event, so the existing logger.error calls (a failed request, a job
// that failed for good, a queue error) report without anything else to remember. Off without SENTRY_DSN.
//
// Privacy: no request bodies, headers or user details; only the message, the error and the ids in the log
// line (userId, jobId, …), never the text of a CV, a profile or an answer.
import * as Sentry from '@sentry/node';
import type { LoggerOptions } from 'pino';

export interface SentryOptions {
  dsn?: string;
  /** api or worker */
  service: string;
  /** The git sha (set by deploy/deploy.sh) */
  release?: string;
  environment?: string;
  /** Tests: sees each event as it would be sent (after the privacy filter), and nothing is sent. */
  inspect?(event: Sentry.ErrorEvent): void;
}

let enabled = false;

export function startSentry({ dsn, service, release, environment, inspect }: SentryOptions): boolean {
  if (!dsn) return false;
  Sentry.init({
    dsn,
    release,
    environment: environment ?? 'development',
    sendDefaultPii: false,
    // Never the values of variables in a stack frame (they can hold CV text).
    includeLocalVariables: false,
    tracesSampleRate: 0,
    initialScope: { tags: { service } },
    beforeSend(event) {
      delete event.request;
      delete event.user;
      if (inspect) {
        inspect(event);
        return null;
      }
      return event;
    },
    // Console and HTTP breadcrumbs can carry CV text.
    beforeBreadcrumb: () => null,
  });
  enabled = true;
  return true;
}

/** Only these fields of a log line go to Sentry, as tags. */
const SAFE = /(^|[a-z])(Id|id)$|^(job|attempt|status|code)$/;

/** What an error-level log line sends: the error (or the message), and the ids. */
export function reportLog(fields: Record<string, unknown> | undefined, message: string | undefined): void {
  if (!enabled) return;
  const tags: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields ?? {})) {
    if (SAFE.test(k) && (typeof v === 'string' || typeof v === 'number')) tags[k] = String(v).slice(0, 200);
  }
  const err = fields?.['err'];
  if (err instanceof Error) Sentry.captureException(err, { tags, extra: { log: message } });
  else Sentry.captureMessage(message ?? 'error', { level: 'error', tags });
}

/** pino options: error and fatal lines also go to Sentry. */
export function sentryLogHooks(): Pick<LoggerOptions, 'hooks'> {
  return {
    hooks: {
      logMethod(args, method, level) {
        if (level >= 50) {
          const [first, second] = args as unknown[];
          if (typeof first === 'string') reportLog(undefined, first);
          else reportLog(first as Record<string, unknown>, typeof second === 'string' ? second : undefined);
        }
        return method.apply(this, args);
      },
    },
  };
}

/** Sends what is queued (shutdown). */
export async function flushSentry(timeoutMs = 2000): Promise<void> {
  if (enabled) await Sentry.flush(timeoutMs);
}
