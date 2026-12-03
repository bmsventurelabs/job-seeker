// The ingest-jobs workflow, run on a schedule: fetch all sources in parallel → de-duplicate → save → embed new jobs.
// JSearch, Adzuna, the boards and Tavily web search are Mastra tools; each normalises what it fetches to the shape of the `jobs` table.
import { NewJob } from '@job-crawler/contracts';
import { dedupeJobs, dedupeKey, jobText } from '@job-crawler/core';
import { type Db, schema } from '@job-crawler/db';
import type { Embedder } from '@job-crawler/embeddings';
import { createTool } from '@mastra/core/tools';
import { createStep, createWorkflow } from '@mastra/core/workflows';
import { asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Fetched, fetchAdzuna, fetchBoards, fetchJSearch, type SourceOptions } from '../jobs/sources';
import { fetchWebJobs, type WebJobReader } from './web-jobs';

const { jobs, jobScores } = schema;

/** Rows per insert: well under Postgres's limit on parameters. */
const SAVE_BATCH = 200;
/** Vectors saved at a time, so a failure part-way through keeps what was paid for. */
const EMBED_BATCH = 64;

const Nothing = z.object({});
const FetchedJobs = z.object({ jobs: z.array(NewJob), failures: z.array(z.string()) });
const NOTHING_FETCHED: Fetched = { jobs: [], failures: [] };

export const IngestReport = z.object({
  fetched: z.number(),
  saved: z.number(),
  changed: z.number(),
  embedded: z.number(),
  failures: z.array(z.string()),
  /** Whether any source was asked for anything. */
  attempted: z.boolean(),
});
export type IngestReport = z.infer<typeof IngestReport>;

export interface IngestDeps {
  db: Db;
  sources: SourceOptions;
  /** Without it, jobs are saved and wait for a vector. */
  embedder?: Embedder;
  /** Reads the pages Tavily finds. Without it, web search is off. */
  webJobReader?: WebJobReader;
}

/** Saves what isn't already held under another source. → how many were new or changed, and which of them changed. */
export async function saveJobs(db: Db, fetched: NewJob[]): Promise<{ saved: number; changed: number }> {
  if (fetched.length === 0) return { saved: 0, changed: 0 };
  const keys = [...new Set(fetched.map(dedupeKey))];
  // Everything still listed, by whichever source: it hasn't closed.
  await db
    .update(jobs)
    .set({ lastSeenAt: sql`now()` })
    .where(inArray(jobs.dedupeKey, keys));
  const held = await db
    .select({ source: jobs.source, externalId: jobs.externalId, dedupeKey: jobs.dedupeKey })
    .from(jobs)
    .where(inArray(jobs.dedupeKey, keys));
  const elsewhere = new Set(held.map((row) => `${row.dedupeKey} ${row.source} ${row.externalId}`));
  const heldKeys = new Set(held.map((row) => row.dedupeKey));
  const fresh = fetched.filter((job) => {
    const key = dedupeKey(job);
    return !heldKeys.has(key) || elsewhere.has(`${key} ${job.source} ${job.externalId}`);
  });

  let saved = 0;
  const changed: string[] = [];
  for (let i = 0; i < fresh.length; i += SAVE_BATCH) {
    const rows = await db
      .insert(jobs)
      .values(
        fresh.slice(i, i + SAVE_BATCH).map((job) => ({
          ...job,
          postedAt: job.postedAt ? new Date(job.postedAt) : null,
          dedupeKey: dedupeKey(job),
        })),
      )
      .onConflictDoUpdate({
        target: [jobs.source, jobs.externalId],
        set: {
          url: sql`excluded.url`,
          applyUrl: sql`excluded.apply_url`,
          title: sql`excluded.title`,
          company: sql`excluded.company`,
          location: sql`excluded.location`,
          remote: sql`excluded.remote`,
          salaryMin: sql`excluded.salary_min`,
          salaryMax: sql`excluded.salary_max`,
          description: sql`excluded.description`,
          postedAt: sql`excluded.posted_at`,
          dedupeKey: sql`excluded.dedupe_key`,
          lastSeenAt: sql`now()`,
          embedding: sql`null`,
        },
        // Only a real change: an unchanged job keeps its vector and its scores.
        setWhere: sql`(${jobs.url}, ${jobs.applyUrl}, ${jobs.title}, ${jobs.company}, ${jobs.location}, ${jobs.remote}, ${jobs.salaryMin}, ${jobs.salaryMax}, ${jobs.description})
          is distinct from (excluded.url, excluded.apply_url, excluded.title, excluded.company, excluded.location, excluded.remote, excluded.salary_min, excluded.salary_max, excluded.description)`,
      })
      .returning({ id: jobs.id, updated: sql<boolean>`xmax <> 0` });
    saved += rows.length;
    changed.push(...rows.filter((row) => row.updated).map((row) => row.id));
  }
  // A score lasts until the profile or the job changes.
  if (changed.length) await db.delete(jobScores).where(inArray(jobScores.jobId, changed));
  return { saved, changed: changed.length };
}

