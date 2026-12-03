import { AutofillAnswerRequest, ProfileId, StartAutofillRequest } from '@job-crawler/contracts';
import { type Db, schema } from '@job-crawler/db';
import { and, eq } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import { takeAllowance } from '../billing/limits';
import { HttpError } from '../errors';
import type { AutofillRuns } from '../mastra/autofill';

const { jobs, profiles } = schema;

export interface AutofillRouteDeps {
  db: Db;
  runs: AutofillRuns;
}

const RunId = z.uuid();

/**
 * /profiles/:id/autofill and /autofill/:runId/answer. Mounted after requireAuth. Mastra's own routes can't check who
 * owns a run, so these start and resume it themselves: a run belongs to the user it was started for.
 */
export function autofillRoutes({ db, runs }: AutofillRouteDeps): Router {
  const router = Router();

  router.post('/profiles/:id/autofill', async (req, res) => {
    const userId = req.auth!.userId;
    const profileId = ProfileId.safeParse(req.params['id']);
    const [profile] = profileId.success
      ? await db
          .select({ id: profiles.id })
          .from(profiles)
          .where(and(eq(profiles.id, profileId.data), eq(profiles.userId, userId)))
      : [];
    if (!profile) throw new HttpError(404, 'not_found', 'No such profile');
    const input = StartAutofillRequest.parse(req.body);
    await takeAllowance(db, userId, 'autofills');
    // A job that has gone since the list was loaded only loses the draft its description would help.
    const [job] = input.jobId ? await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, input.jobId)) : [];
    res.json(await runs.start({ userId, profileId: profile.id, jobId: job?.id ?? null, fields: input.fields }));
  });

  router.post('/autofill/:runId/answer', async (req, res) => {
    const runId = RunId.safeParse(req.params['runId']);
    if (!runId.success) throw new HttpError(404, 'not_found', 'No such form');
    const reply = AutofillAnswerRequest.parse(req.body);
    const step = await runs.answer(req.auth!.userId, runId.data, reply);
    if (step === null) throw new HttpError(404, 'not_found', 'No such form');
    if (step === 'done') throw new HttpError(409, 'conflict', 'This form has no question waiting. Scan again.');
    res.json(step);
  });

  return router;
}
