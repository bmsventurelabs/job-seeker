import { createDatabase, deleteSpentAuth, ping, schema, startQueue } from '@job-seeker/db';
import type { Embedder } from '@job-seeker/embeddings';
import type { Storage } from '@job-seeker/storage';
import type { MastraModelConfig } from '@mastra/core/llm';
import { eq, isNotNull, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import type { SourceOptions } from './jobs/sources';
import { createMastra } from './mastra';
import { embedProfile, parseCvJob, safeError } from './profiles';

const { jobScores, profiles } = schema;

export interface Worker {
  /** The database answers (GET /healthz). */
  healthy(): Promise<boolean>;
  /** Stops taking jobs, lets running ones finish (up to `timeoutMs`), closes connections. */
  stop(timeoutMs?: number): Promise<void>;
}

export interface WorkerOptions {
  databaseUrl: string;
  logger: Logger;
  /** The bucket with the CVs. Without it or `model`, a CV job fails with a message saying so. */
  storage?: Storage;
  /** Claude, for the agents. */
  model?: MastraModelConfig;
  /** Without it, profiles parse and save but don't get a vector. */
  embedder?: Embedder;
  /** Where to fetch jobs from. Without it, jobs.ingest has nothing to do. */
  jobSources?: SourceOptions;
  /** Overrides DAILY_AI_CALLS, for tests. */
  dailyAiCalls?: number;
}

export async function startWorker({
  databaseUrl,
  logger,
  storage,
  model,
  embedder,
  jobSources,
  dailyAiCalls,
}: WorkerOptions): Promise<Worker> {
  const database = createDatabase(databaseUrl, { max: 5 });
  const queue = await startQueue(databaseUrl, {
    role: 'worker',
    onError: (err) => logger.error({ err }, 'queue error'),
    // A job that threw: pg-boss tries again, or (the last attempt) gives up. Giving up is an error report.
    onFailed: (job, err, info) =>
      info.lastAttempt
        ? logger.error({ err, job, jobId: info.id, attempt: info.retryCount }, 'job failed')
        : logger.warn({ err, job, jobId: info.id, attempt: info.retryCount }, 'job failed; will retry'),
  });

  const embed = async (profileId: string) => {
    await embedProfile({ db: database.db, embedder, logger }, profileId);
    // A new profile gets its first ranking now rather than tomorrow. After that the daily run covers it, so that
    // reworking a profile doesn't spend the person's daily AI calls once per save.
    const [row] = await database.db
      .select({
        embedded: sql<boolean>`${profiles.embedding} is not null`,
        scored: sql<boolean>`exists (select 1 from ${jobScores} where ${jobScores.profileId} = ${profiles.id})`,
      })
      .from(profiles)
      .where(eq(profiles.id, profileId));
    if (row?.embedded && !row.scored) await queue.send('jobs.rank', { profileId });
  };
  const mastra = createMastra(
    databaseUrl,
    storage && model
      ? {
          db: database.db,
          storage,
          model,
          dailyAiCalls,
          // The last step of parse-cv. If it fails the parse is safe; a job of its own keeps trying.
          embed: async (profileId) => {
            try {
              await embed(profileId);
            } catch (err) {
              logger.warn({ err, profileId }, 'embedding failed; will retry');
              await queue.send('profile.embed', { profileId });
            }
          },
        }
      : undefined,
    jobSources || model ? { db: database.db, sources: jobSources ?? {}, embedder, model, dailyAiCalls } : undefined,
  );

  await queue.work('auth.cleanup', async (_data, id) => {
    const deleted = await deleteSpentAuth(database.db);
    logger.info({ jobId: id, deleted }, 'auth cleanup');
  });
  // 03:17 UTC, a quiet hour.
  await queue.schedule('auth.cleanup', '17 3 * * *', {});

  await queue.work('mastra.ping', async (_data, id) => {
    const runId = await mastra.runPing();
    logger.info({ jobId: id, runId }, 'mastra ping');
  });

  await queue.work('cv.parse', ({ profileId }, _id, info) =>
    parseCvJob({ db: database.db, logger, parseCv: mastra.parseCv }, profileId, info),
  );
  await queue.work('profile.embed', ({ profileId }) => embed(profileId));

  await queue.work('jobs.ingest', async (_data, id) => {
    if (!mastra.ingestJobs) return;
    const { attempted, ...report } = await mastra.ingestJobs();
    if (!attempted) logger.warn({ jobId: id }, 'jobs.ingest: no job sources configured');
    if (report.failures.length) logger.warn({ jobId: id, failures: report.failures }, 'some job sources failed');
    logger.info({ jobId: id, ...report, failures: report.failures.length }, 'jobs ingested');
  });
  // Every six hours, a little after the hour.
  await queue.schedule('jobs.ingest', '5 */6 * * *', {});

  await queue.work('jobs.rank-all', async (_data, id) => {
    const rows = await database.db.select({ id: profiles.id }).from(profiles).where(isNotNull(profiles.embedding));
    for (const row of rows) await queue.send('jobs.rank', { profileId: row.id });
    logger.info({ jobId: id, profiles: rows.length }, 'ranking queued');
  });
  // 02:30 UTC, 04:30 in South Africa: after the night's fetch, with fresh scores by morning.
  await queue.schedule('jobs.rank-all', '30 2 * * *', {});

  await queue.work('jobs.rank', async ({ profileId }, id) => {
    if (!mastra.rankJobs) {
      logger.warn({ jobId: id, profileId }, 'jobs.rank: no model configured');
      return;
    }
    let report;
    try {
      report = await mastra.rankJobs(profileId);
    } catch (err) {
      throw safeError(err, 'jobs.rank');
    }
    logger.info({ jobId: id, profileId, ...report }, 'jobs ranked');
    // What was scored is saved, so a retry pays only for what failed.
    if (report.failed) throw new Error(`jobs.rank failed: job-scorer failed on ${report.failed} jobs`);
  });

  return {
    healthy: () => ping(database.db).catch(() => false),
    async stop(timeoutMs) {
      await queue.stop(timeoutMs);
      await mastra.close();
      await database.close();
    },
  };
}