/** Every job without a vector: new ones, changed ones, and any an earlier run didn't reach. Each is embedded once. */
export async function embedNewJobs(db: Db, embedder: Embedder | undefined): Promise<number> {
  if (!embedder) return 0;
  const pending = await db
    .select({
      id: jobs.id,
      title: jobs.title,
      company: jobs.company,
      location: jobs.location,
      remote: jobs.remote,
      description: jobs.description,
    })
    .from(jobs)
    .where(isNull(jobs.embedding))
    .orderBy(asc(jobs.createdAt));
  let embedded = 0;
  for (let i = 0; i < pending.length; i += EMBED_BATCH) {
    const batch = pending.slice(i, i + EMBED_BATCH);
    const vectors = await embedder.embed(batch.map(jobText));
    await db.transaction(async (tx) => {
      for (const [index, row] of batch.entries()) {
        await tx
          .update(jobs)
          .set({ embedding: Array.from(vectors[index]!) })
          .where(eq(jobs.id, row.id));
      }
    });
    embedded += batch.length;
  }
  return embedded;
}

export function createIngestJobs({ db, sources, embedder, webJobReader }: IngestDeps) {
  const { jsearchKey, adzuna, boards = [], terms = [], tavilyKey, fetchImpl } = sources;
  const webSearch = tavilyKey && webJobReader ? { apiKey: tavilyKey, reader: webJobReader } : undefined;

  const jsearchTool = createTool({
    id: 'jsearch',
    description: 'Fetches recent South African jobs from JSearch (Google for Jobs).',
    inputSchema: Nothing,
    outputSchema: FetchedJobs,
    execute: async () => (jsearchKey ? fetchJSearch(jsearchKey, terms, fetchImpl) : NOTHING_FETCHED),
  });
  const adzunaTool = createTool({
    id: 'adzuna',
    description: 'Fetches recent South African jobs from Adzuna.',
    inputSchema: Nothing,
    outputSchema: FetchedJobs,
    execute: async () => (adzuna ? fetchAdzuna(adzuna, terms, fetchImpl) : NOTHING_FETCHED),
  });
  const boardsTool = createTool({
    id: 'ats-boards',
    description: 'Fetches remote and South African jobs from public Greenhouse, Lever and Ashby boards.',
    inputSchema: Nothing,
    outputSchema: FetchedJobs,
    execute: async () => fetchBoards(boards, fetchImpl),
  });
  const tavilyTool = createTool({
    id: 'tavily',
    description: 'Searches the web with Tavily for recent South African job adverts, and reads the new pages it finds.',
    inputSchema: Nothing,
    outputSchema: FetchedJobs,
    execute: async () => (webSearch ? fetchWebJobs({ db, ...webSearch, terms, fetchImpl }) : NOTHING_FETCHED),
  });

  const Fetches = z.object({
    jsearch: FetchedJobs,
    adzuna: FetchedJobs,
    'ats-boards': FetchedJobs,
    tavily: FetchedJobs,
  });
  const Deduped = z.object({ jobs: z.array(NewJob), fetched: z.number(), failures: z.array(z.string()) });
  const Saved = Deduped.omit({ jobs: true }).extend({ saved: z.number(), changed: z.number() });

  const dedupe = createStep({
    id: 'dedupe',
    inputSchema: Fetches,
    outputSchema: Deduped,
    execute: async ({ inputData }) => {
      const all = Object.values(inputData);
      const fetched = all.flatMap((source) => source.jobs);
      // The same listing can answer several searches; one copy per (source, id) before going by company + title + location.
      const unique = [...new Map(fetched.map((job) => [`${job.source} ${job.externalId}`, job])).values()];
      return {
        jobs: dedupeJobs(unique),
        fetched: fetched.length,
        failures: all.flatMap((source) => source.failures),
      };
    },
  });

  const save = createStep({
    id: 'save',
    inputSchema: Deduped,
    outputSchema: Saved,
    execute: async ({ inputData: { jobs: fetched, ...rest } }) => ({ ...rest, ...(await saveJobs(db, fetched)) }),
  });

  const embed = createStep({
    id: 'embed-new-jobs',
    inputSchema: Saved,
    outputSchema: IngestReport,
    execute: async ({ inputData }) => ({
      ...inputData,
      embedded: await embedNewJobs(db, embedder),
      attempted: !!jsearchKey || !!adzuna || boards.length > 0 || !!webSearch,
    }),
  });

  return createWorkflow({
    id: 'ingest-jobs',
    inputSchema: Nothing,
    outputSchema: IngestReport,
    // A run is thousands of ads, already in the jobs table: nothing to gain from a second copy in Mastra's.
    options: { shouldPersistSnapshot: () => false },
  })
    .parallel([createStep(jsearchTool), createStep(adzunaTool), createStep(boardsTool), createStep(tavilyTool)])
    .then(dedupe)
    .then(save)
    .then(embed)
    .commit();
}
