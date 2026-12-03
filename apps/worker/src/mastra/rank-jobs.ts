// The job-scorer agent and the rank-jobs workflow, per profile: rule filters → vector shortlist (top 30) → job-scorer in
// parallel → save scores. Scores last until the profile or the job changes, so a run only pays for jobs new to the profile.
import { createHash } from 'node:crypto';
import { JobTier, type ProfileData } from '@job-crawler/contracts';
import {
  adjustScore,
  clampScore,
  jobFits,
  jobText,
  MAX_JOB_AGE_DAYS,
  scoringProfile,
  sourcesFor,
  tierFor,
} from '@job-crawler/core';
import { DAILY_AI_CALLS, type Db, loadSettings, schema, takeAiCall } from '@job-crawler/db';
import { JOB_SCORER_INSTRUCTIONS, PRIVATE_ROUTING, scorerJobPrompt, scorerProfilePrompt } from '@job-crawler/llm';
import { Agent } from '@mastra/core/agent';
import type { MastraModelConfig } from '@mastra/core/llm';
import { createStep, createWorkflow } from '@mastra/core/workflows';
import { and, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { eachLimited } from '../jobs/sources';

const { jobs, jobFeedback, jobScores, profiles } = schema;

/** The plan's shortlist. */
export const SHORTLIST_SIZE = 30;
/** Calls to Claude at once for one profile. */
const CONCURRENCY = 5;
/** Room for its thinking and a short answer. */
const MAX_OUTPUT_TOKENS = 4_000;
const MAX_REASONS = 3;
const MAX_KEYWORDS = 8;

export const createJobScorer = (model: MastraModelConfig) =>
  new Agent({ id: 'job-scorer', name: 'job-scorer', instructions: JOB_SCORER_INSTRUCTIONS, model });

// No bounds in the schema: Claude's structured output refuses minimum and maximum, so they are applied afterwards.
export const JobScorerOutput = z.object({
  score: z.number(),
  tier: JobTier,
  reasons: z.array(z.string()),
  missingKeywords: z.array(z.string()),
});

export interface JobScore {
  score: number;
  reasons: string[];
  missingKeywords: string[];
}

const tidy = (items: string[], most: number) =>
  items
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, most);

/** One call to the agent. The profile goes first and is marked for caching, as it repeats for every job. */
export async function scoreJob(agent: Agent<'job-scorer'>, profile: string, job: string): Promise<JobScore> {
  const result = await agent.generate(
    [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: scorerProfilePrompt(profile),
            providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } },
          },
          { type: 'text', text: scorerJobPrompt(job) },
        ],
      },
    ],
    {
      ...PRIVATE_ROUTING,
      structuredOutput: { schema: JobScorerOutput },
      modelSettings: { maxOutputTokens: MAX_OUTPUT_TOKENS },
    },
  );
  const output = JobScorerOutput.parse(result.object);
  return {
    score: clampScore(output.score),
    reasons: tidy(output.reasons, MAX_REASONS),
    missingKeywords: tidy(output.missingKeywords, MAX_KEYWORDS),
  };
}

export interface RankDeps {
  db: Db;
  agent: Agent<'job-scorer'>;
  dailyAiCalls?: number;
  now?: () => Date;
}

/** Which version of the profile a score belongs to. */
const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');

async function loadProfile(db: Db, profileId: string) {
  const [row] = await db
    .select({
      userId: profiles.userId,
      data: profiles.data,
      embedded: sql<boolean>`${profiles.embedding} is not null`,
    })
    .from(profiles)
    .where(eq(profiles.id, profileId));
  return row;
}

/**
 * Step 1: what the person could take, leaving out what they've said isn't for them, the sources they've switched off,
 * jobs older than they want to see, and pages other people saved.
 */
