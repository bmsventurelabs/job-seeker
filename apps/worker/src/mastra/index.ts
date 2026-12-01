// The worker's Mastra: pg-boss jobs run its workflows. Runs are stored in Postgres, in Mastra's own schema.
import type { MastraModelConfig } from '@mastra/core/llm';
import { Mastra } from '@mastra/core/mastra';
import { createStep, createWorkflow } from '@mastra/core/workflows';
import { PostgresStore } from '@mastra/pg';
import { z } from 'zod';
import { CvError } from '../cv/extract';
import { createIngestJobs, type IngestDeps, IngestReport } from './ingest-jobs';
import { createCvParser, createParseCv, type ParseCvDeps } from './parse-cv';
import { createJobScorer, createRankJobs, RankReport } from './rank-jobs';
import { createWebJobReader } from './web-jobs';

const Pong = z.object({ ok: z.literal(true) });

const pong = createStep({
  id: 'pong',
  inputSchema: z.object({}),
  outputSchema: Pong,
  execute: async () => ({ ok: true as const }),
});

/** No model call: proves pg-boss → Mastra → Postgres at no cost. */
const ping = createWorkflow({ id: 'ping', inputSchema: z.object({}), outputSchema: Pong })
  .then(pong)
  .commit();

export type CvDeps = Omit<ParseCvDeps, 'agent'> & { model: MastraModelConfig };

export type JobsDeps = IngestDeps & {
  /** Claude. Without it, jobs are fetched but not scored. */
  model?: MastraModelConfig;
  dailyAiCalls?: number;
};

export function createMastra(databaseUrl: string, cv?: CvDeps, jobs?: JobsDeps) {
  const storage = new PostgresStore({ id: 'worker', connectionString: databaseUrl, schemaName: 'mastra', max: 3 });
  const cvParser = cv && createCvParser(cv.model);
  const parseCv = cv && cvParser && createParseCv({ ...cv, agent: cvParser });
  const webJobReader = jobs?.model && jobs.sources.tavilyKey ? createWebJobReader(jobs.model) : undefined;
  const ingestJobs = jobs && createIngestJobs({ ...jobs, webJobReader });
  const jobScorer = jobs?.model && createJobScorer(jobs.model);
  const rankJobs =
    jobs && jobScorer && createRankJobs({ db: jobs.db, agent: jobScorer, dailyAiCalls: jobs.dailyAiCalls });
  const mastra = new Mastra({
    agents: {
      ...(cvParser ? { cvParser } : {}),
      ...(jobScorer ? { jobScorer } : {}),
      ...(webJobReader ? { webJobReader } : {}),
    },
    workflows: {
      ping,
      ...(parseCv ? { parseCv } : {}),
      ...(ingestJobs ? { ingestJobs } : {}),
      ...(rankJobs ? { rankJobs } : {}),
    },
    storage,
    // Registering the agent here matters: on its own it logs model failures to the console, request (the CV) included.
    logger: false,
  });
  return {
    async runPing() {
      const run = await mastra.getWorkflow('ping').createRun();
      const result = await run.start({ inputData: {} });
      if (result.status !== 'success') throw new Error(`ping ended as ${result.status}`);
      return run.runId;
    },
    /** Null when the server has no model or bucket. Throws CvError for what the person can act on. */
    parseCv: parseCv
      ? async (profileId: string) => {
          const run = await parseCv.createRun();
          const result = await run.start({ inputData: { profileId } });
          if (result.status === 'success') return;
          if (result.status !== 'failed') throw new Error(`parse-cv ended as ${result.status}`);
          if (result.error.name === 'CvError') throw new CvError(result.error.message);
          throw result.error;
        }
      : null,
    /** Null when the worker wasn't given its sources. */
    ingestJobs: ingestJobs
      ? async () => {
          const run = await ingestJobs.createRun();
          const result = await run.start({ inputData: {} });
          if (result.status === 'success') return IngestReport.parse(result.result);
          throw result.status === 'failed' ? result.error : new Error(`ingest-jobs ended as ${result.status}`);
        }
      : null,
    /** Null when the server has no model. */
    rankJobs: rankJobs
      ? async (profileId: string) => {
          const run = await rankJobs.createRun();
          const result = await run.start({ inputData: { profileId } });
          if (result.status === 'success') return RankReport.parse(result.result);
          throw result.status === 'failed' ? result.error : new Error(`rank-jobs ended as ${result.status}`);
        }
      : null,
    async close() {
      await mastra.shutdown();
      await storage.close();
    },
  };
}
