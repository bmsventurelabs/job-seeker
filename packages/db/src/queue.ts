import { type JobData, type JobName, Jobs } from '@job-crawler/contracts';
import { PgBoss, type QueueOptions as BossQueueOptions } from 'pg-boss';

// pg-boss keeps the job queue in Postgres (its own `pgboss` schema, created and migrated by start()).

/** Queues that differ from pg-boss's defaults (2 retries at once, 15 minutes to finish). */
export const QUEUE_OPTIONS: Partial<Record<JobName, BossQueueOptions>> = {
  // These call outside services: a little time between tries gets past a brief outage or a rate limit.
  'cv.parse': { retryLimit: 2, retryDelay: 30, retryBackoff: true },
  'profile.embed': { retryLimit: 4, retryDelay: 30, retryBackoff: true },
  // Many pages from many sources, then the embeddings: longer than the default 15 minutes.
  'jobs.ingest': { retryLimit: 1, retryDelay: 300, expireInSeconds: 3_600 },
  // A retry scores only what the last try didn't.
  'jobs.rank': { retryLimit: 2, retryDelay: 60, retryBackoff: true, expireInSeconds: 1_800 },
};

/** Which attempt a handler is running (0 = first), and whether it is the last one pg-boss will make. */
export interface JobInfo {
  id: string;
  retryCount: number;
  lastAttempt: boolean;
  /** Aborted when the job expires or the worker stops. */
  signal: AbortSignal;
}

export interface QueueOptions {
  /** The worker supervises (expiry, retention, maintenance); the api only sends. */
  role: 'worker' | 'sender';
  onError(err: Error): void;
  /** A handler threw (pg-boss retries it unless it was the last attempt). */
  onFailed?(job: JobName, err: unknown, info: JobInfo): void;
}

export interface Queue {
  boss: PgBoss;
  send<N extends JobName>(name: N, data: JobData<N>): Promise<string | null>;
  /** Handles jobs of one queue; a payload that doesn't match its schema fails the job. */
  work<N extends JobName>(
    name: N,
    handler: (data: JobData<N>, id: string, info: JobInfo) => Promise<void>,
  ): Promise<string>;
  /** Sends the job on a cron schedule (UTC), from the worker's scheduler. Replaces an earlier schedule. */
  schedule<N extends JobName>(name: N, cron: string, data: JobData<N>): Promise<void>;
  /** Stops taking jobs and waits (up to `timeoutMs`) for running ones to finish. */
  stop(timeoutMs?: number): Promise<void>;
}

export async function startQueue(url: string, { role, onError, onFailed }: QueueOptions): Promise<Queue> {
  const worker = role === 'worker';
  const boss = new PgBoss({ connectionString: url, supervise: worker, schedule: worker, max: worker ? 5 : 2 });
  boss.on('error', onError);
  await boss.start();
  // Idempotent; every process creates the queues it may touch, so start order doesn't matter.
  for (const name of Object.keys(Jobs) as JobName[]) {
    const options = QUEUE_OPTIONS[name];
    await boss.createQueue(name, options);
    // createQueue leaves an existing queue as it was.
    if (options && worker) await boss.updateQueue(name, options);
  }

  return {
    boss,
    send: async (name, data) => boss.send(name, Jobs[name].parse(data)),
    work: (name, handler) =>
      boss.work<unknown>(name, async (jobs) => {
        const retryLimit = QUEUE_OPTIONS[name]?.retryLimit ?? 2;
        for (const job of jobs) {
          const info = {
            id: job.id,
            retryCount: job.retryCount,
            lastAttempt: job.retryCount >= retryLimit,
            signal: job.signal,
          };
          try {
            await handler(Jobs[name].parse(job.data) as JobData<typeof name>, job.id, info);
          } catch (err) {
            onFailed?.(name, err, info);
            throw err;
          }
        }
      }),
    schedule: (name, cron, data) => boss.schedule(name, cron, Jobs[name].parse(data)),
    stop: (timeoutMs = 25_000) => boss.stop({ graceful: true, timeout: timeoutMs }),
  };
}
