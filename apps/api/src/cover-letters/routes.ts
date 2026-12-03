import type { CoverLetter } from '@job-crawler/contracts';
import { CoverLetterRequest, ProfileId, SaveCoverLetterRequest } from '@job-crawler/contracts';
import { type Db, schema } from '@job-crawler/db';
import type { Storage } from '@job-crawler/storage';
import { and, eq } from 'drizzle-orm';
import { type Request, Router } from 'express';
import { takeAllowance } from '../billing/limits';
import { HttpError } from '../errors';
import type { CoverLetterWriter } from '../mastra/writer';

const { jobs, profiles } = schema;

export interface CoverLetterDeps {
  db: Db;
  storage: Storage;
  /** The writer agent; without it (no Claude key) letters can still be kept, not written. */
  write?: CoverLetterWriter;
}

/** Where a profile's letter for a job is kept: under the profile, so deleting it deletes them. */
export const coverLetterPrefix = (userId: string, profileId: string) => `cover/${userId}/${profileId}/`;
export const coverLetterKey = (userId: string, profileId: string, jobId: string) =>
  `${coverLetterPrefix(userId, profileId)}${jobId}.txt`;
const TEXT = 'text/plain; charset=utf-8';

/** /profiles/:id/cover-letter, behind sign-in: the letter for a job, written once and kept, and edited by the person. */
export function coverLetterRoutes({ db, storage, write }: CoverLetterDeps): Router {
  const router = Router();

  /** The user's own profile and an existing job, or 404. */
  async function owned(req: Request, jobId: string) {
    const userId = req.auth!.userId;
    const profileId = ProfileId.safeParse(req.params['id']);
    const [profile] = profileId.success
      ? await db
          .select({ id: profiles.id })
          .from(profiles)
          .where(and(eq(profiles.id, profileId.data), eq(profiles.userId, userId)))
      : [];
    if (!profile) throw new HttpError(404, 'not_found', 'No such profile');
    const [job] = await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, jobId));
    if (!job) throw new HttpError(404, 'not_found', 'No such job');
    return { userId, profileId: profile.id, key: coverLetterKey(userId, profile.id, job.id) };
  }

  router.post('/profiles/:id/cover-letter', async (req, res) => {
    const input = CoverLetterRequest.parse(req.body);
    const { userId, profileId, key } = await owned(req, input.jobId);
    if (!input.fresh) {
      const kept = await storage.get(key);
      if (kept) {
        res.json({ text: kept.toString('utf8') } satisfies CoverLetter);
        return;
      }
    }
    if (!write) throw new HttpError(503, 'unavailable', 'Cover letters can’t be written right now.');
    // A letter already kept costs nothing; a new one counts against the free plan's day.
    await takeAllowance(db, userId, 'coverLetters');
    const result = await write({ userId, profileId, jobId: input.jobId });
    if (!result.ok && result.reason === 'capped') {
      throw new HttpError(429, 'rate_limited', 'You’ve used today’s AI allowance. Try again tomorrow.');
    }
    if (!result.ok) throw new HttpError(404, 'not_found', 'No such job');
    await storage.put(key, result.text, { contentType: TEXT });
    res.json({ text: result.text } satisfies CoverLetter);
  });

  router.put('/profiles/:id/cover-letter', async (req, res) => {
    const input = SaveCoverLetterRequest.parse(req.body);
    const { key } = await owned(req, input.jobId);
    await storage.put(key, input.text, { contentType: TEXT });
    res.status(204).end();
  });

  return router;
}
