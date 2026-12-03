import { type Alerts, AlertsQuery, type Settings, SettingsUpdate } from '@job-crawler/contracts';
import { sourcesFor, southAfricanDay } from '@job-crawler/core';
import { type Db, loadSettings, saveSettings, schema } from '@job-crawler/db';
import type { Storage } from '@job-crawler/storage';
import { and, desc, eq, gt, inArray, isNull, lte, notInArray, or, sql } from 'drizzle-orm';
import { Router } from 'express';
import { applicationPrefix } from '../applications/routes';
import { checkSearchSchedule } from '../billing/limits';

const { applications, jobFeedback, jobs, jobScores, profiles, users } = schema;

/** The most new jobs one notification lists. */
const MAX_ALERT_JOBS = 5;

export interface SettingsDeps {
  db: Db;
  storage?: Storage;
  /** Cancels the person's PayFast subscription (billing/routes.ts): Delete my data stops the payments first. */
  cancelSubscription?(userId: string): Promise<void>;
  now?: () => Date;
}

/** /settings, /alerts and DELETE /me, behind sign-in. */
export function settingsRoutes({ db, storage, cancelSubscription, now = () => new Date() }: SettingsDeps): Router {
  const router = Router();

  router.get('/settings', async (req, res) => {
    res.json((await loadSettings(db, req.auth!.userId)) satisfies Settings);
  });

  router.put('/settings', async (req, res) => {
    const userId = req.auth!.userId;
    const input = SettingsUpdate.parse(req.body);
    await checkSearchSchedule(db, userId, input.search);
    const current = await loadSettings(db, userId);
    const next: Settings = { ...current, ...input, sources: { ...current.sources, ...input.sources } };
    await saveSettings(db, userId, next);
    res.json(next);
  });

  // What the extension's hourly check may notify about: new jobs over the alert score for the active profile, from the
  // sources the person has on, and the follow-ups due today.
  router.get('/alerts', async (req, res) => {
    const userId = req.auth!.userId;
    const { since } = AlertsQuery.parse(req.query);
    const checkedAt = now();
    const settings = await loadSettings(db, userId);
    const sources = sourcesFor(settings.sources);
    const [active] = await db
      .select({ id: profiles.id })
      .from(profiles)
      .where(and(eq(profiles.userId, userId), eq(profiles.isActive, true)));

    const found =
      active && settings.alertScore !== null && sources.length
        ? await db
            .select({ id: jobs.id, title: jobs.title, company: jobs.company, score: jobScores.score })
            .from(jobScores)
            .innerJoin(jobs, eq(jobs.id, jobScores.jobId))
            .leftJoin(jobFeedback, and(eq(jobFeedback.profileId, active.id), eq(jobFeedback.jobId, jobs.id)))
            .where(
              and(
                eq(jobScores.profileId, active.id),
                gt(jobScores.createdAt, new Date(since)),
                lte(jobScores.createdAt, checkedAt),
                gt(jobScores.score, settings.alertScore),
                inArray(jobs.source, sources),
                or(isNull(jobs.addedBy), eq(jobs.addedBy, userId)),
                isNull(jobFeedback.action),
              ),
            )
            .orderBy(desc(jobScores.score))
            .limit(MAX_ALERT_JOBS)
        : [];

    const [due] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(applications)
      .where(
        and(
          eq(applications.userId, userId),
          lte(applications.followUpOn, southAfricanDay(checkedAt)),
          notInArray(applications.status, ['offer', 'closed']),
        ),
      );

    res.json({ jobs: found, followUpsDue: due!.count, checkedAt: checkedAt.toISOString() } satisfies Alerts);
  });

  // Delete my data: the account and everything under it. Rows go by cascade from the user; files and Mastra's own
  // records of the person's autofill runs are removed here.
  router.delete('/me', async (req, res) => {
    const userId = req.auth!.userId;
    const owned = await db.select({ id: profiles.id }).from(profiles).where(eq(profiles.userId, userId));
    // Before anything is deleted: if PayFast can't be told, the person is told to try again, with nothing lost.
    await cancelSubscription?.(userId);
    if (storage) {
      await storage.deletePrefix(`cv/${userId}/`);
      await storage.deletePrefix(`cover/${userId}/`);
      await storage.deletePrefix(applicationPrefix(userId));
    }
    await deleteMastraRecords(db, userId);
    await db.delete(users).where(eq(users.id, userId));
    req.log.info({ profiles: owned.length }, 'user deleted their data');
    res.status(204).end();
  });

  return router;
}

/** Every row in Mastra's tables that names the user as its resource: workflow runs with their answers, and the like. */
async function deleteMastraRecords(db: Db, userId: string): Promise<void> {
  const { rows } = await db.execute<{ table_name: string; column_name: string }>(sql`
    select table_name, column_name from information_schema.columns
    where table_schema = 'mastra' and column_name in ('resourceId', 'resource_id')
  `);
  for (const { table_name, column_name } of rows) {
    await db.execute(sql`delete from ${sql.identifier('mastra')}.${sql.identifier(table_name)}
      where ${sql.identifier(column_name)} = ${userId}`);
  }
}
