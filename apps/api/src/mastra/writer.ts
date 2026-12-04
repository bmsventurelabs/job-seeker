// The writer agent (Claude Sonnet): a cover letter for one job, from the profile without its contact details. The
// person's name is added to the sign-off here, so it never goes to the model.
import { type ApplicationStatus, MAX_ANSWER_CHARS, MAX_COVER_LETTER_CHARS } from '@job-crawler/contracts';
import { formProfileText, isDemographic } from '@job-crawler/core';
import { DAILY_AI_CALLS, type Db, schema, takeAiCall } from '@job-crawler/db';
import {
  ANSWER_INSTRUCTIONS,
  answerPrompt,
  COVER_LETTER_INSTRUCTIONS,
  coverLetterPrompt,
  FOLLOW_UP_INSTRUCTIONS,
  followUpPrompt,
  PRIVATE_ROUTING,
} from '@job-crawler/llm';
import { Agent } from '@mastra/core/agent';
import type { MastraModelConfig } from '@mastra/core/llm';
import { and, eq } from 'drizzle-orm';

const { applications, jobs, profiles } = schema;

/** Room for its thinking and a 300-word letter. */
const MAX_OUTPUT_TOKENS = 4_000;
/** The job ad as the agent sees it. */
const MAX_JOB_CHARS = 8_000;

export const createWriter = (model: MastraModelConfig) =>
  new Agent({ id: 'writer', name: 'writer', instructions: COVER_LETTER_INSTRUCTIONS, model });

export interface WriterDeps {
  db: Db;
  agent: Agent<'writer'>;
  dailyAiCalls?: number;
}

export type WriteResult = { ok: true; text: string } | { ok: false; reason: 'not_found' | 'capped' };

/** Writes the letter for a profile the user owns and a job that exists. */
export function coverLetterWriter({ db, agent, dailyAiCalls = DAILY_AI_CALLS }: WriterDeps) {
  return async ({
    userId,
    profileId,
    jobId,
  }: {
    userId: string;
    profileId: string;
    jobId: string;
  }): Promise<WriteResult> => {
    const [profile] = await db
      .select({ data: profiles.data })
      .from(profiles)
      .where(and(eq(profiles.id, profileId), eq(profiles.userId, userId)));
    const [job] = await db
      .select({ title: jobs.title, company: jobs.company, location: jobs.location, description: jobs.description })
      .from(jobs)
      .where(eq(jobs.id, jobId));
    if (!profile || !job) return { ok: false, reason: 'not_found' };
    if (!(await takeAiCall(db, userId, dailyAiCalls))) return { ok: false, reason: 'capped' };

    const result = await agent.generate(
      coverLetterPrompt({
        profile: formProfileText(profile.data),
        job: [`${job.title} at ${job.company}`, job.location ?? '', job.description.slice(0, MAX_JOB_CHARS)]
          .filter(Boolean)
          .join('\n'),
      }),
      { ...PRIVATE_ROUTING, modelSettings: { maxOutputTokens: MAX_OUTPUT_TOKENS } },
    );
    const name = profile.data.basics.fullName?.trim();
    const letter = result.text.trim();
    const text = name && !letter.endsWith(name) ? `${letter}\n${name}` : letter;
    return { ok: true, text: text.slice(0, MAX_COVER_LETTER_CHARS) };
  };
}

export type CoverLetterWriter = ReturnType<typeof coverLetterWriter>;

const STAGES: Record<ApplicationStatus, string> = {
  applied: 'Applied, no reply yet',
  follow_up: 'Applied, following up',
  interview: 'Interviewed',
  offer: 'Offer received',
  closed: 'Closed',
};
/** The follow-up email's room: a short email. */
const MAX_FOLLOW_UP_CHARS = 2_000;

export type FollowUpResult = { ok: true; text: string } | { ok: false; reason: 'not_found' | 'capped' };

/**
 * Drafts a follow-up email for one of the user's applications, from the profile it was made with (or the active one)
 * without contact details. Signed with the person's name here, like the cover letter.
 */
