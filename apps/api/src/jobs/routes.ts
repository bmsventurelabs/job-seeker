import type { JobDetail } from '@job-seeker/contracts';
import {
  JobFeedbackRequest,
  JobId,
  type JobList,
  JobListQuery,
  type JobSummary,
  ProfileId,
} from '@job-seeker/contracts';
import { MAX_JOB_AGE_DAYS, TIER_FLOORS } from '@job-seeker/core';
import { type Db, schema } from '@job-seeker/db';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { Router } from 'express';
import { HttpError } from '../errors';

const { jobFeedback, jobs, jobScores, profiles } = schema;

const noProfile = () => new HttpError(404, 'not_found', 'No such profile');
const noJob = () => new HttpError(404, 'not_found', 'No such job');

export interface JobDeps {
  db: Db;
  now?: () => Date;
}

/**
 * /profiles/:id/jobs. Mounted after requireAuth. Jobs are shared, but what a profile thinks of them isn't: every route
 * first checks that the signed-in user owns the profile. Ranking happens on the worker's schedule, never from here.
 */
export function jobRoutes({ db, now = () => new Date() }: JobDeps): Router {
  const router = Router();

  async function ownProfileId(req: { auth?: { userId: string }; params: Record<string, unknown> }): Promise<string> {
    const id = ProfileId.safeParse(req.params['id']);
    if (!id.success) throw noProfile();
    const [row] = await db
      .select({ id: profiles.id })
      .from(profiles)
      .where(and(eq(profiles.id, id.data), eq(profiles.userId, req.auth!.userId)));
    if (!row) throw noProfile();
    return row.id;
  }

  function jobIdOf(req: { params: Record<string, unknown> }): string {
    const id = JobId.safeParse(req.params['jobId']);
    if (!id.success) throw noJob();
    return id.data;
  }

  const iso = (date: Date | null) => date?.toISOString() ?? null;

  router.get('/profiles/:id/jobs', async (req, res) => {
    const profileId = await ownProfileId(req);
    const { filter, limit, offset } = JobListQuery.parse(req.query);

    const saved = sql`${jobFeedback.action} = 'saved'`;
    const oldest = new Date(now().getTime() - MAX_JOB_AGE_DAYS * 86_400_000).toISOString();
    // Not for me is gone from the list. A job that has closed goes too, unless the person saved it.
    const visible = and(
      eq(jobScores.profileId, profileId),
      sql`(${jobFeedback.action} is null or ${saved})`,
      sql`(${saved} or ${jobs.lastSeenAt} > ${oldest}::timestamptz)`,
    );
    const from = () =>
      db
        .select({
          all: sql<number>`count(*)::int`,
          high: sql<number>`(count(*) filter (where ${jobScores.score} >= ${TIER_FLOORS.High}))::int`,
          saved: sql<number>`(count(*) filter (where ${saved}))::int`,
        })
        .from(jobScores)
        .innerJoin(jobs, eq(jobs.id, jobScores.jobId))
        .leftJoin(jobFeedback, and(eq(jobFeedback.profileId, profileId), eq(jobFeedback.jobId, jobs.id)))
        .where(visible);
    const [counts] = await from();

    const chosen =
      filter === 'high' ? sql`${jobScores.score} >= ${TIER_FLOORS.High}` : filter === 'saved' ? saved : undefined;
    const rows = await db
      .select({
        id: jobs.id,
        source: jobs.source,
        title: jobs.title,
        company: jobs.company,
        location: jobs.location,
        remote: jobs.remote,
        salaryMin: jobs.salaryMin,
        salaryMax: jobs.salaryMax,
        postedAt: jobs.postedAt,
        score: jobScores.score,
        tier: jobScores.tier,
        reasons: jobScores.reasons,
        action: jobFeedback.action,
      })
      .from(jobScores)
      .innerJoin(jobs, eq(jobs.id, jobScores.jobId))
      .leftJoin(jobFeedback, and(eq(jobFeedback.profileId, profileId), eq(jobFeedback.jobId, jobs.id)))
      .where(and(visible, chosen))
      .orderBy(desc(jobScores.score), asc(jobs.id))
      .limit(limit)
      .offset(offset);

    const body: JobList = {
      jobs: rows.map(({ reasons, action, postedAt, ...row }): JobSummary => ({
        ...row,
        postedAt: iso(postedAt),
        reason: reasons[0] ?? null,
        saved: action === 'saved',
      })),
      counts: counts!,
    };
    res.json(body);
  });

  router.get('/profiles/:id/jobs/:jobId', async (req, res) => {
    const profileId = await ownProfileId(req);
    const jobId = jobIdOf(req);
    const [row] = await db
      .select({
        id: jobs.id,
        source: jobs.source,
        url: jobs.url,
        applyUrl: jobs.applyUrl,
        title: jobs.title,
        company: jobs.company,
        location: jobs.location,
        remote: jobs.remote,
        salaryMin: jobs.salaryMin,
        salaryMax: jobs.salaryMax,
        description: jobs.description,
        postedAt: jobs.postedAt,
        score: jobScores.score,
        tier: jobScores.tier,
        reasons: jobScores.reasons,
        missingKeywords: jobScores.missingKeywords,
        feedback: jobFeedback.action,
      })
      .from(jobs)
      .leftJoin(jobScores, and(eq(jobScores.profileId, profileId), eq(jobScores.jobId, jobs.id)))
      .leftJoin(jobFeedback, and(eq(jobFeedback.profileId, profileId), eq(jobFeedback.jobId, jobs.id)))
      .where(eq(jobs.id, jobId));
    if (!row) throw noJob();
    const body: JobDetail = {
      ...row,
      postedAt: iso(row.postedAt),
      reasons: row.reasons ?? [],
      missingKeywords: row.missingKeywords ?? [],
    };
    res.json(body);
  });

  // Saved / not for me. It feeds the next ranking, not this one: scores change on the worker's schedule.
  router.put('/profiles/:id/jobs/:jobId/feedback', async (req, res) => {
    const profileId = await ownProfileId(req);
    const jobId = jobIdOf(req);
    const { action } = JobFeedbackRequest.parse(req.body);
    const [job] = await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, jobId));
    if (!job) throw noJob();
    await db
      .insert(jobFeedback)
      .values({ profileId, jobId, action })
      .onConflictDoUpdate({ target: [jobFeedback.profileId, jobFeedback.jobId], set: { action } });
    res.status(204).end();
  });

  router.delete('/profiles/:id/jobs/:jobId/feedback', async (req, res) => {
    const profileId = await ownProfileId(req);
    await db.delete(jobFeedback).where(and(eq(jobFeedback.profileId, profileId), eq(jobFeedback.jobId, jobIdOf(req))));
    res.status(204).end();
  });

  return router;
}