export async function filterJobs(
  db: Db,
  profile: { id: string; userId: string; data: ProfileData },
  now: Date,
): Promise<string[]> {
  const settings = await loadSettings(db, profile.userId);
  const sources = sourcesFor(settings.sources);
  if (sources.length === 0) return [];
  const profileId = profile.id;
  const candidates = await db
    .select({ id: jobs.id, title: jobs.title, location: jobs.location })
    .from(jobs)
    .leftJoin(
      jobFeedback,
      and(eq(jobFeedback.jobId, jobs.id), eq(jobFeedback.profileId, profileId), eq(jobFeedback.action, 'not_for_me')),
    )
    .where(
      and(
        isNotNull(jobs.embedding),
        sql`${jobFeedback.jobId} is null`,
        gt(jobs.lastSeenAt, new Date(now.getTime() - MAX_JOB_AGE_DAYS * 86_400_000)),
        // Age from when Job Crawler first found it: boards keep real, open jobs listed for months after posting.
        gt(jobs.createdAt, new Date(now.getTime() - settings.maxJobAgeDays * 86_400_000)),
        inArray(jobs.source, sources),
        or(isNull(jobs.addedBy), eq(jobs.addedBy, profile.userId)),
      ),
    );
  return candidates.filter((job) => jobFits(job, profile.data, now)).map((job) => job.id);
}

/**
 * Step 2: the nearest to the profile, an exact sort over what the filters left. A job the person saved from a page is
 * always kept: they asked for it.
 */
export async function shortlistJobs(db: Db, profileId: string, jobIds: string[]): Promise<string[]> {
  if (jobIds.length === 0) return [];
  const pages = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(inArray(jobs.id, jobIds), eq(jobs.source, 'page')));
  const rows = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(inArray(jobs.id, jobIds))
    .orderBy(
      sql`${jobs.embedding} <=> (select embedding from ${profiles} where ${profiles.id} = ${profileId})`,
      jobs.id,
    )
    .limit(SHORTLIST_SIZE);
  return [...new Set([...rows.map((row) => row.id), ...pages.map((row) => row.id)])];
}

/** Step 4: re-applies feedback to every score of the profile, so it needs no new AI call. */
export async function applyFeedback(db: Db, profileId: string): Promise<void> {
  const nearest = (action: 'saved' | 'not_for_me') => sql`(
    select max(1 - (j.embedding <=> f.embedding))
    from job_feedback jf join jobs f on f.id = jf.job_id
    where jf.profile_id = ${profileId} and jf.action = ${action} and f.id <> j.id
  )`;
  const { rows } = await db.execute<{
    job_id: string;
    base_score: number;
    score: number;
    saved: number | null;
    rejected: number | null;
  }>(sql`
    select s.job_id, s.base_score, s.score, ${nearest('saved')} as saved, ${nearest('not_for_me')} as rejected
    from job_scores s join jobs j on j.id = s.job_id
    where s.profile_id = ${profileId}
  `);
  for (const row of rows) {
    const score = adjustScore(row.base_score, row.saved, row.rejected);
    if (score === row.score) continue;
    await db
      .update(jobScores)
      .set({ score, tier: tierFor(score) })
      .where(and(eq(jobScores.profileId, profileId), eq(jobScores.jobId, row.job_id)));
  }
}

const Input = z.object({ profileId: z.uuid() });
const Filtered = Input.extend({ jobIds: z.array(z.uuid()) });
const Shortlisted = Input.extend({ jobIds: z.array(z.uuid()) });
const Scored = Input.extend({
  hash: z.string(),
  results: z.array(
    z.object({
      jobId: z.uuid(),
      score: z.number(),
      reasons: z.array(z.string()),
      missingKeywords: z.array(z.string()),
    }),
  ),
  shortlisted: z.number(),
  failed: z.number(),
  capped: z.boolean(),
});

export const RankReport = z.object({
  shortlisted: z.number(),
  scored: z.number(),
  failed: z.number(),
  /** The person's daily cap stopped the run; tomorrow's picks up the rest. */
  capped: z.boolean(),
});
export type RankReport = z.infer<typeof RankReport>;

