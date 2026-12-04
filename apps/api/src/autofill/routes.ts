import {
  AutofillAnswerRequest,
  PageGuideRequest,
  ProfileId,
  SaveAnswerRequest,
  StartAutofillRequest,
  SuggestAnswerRequest,
  type SuggestedAnswer,
} from '@job-crawler/contracts';
import { cleanLabel } from '@job-crawler/core';
import { type Db, schema } from '@job-crawler/db';
import { and, eq } from 'drizzle-orm';
import { type Request, Router } from 'express';
import { z } from 'zod';
import { takeAllowance } from '../billing/limits';
import { HttpError } from '../errors';
import type { AutofillRuns } from '../mastra/autofill';
import type { PageGuider } from '../mastra/page-guide';
import type { AnswerSuggester } from '../mastra/writer';

const { jobs, profiles, savedAnswers } = schema;

export interface AutofillRouteDeps {
  db: Db;
  runs: AutofillRuns;
  /** The writer agent's suggested answers; without it (no Claude key) the person writes their own. */
  suggest?: AnswerSuggester;
  /** What a page of an application flow is and its way on; without it the extension reads the page itself. */
  guide?: PageGuider;
}

const RunId = z.uuid();

/**
 * /profiles/:id/autofill and /autofill/:runId/answer. Mounted after requireAuth. Mastra's own routes can't check who
 * owns a run, so these start and resume it themselves: a run belongs to the user it was started for.
 */
export function autofillRoutes({ db, runs, suggest, guide }: AutofillRouteDeps): Router {
  const router = Router();

  /** The signed-in user's own profile, or 404. */
  async function ownProfile(req: Request) {
    const userId = req.auth!.userId;
    const profileId = ProfileId.safeParse(req.params['id']);
    const [profile] = profileId.success
      ? await db
          .select({ id: profiles.id })
          .from(profiles)
          .where(and(eq(profiles.id, profileId.data), eq(profiles.userId, userId)))
      : [];
    if (!profile) throw new HttpError(404, 'not_found', 'No such profile');
    return { userId, profile };
  }

  router.post('/profiles/:id/autofill', async (req, res) => {
    const { userId, profile } = await ownProfile(req);
    const input = StartAutofillRequest.parse(req.body);
    await takeAllowance(db, userId, 'autofills');
    // A job that has gone since the list was loaded only loses the draft its description would help.
    const [job] = input.jobId ? await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, input.jobId)) : [];
    res.json(await runs.start({ userId, profileId: profile.id, jobId: job?.id ?? null, fields: input.fields }));
  });

  // An outline of a page the extension's adapters don't know: labels and buttons, never what is typed in.
  router.post('/page-guide', async (req, res) => {
    const { outline } = PageGuideRequest.parse(req.body);
    if (!guide) throw new HttpError(503, 'unavailable', 'Pages can’t be read right now.');
    const result = await guide({ userId: req.auth!.userId, outline });
    if (!result.ok) throw new HttpError(429, 'rate_limited', 'You’ve used today’s AI allowance. Try again tomorrow.');
    res.json(result.guide);
  });

  router.post('/profiles/:id/answer-suggestion', async (req, res) => {
    const { userId, profile } = await ownProfile(req);
    const input = SuggestAnswerRequest.parse(req.body);
    if (!suggest) throw new HttpError(503, 'unavailable', 'Answers can’t be suggested right now.');
    const [job] = input.jobId ? await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, input.jobId)) : [];
    const result = await suggest({
      userId,
      profileId: profile.id,
      jobId: job?.id ?? null,
      question: cleanLabel(input.question),
    });
    if (!result.ok && result.reason === 'capped') {
      throw new HttpError(429, 'rate_limited', 'You’ve used today’s AI allowance. Try again tomorrow.');
    }
    if (!result.ok) throw new HttpError(404, 'not_found', 'No such profile');
    res.json({ answer: result.text } satisfies SuggestedAnswer);
  });

  router.put('/profiles/:id/saved-answers', async (req, res) => {
    const { profile } = await ownProfile(req);
    const input = SaveAnswerRequest.parse(req.body);
    const question = cleanLabel(input.question).slice(0, 1_000);
    await db
      .insert(savedAnswers)
      .values({ profileId: profile.id, question, answer: input.answer })
      .onConflictDoUpdate({ target: [savedAnswers.profileId, savedAnswers.question], set: { answer: input.answer } });
    res.status(204).end();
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
