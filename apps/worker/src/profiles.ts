// The profile jobs: reading a CV into a profile, and embedding a saved profile for matching.
import { profileText } from '@job-crawler/core';
import { type Db, type JobInfo, schema } from '@job-crawler/db';
import type { Embedder } from '@job-crawler/embeddings';
import { and, eq, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import { CvError } from './cv/extract';

const { profiles } = schema;

const TRY_AGAIN = 'Something went wrong reading this CV. Please try again.';

/**
 * What may be logged about a failure while a CV was in play. Errors from the model client carry the request (the CV)
 * and the response (the profile), database errors carry their parameters, and logs go to Sentry. So: the kind and
 * status, never the message or the object.
 */
export function safeError(err: unknown, job = 'cv.parse'): Error {
  const name = err instanceof Error ? err.name : typeof err;
  const status = (err as { statusCode?: unknown } | null)?.statusCode;
  return new Error(`${job} failed: ${name}${typeof status === 'number' ? ` (HTTP ${status})` : ''}`);
}

export interface ParseJobDeps {
  db: Db;
  logger: Logger;
  /** The workflow; null when the server has no model or bucket. */
  parseCv: ((profileId: string) => Promise<void>) | null;
}

export async function parseCvJob(
  { db, logger, parseCv }: ParseJobDeps,
  profileId: string,
  { lastAttempt }: Pick<JobInfo, 'lastAttempt'>,
): Promise<void> {
  const fail = (parseError: string) =>
    db.update(profiles).set({ parseStatus: 'failed', parseError }).where(eq(profiles.id, profileId));

  const started = await db
    .update(profiles)
    .set({ parseStatus: 'parsing', parseError: null })
    .where(eq(profiles.id, profileId))
    .returning({ id: profiles.id });
  if (started.length === 0) return; // deleted while queued
  if (!parseCv) {
    logger.warn({ profileId }, 'cv.parse: no model or bucket configured');
    await fail('Reading CVs is not set up on the server');
    return;
  }
  try {
    await parseCv(profileId);
    logger.info({ profileId }, 'cv parsed');
  } catch (err) {
    if (err instanceof CvError) {
      await fail(err.message);
      return;
    }
    if (lastAttempt) await fail(TRY_AGAIN);
    throw safeError(err);
  }
}

export interface EmbedDeps {
  db: Db;
  embedder?: Embedder;
  logger: Logger;
}

/** Reads the saved profile when it runs, so it always embeds what is there now. */
export async function embedProfile({ db, embedder, logger }: EmbedDeps, profileId: string): Promise<void> {
  if (!embedder) {
    logger.warn({ profileId }, 'profile.embed: no OpenRouter key configured');
    return;
  }
  const [row] = await db.select({ data: profiles.data }).from(profiles).where(eq(profiles.id, profileId));
  if (!row) return; // deleted while queued
  const text = profileText(row.data);
  const [vector] = text ? await embedder.embed([text]) : [];
  // Only if nobody saved in between: the vector would belong to old data, and their save queued a new job.
  await db
    .update(profiles)
    .set({ embedding: vector ? Array.from(vector) : null })
    .where(and(eq(profiles.id, profileId), sql`${profiles.data} = ${JSON.stringify(row.data)}::jsonb`));
}