export function createRankJobs({ db, agent, dailyAiCalls = DAILY_AI_CALLS, now = () => new Date() }: RankDeps) {
  const filter = createStep({
    id: 'filter-jobs',
    inputSchema: Input,
    outputSchema: Filtered,
    execute: async ({ inputData: { profileId } }) => {
      const profile = await loadProfile(db, profileId);
      // Deleted while queued, or nothing to match on yet.
      if (!profile?.embedded) return { profileId, jobIds: [] };
      return { profileId, jobIds: await filterJobs(db, { id: profileId, ...profile }, now()) };
    },
  });

  const shortlist = createStep({
    id: 'shortlist-jobs',
    inputSchema: Filtered,
    outputSchema: Shortlisted,
    execute: async ({ inputData: { profileId, jobIds } }) => ({
      profileId,
      jobIds: await shortlistJobs(db, profileId, jobIds),
    }),
  });

  const score = createStep({
    id: 'job-scorer',
    inputSchema: Shortlisted,
    outputSchema: Scored,
    execute: async ({ inputData: { profileId, jobIds } }) => {
      const empty = { profileId, hash: '', results: [], shortlisted: jobIds.length, failed: 0, capped: false };
      const profile = await loadProfile(db, profileId);
      if (!profile) return empty;
      const profileText = scoringProfile(profile.data, now());
      const hash = hashOf(profileText);

      const kept = await db
        .select({ jobId: jobScores.jobId })
        .from(jobScores)
        .where(and(eq(jobScores.profileId, profileId), eq(jobScores.profileHash, hash)));
      const scored = new Set(kept.map((row) => row.jobId));
      const todo = jobIds.filter((id) => !scored.has(id));
      if (todo.length === 0) return { ...empty, hash };

      const rows = await db
        .select({
          id: jobs.id,
          title: jobs.title,
          company: jobs.company,
          location: jobs.location,
          remote: jobs.remote,
          description: jobs.description,
        })
        .from(jobs)
        .where(inArray(jobs.id, todo));

      const results: z.infer<typeof Scored>['results'] = [];
      let failed = 0;
      let capped = false;
      const scoreOne = async (row: (typeof rows)[number]) => {
        if (capped) return;
        // Checked before each call, and atomic, so parallel calls can't pass the cap.
        if (!(await takeAiCall(db, profile.userId, dailyAiCalls))) {
          capped = true;
          return;
        }
        try {
          results.push({ jobId: row.id, ...(await scoreJob(agent, profileText, jobText(row))) });
        } catch {
          // Errors from the model client carry the request, profile included. So: only that it happened.
          failed++;
        }
      };
      // The first alone: a cache entry exists only once a response has begun, so the rest can then read it.
      const [first, ...others] = rows;
      if (first) await scoreOne(first);
      await eachLimited(others, CONCURRENCY, scoreOne);
      return { profileId, hash, results, shortlisted: jobIds.length, failed, capped };
    },
  });

  const save = createStep({
    id: 'save-scores',
    inputSchema: Scored,
    outputSchema: RankReport,
    execute: async ({ inputData: { profileId, hash, results, shortlisted, failed, capped } }) => {
      if (results.length) {
        await db
          .insert(jobScores)
          .values(
            results.map(({ jobId, score: base, reasons, missingKeywords }) => ({
              profileId,
              jobId,
              baseScore: base,
              score: base,
              tier: tierFor(base),
              reasons,
              missingKeywords,
              profileHash: hash,
            })),
          )
          .onConflictDoUpdate({
            target: [jobScores.profileId, jobScores.jobId],
            set: {
              baseScore: sql`excluded.base_score`,
              score: sql`excluded.score`,
              tier: sql`excluded.tier`,
              reasons: sql`excluded.reasons`,
              missingKeywords: sql`excluded.missing_keywords`,
              profileHash: sql`excluded.profile_hash`,
            },
          });
      }
      // Scores of an older profile go once this one is fully scored; until then they are better than an empty list.
      if (hash && !failed && !capped) {
        await db.delete(jobScores).where(and(eq(jobScores.profileId, profileId), ne(jobScores.profileHash, hash)));
      }
      await applyFeedback(db, profileId);
      return { shortlisted, scored: results.length, failed, capped };
    },
  });

  return createWorkflow({
    id: 'rank-jobs',
    inputSchema: Input,
    outputSchema: RankReport,
    // What it writes about a person belongs in job_scores, within reach of "delete my data", not in Mastra's tables.
    options: { shouldPersistSnapshot: () => false },
  })
    .then(filter)
    .then(shortlist)
    .then(score)
    .then(save)
    .commit();
}
