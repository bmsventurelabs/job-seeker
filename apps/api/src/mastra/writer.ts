// The writer agent (Claude Sonnet): a cover letter for one job, from the profile without its contact details. The
// person's name is added to the sign-off here, so it never goes to the model.
import { MAX_COVER_LETTER_CHARS } from '@job-seeker/contracts';
import { formProfileText } from '@job-seeker/core';
import { DAILY_AI_CALLS, type Db, schema, takeAiCall } from '@job-seeker/db';
import { COVER_LETTER_INSTRUCTIONS, coverLetterPrompt } from '@job-seeker/llm';
import { Agent } from '@mastra/core/agent';
import type { MastraModelConfig } from '@mastra/core/llm';
import { and, eq } from 'drizzle-orm';

const { jobs, profiles } = schema;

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
      { modelSettings: { maxOutputTokens: MAX_OUTPUT_TOKENS } },
    );
    const name = profile.data.basics.fullName?.trim();
    const letter = result.text.trim();
    const text = name && !letter.endsWith(name) ? `${letter}\n${name}` : letter;
    return { ok: true, text: text.slice(0, MAX_COVER_LETTER_CHARS) };
  };
}

export type CoverLetterWriter = ReturnType<typeof coverLetterWriter>;
