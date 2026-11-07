import { createDatabase, deleteSpentAuth, ping, startQueue } from '@job-seeker/db';
import type { Embedder } from '@job-seeker/embeddings';
import type { Storage } from '@job-seeker/storage';
import type { MastraModelConfig } from '@mastra/core/llm';
import type { Logger } from 'pino';
import { createMastra } from './mastra';
import { embedProfile, parseCvJob } from './profiles';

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
  /** Overrides DAILY_AI_CALLS, for tests. */
  dailyAiCalls?: number;
}

export async function startWorker({
  databaseUrl,
  logger,
  storage,
  model,
  embedder,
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

  const embed = (profileId: string) => embedProfile({ db: database.db, embedder, logger }, profileId);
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

  return {
    healthy: () => ping(database.db).catch(() => false),
    async stop(timeoutMs) {
      await queue.stop(timeoutMs);
      await mastra.close();
      await database.close();
    },
  };
}