export function followUpWriter({ db, agent, dailyAiCalls = DAILY_AI_CALLS }: WriterDeps) {
  return async ({ userId, applicationId }: { userId: string; applicationId: string }): Promise<FollowUpResult> => {
    const [application] = await db
      .select()
      .from(applications)
      .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)));
    if (!application) return { ok: false, reason: 'not_found' };
    const owned = await db
      .select({ id: profiles.id, data: profiles.data, isActive: profiles.isActive })
      .from(profiles)
      .where(eq(profiles.userId, userId));
    const profile =
      owned.find((p) => p.id === application.profileId) ?? owned.find((p) => p.isActive) ?? owned[0] ?? null;
    if (!(await takeAiCall(db, userId, dailyAiCalls))) return { ok: false, reason: 'capped' };

    const result = await agent.generate(
      followUpPrompt({
        profile: profile ? formProfileText(profile.data) : '',
        application: [
          `${application.title} at ${application.company}`,
          `Stage: ${STAGES[application.status]}`,
          `Applied on ${application.appliedAt}`,
          application.notes.trim() && `Notes: ${application.notes.trim()}`,
        ]
          .filter(Boolean)
          .join('\n'),
      }),
      {
        ...PRIVATE_ROUTING,
        instructions: FOLLOW_UP_INSTRUCTIONS,
        modelSettings: { maxOutputTokens: MAX_OUTPUT_TOKENS },
      },
    );
    const name = profile?.data.basics.fullName?.trim();
    const email = result.text.trim();
    const text = name && !email.endsWith(name) ? `${email}\n${name}` : email;
    return { ok: true, text: text.slice(0, MAX_FOLLOW_UP_CHARS) };
  };
}

export type FollowUpEmailWriter = ReturnType<typeof followUpWriter>;

/** Room for its thinking and a 180-word answer. */
const MAX_ANSWER_TOKENS = 3_000;
/** The job ad as the answer sees it: enough to speak to the job. */
const MAX_ANSWER_JOB_CHARS = 6_000;

export type SuggestResult = { ok: true; text: string } | { ok: false; reason: 'not_found' | 'capped' };

/**
 * Suggests an answer to one open question on an application form, from a profile the user owns and the job when there
 * is one. An empty text when the question is the person's own to answer: the model says NONE, or it asks who they are.
 */
export function answerWriter({ db, agent, dailyAiCalls = DAILY_AI_CALLS }: WriterDeps) {
  return async ({
    userId,
    profileId,
    jobId,
    question,
  }: {
    userId: string;
    profileId: string;
    jobId: string | null;
    question: string;
  }): Promise<SuggestResult> => {
    const [profile] = await db
      .select({ data: profiles.data })
      .from(profiles)
      .where(and(eq(profiles.id, profileId), eq(profiles.userId, userId)));
    if (!profile) return { ok: false, reason: 'not_found' };
    if (isDemographic(question)) return { ok: true, text: '' };
    const [job] = jobId
      ? await db
          .select({ title: jobs.title, company: jobs.company, description: jobs.description })
          .from(jobs)
          .where(eq(jobs.id, jobId))
      : [];
    if (!(await takeAiCall(db, userId, dailyAiCalls))) return { ok: false, reason: 'capped' };

    const result = await agent.generate(
      answerPrompt({
        profile: formProfileText(profile.data),
        job: job ? `${job.title} at ${job.company}\n${job.description.slice(0, MAX_ANSWER_JOB_CHARS)}` : null,
        question,
      }),
      {
        ...PRIVATE_ROUTING,
        instructions: ANSWER_INSTRUCTIONS,
        modelSettings: { maxOutputTokens: MAX_ANSWER_TOKENS },
      },
    );
    const text = result.text.trim();
    return { ok: true, text: /^none\.?$/i.test(text) ? '' : text.slice(0, MAX_ANSWER_CHARS) };
  };
}

export type AnswerSuggester = ReturnType<typeof answerWriter>;
