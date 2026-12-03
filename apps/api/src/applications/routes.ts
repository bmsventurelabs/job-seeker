import type { Application, ApplicationList, FollowUpEmail } from '@job-crawler/contracts';
import {
  ApplicationId,
  ApplicationUpdate,
  type CoverLetter,
  FOLLOW_UP_AFTER_DAYS,
  NewApplication,
} from '@job-crawler/contracts';
import { addDays, southAfricanDay } from '@job-crawler/core';
import { type Db, schema } from '@job-crawler/db';
import type { Storage } from '@job-crawler/storage';
import { and, desc, eq } from 'drizzle-orm';
import { type Request, Router } from 'express';
import { coverLetterKey } from '../cover-letters/routes';
import { HttpError } from '../errors';
import type { FollowUpEmailWriter } from '../mastra/writer';

const { applications, jobs, profiles } = schema;
type Row = typeof applications.$inferSelect;

export interface ApplicationDeps {
  db: Db;
  storage: Storage;
  /** The writer agent; without it (no Claude key) follow-up emails can't be drafted. */
  writeFollowUp?: FollowUpEmailWriter;
  now?: () => Date;
}

/** Where the letter sent with an application is kept: under the user, so deleting their data deletes it. */
export const applicationPrefix = (userId: string) => `applications/${userId}/`;
const letterKey = (userId: string, id: string) => `${applicationPrefix(userId)}${id}.txt`;
const TEXT = 'text/plain; charset=utf-8';
const noApplication = () => new HttpError(404, 'not_found', 'No such application');

const toApplication = (row: Row): Application => ({
  id: row.id,
  jobId: row.jobId,
  profileId: row.profileId,
  title: row.title,
  company: row.company,
  url: row.url,
  status: row.status,
  appliedAt: row.appliedAt,
  followUpOn: row.followUpOn,
  notes: row.notes,
  hasCoverLetter: row.coverLetterPath !== null,
});

/** /applications, behind sign-in: the tracker. Every route works on the signed-in user's rows only. */
export function applicationRoutes({ db, storage, writeFollowUp, now = () => new Date() }: ApplicationDeps): Router {
  const router = Router();

  async function own(req: Request): Promise<Row> {
    const id = ApplicationId.safeParse(req.params['id']);
    const [row] = id.success
      ? await db
          .select()
          .from(applications)
          .where(and(eq(applications.id, id.data), eq(applications.userId, req.auth!.userId)))
      : [];
    if (!row) throw noApplication();
    return row;
  }

  router.get('/applications', async (req, res) => {
    const rows = await db
      .select()
      .from(applications)
      .where(eq(applications.userId, req.auth!.userId))
      .orderBy(desc(applications.appliedAt), desc(applications.createdAt));
    res.json({ applications: rows.map(toApplication) } satisfies ApplicationList);
  });

  router.post('/applications', async (req, res) => {
    const userId = req.auth!.userId;
    const input = NewApplication.parse(req.body);
    const today = southAfricanDay(now());

    if (!('jobId' in input)) {
      const appliedAt = input.appliedAt ?? today;
      const [row] = await db
        .insert(applications)
        .values({
          userId,
          title: input.title,
          company: input.company,
          url: input.url,
          status: input.status,
          appliedAt,
          followUpOn: input.status === 'applied' ? addDays(appliedAt, FOLLOW_UP_AFTER_DAYS) : null,
          notes: input.notes,
        })
        .returning();
      res.status(201).json(toApplication(row!));
      return;
    }

    // "I submitted": the job and the profile used, both checked. Pressed twice, it is the same application.
    const [profile] = await db
      .select({ id: profiles.id })
      .from(profiles)
      .where(and(eq(profiles.id, input.profileId), eq(profiles.userId, userId)));
    if (!profile) throw new HttpError(404, 'not_found', 'No such profile');
    const [job] = await db.select().from(jobs).where(eq(jobs.id, input.jobId));
    if (!job) throw new HttpError(404, 'not_found', 'No such job');
    const [existing] = await db
      .select()
      .from(applications)
      .where(and(eq(applications.userId, userId), eq(applications.jobId, job.id)));
    if (existing) {
      res.json(toApplication(existing));
      return;
    }

    const [row] = await db
      .insert(applications)
      .values({
        userId,
        profileId: profile.id,
        jobId: job.id,
        title: job.title,
        company: job.company,
        url: job.url,
        appliedAt: today,
        followUpOn: addDays(today, FOLLOW_UP_AFTER_DAYS),
      })
      .onConflictDoNothing()
      .returning();
    if (!row) {
      // Pressed twice at once: the other request made it.
      const [made] = await db
        .select()
        .from(applications)
        .where(and(eq(applications.userId, userId), eq(applications.jobId, job.id)));
      res.json(toApplication(made!));
      return;
    }

    // The letter written for this job goes with the application, so it outlives the profile.
    const letter = await storage.get(coverLetterKey(userId, profile.id, job.id));
    if (!letter) {
      res.status(201).json(toApplication(row));
      return;
    }
    const key = letterKey(userId, row.id);
    await storage.put(key, letter, { contentType: TEXT });
    const [kept] = await db
      .update(applications)
      .set({ coverLetterPath: key })
      .where(eq(applications.id, row.id))
      .returning();
    res.status(201).json(toApplication(kept!));
  });

  router.patch('/applications/:id', async (req, res) => {
    const row = await own(req);
    const input = ApplicationUpdate.parse(req.body);
    if (Object.keys(input).length === 0) {
      res.json(toApplication(row));
      return;
    }
    const [updated] = await db.update(applications).set(input).where(eq(applications.id, row.id)).returning();
    res.json(toApplication(updated!));
  });

  router.delete('/applications/:id', async (req, res) => {
    const row = await own(req);
    await db.delete(applications).where(eq(applications.id, row.id));
    if (row.coverLetterPath) await storage.delete(row.coverLetterPath);
    res.status(204).end();
  });

  router.get('/applications/:id/cover-letter', async (req, res) => {
    const row = await own(req);
    const letter = row.coverLetterPath ? await storage.get(row.coverLetterPath) : null;
    if (!letter) throw new HttpError(404, 'not_found', 'No cover letter was kept with this application');
    res.json({ text: letter.toString('utf8') } satisfies CoverLetter);
  });

  router.post('/applications/:id/follow-up-email', async (req, res) => {
    const row = await own(req);
    if (!writeFollowUp) throw new HttpError(503, 'unavailable', 'Follow-up emails can’t be drafted right now.');
    const result = await writeFollowUp({ userId: req.auth!.userId, applicationId: row.id });
    if (!result.ok && result.reason === 'capped') {
      throw new HttpError(429, 'rate_limited', 'You’ve used today’s AI allowance. Try again tomorrow.');
    }
    if (!result.ok) throw noApplication();
    res.json({ text: result.text } satisfies FollowUpEmail);
  });

  return router;
}
