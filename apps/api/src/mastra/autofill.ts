// The form-filler agent and the autofill workflow: fields from the content script → saved answers → form-filler →
// suspend for each required field still empty → resume with the person's answer → values back to the page.
import {
  type AutofillStep,
  type FieldAnswer,
  FieldAnswer as FieldAnswerSchema,
  FormField,
} from '@job-crawler/contracts';
import { cleanLabel, formProfileText, isDemographic, matchOption, questionKey } from '@job-crawler/core';
import { DAILY_AI_CALLS, type Db, schema, takeAiCall } from '@job-crawler/db';
import { FORM_FILLER_INSTRUCTIONS, formFillerPrompt, PRIVATE_ROUTING } from '@job-crawler/llm';
import { Agent } from '@mastra/core/agent';
import type { MastraModelConfig } from '@mastra/core/llm';
import type { Mastra } from '@mastra/core/mastra';
import { createStep, createWorkflow } from '@mastra/core/workflows';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

const { jobs, profiles, savedAnswers } = schema;

/** Room for its thinking and a short answer to every field. */
const MAX_OUTPUT_TOKENS = 6_000;
/** The job ad as the agent sees it: enough to draft from, and a bound on what a long ad costs. */
const MAX_JOB_CHARS = 6_000;
const MAX_ANSWER_CHARS = 5_000;

export const createFormFiller = (model: MastraModelConfig) =>
  new Agent({ id: 'form-filler', name: 'form-filler', instructions: FORM_FILLER_INSTRUCTIONS, model });

// An empty string for "ask the person": Claude's structured output allows few nullable fields.
export const FormFillerOutput = z.object({
  answers: z.array(z.object({ fieldId: z.string(), answer: z.string() })),
});

const CHOICES = new Set<FormField['kind']>(['select', 'radio', 'checkbox']);

/** The value to put in a field for an answer, or null when the answer doesn't fit it. */
function valueFor(field: FormField, answer: string): string | null {
  const trimmed = answer.trim().slice(0, MAX_ANSWER_CHARS);
  if (!trimmed) return null;
  return CHOICES.has(field.kind) ? matchOption(field.options, trimmed) : trimmed;
}

const Input = z.object({
  userId: z.uuid(),
  profileId: z.uuid(),
  jobId: z.uuid().nullable(),
  fields: z.array(FormField),
});
const Filled = z.object({
  answers: z.array(FieldAnswerSchema),
  questions: z.array(FormField),
  left: z.array(z.string()),
});
const Done = z.object({ answers: z.array(FieldAnswerSchema), left: z.array(z.string()) });
const Asking = z.object({ question: FormField, answers: z.array(FieldAnswerSchema), left: z.array(z.string()) });
const Reply = z.object({ answer: z.string(), save: z.boolean() });

export interface AutofillDeps {
  db: Db;
  /** The form-filler. Without it, every required field the saved answers don't cover is asked. */
  agent?: Agent<'form-filler'>;
  dailyAiCalls?: number;
  /** Where a model failure is reported: the run goes on without the agent. */
  onAgentError?(err: unknown): void;
}

export function createAutofillWorkflow({ db, agent, dailyAiCalls = DAILY_AI_CALLS, onAgentError }: AutofillDeps) {
  /** The agent's answers for the fields, or none when it can't run. Never throws: the person is asked instead. */
  async function draft(userId: string, data: z.infer<typeof Input>, fields: FormField[]) {
    if (!agent || fields.length === 0 || !(await takeAiCall(db, userId, dailyAiCalls))) return [];
    const [profile] = await db.select({ data: profiles.data }).from(profiles).where(eq(profiles.id, data.profileId));
    const [job] = data.jobId
      ? await db
          .select({ title: jobs.title, company: jobs.company, description: jobs.description })
          .from(jobs)
          .where(eq(jobs.id, data.jobId))
      : [];
    try {
      const result = await agent.generate(
        formFillerPrompt({
          profile: formProfileText(profile!.data),
          job: job ? `${job.title} at ${job.company}\n${job.description.slice(0, MAX_JOB_CHARS)}` : null,
          fields: fields.map(({ id, label, kind, required, options }) => ({ id, label, kind, required, options })),
        }),
        {
          ...PRIVATE_ROUTING,
          structuredOutput: { schema: FormFillerOutput },
          modelSettings: { maxOutputTokens: MAX_OUTPUT_TOKENS },
        },
      );
      return FormFillerOutput.parse(result.object).answers;
    } catch (err) {
      onAgentError?.(err);
      return [];
    }
  }

  const answerFields = createStep({
    id: 'answer-fields',
    inputSchema: Input,
    outputSchema: Filled,
    execute: async ({ inputData }) => {
      const answers: FieldAnswer[] = [];
      const left: string[] = [];
      const rest: FormField[] = [];
      const saved = new Map(
        (
          await db
            .select({ question: savedAnswers.question, answer: savedAnswers.answer })
            .from(savedAnswers)
            .where(eq(savedAnswers.profileId, inputData.profileId))
        ).map((row) => [questionKey(row.question), row.answer]),
      );
      for (const field of inputData.fields) {
        // Files and demographic questions are the person's.
        if (field.kind === 'file' || isDemographic(field.label)) {
          left.push(field.id);
          continue;
        }
        const known = saved.get(questionKey(field.label));
        const value = known === undefined ? null : valueFor(field, known);
        if (value === null) rest.push(field);
        else answers.push({ fieldId: field.id, value, source: 'saved' });
      }

      for (const { fieldId, answer } of await draft(inputData.userId, inputData, rest)) {
        const field = rest.find((f) => f.id === fieldId);
        const value = field && valueFor(field, answer);
        if (value && !answers.some((a) => a.fieldId === fieldId)) answers.push({ fieldId, value, source: 'ai' });
      }

      const unanswered = rest.filter((field) => !answers.some((a) => a.fieldId === field.id));
      return {
        answers,
        questions: unanswered.filter((field) => field.required),
        left: [...left, ...unanswered.filter((field) => !field.required).map((field) => field.id)],
      };
    },
  });

  const ask = createStep({
    id: 'ask',
    inputSchema: Filled,
    outputSchema: Done,
    suspendSchema: Asking,
    resumeSchema: Reply,
    execute: async ({ inputData, resumeData, suspendData, suspend, getInitData }) => {
      const answers = [...(suspendData?.answers ?? inputData.answers)];
      const { left } = inputData;
      if (resumeData && suspendData) {
        const field = suspendData.question;
        const value = valueFor(field, resumeData.answer);
        // An answer that is none of the options: asked again.
        if (value === null) return suspend({ question: field, answers, left });
        answers.push({ fieldId: field.id, value, source: 'you' });
        if (resumeData.save) {
          const { profileId } = getInitData<z.infer<typeof Input>>();
          const question = cleanLabel(field.label).slice(0, 1_000);
          await db
            .insert(savedAnswers)
            .values({ profileId, question, answer: value })
            .onConflictDoUpdate({ target: [savedAnswers.profileId, savedAnswers.question], set: { answer: value } });
        }
      }
      const next = inputData.questions.find((field) => !answers.some((a) => a.fieldId === field.id));
      if (next) return suspend({ question: next, answers, left });
      return { answers, left };
    },
  });

  return createWorkflow({ id: 'autofill', inputSchema: Input, outputSchema: Done })
    .then(answerFields)
    .then(ask)
    .commit();
}

export type AutofillWorkflow = ReturnType<typeof createAutofillWorkflow>;

/** Starting and resuming runs, scoped to their user: a run belongs to the user it was started for. */
export function autofillRuns(mastra: Mastra) {
  const workflow = () => mastra.getWorkflow('autofill');

  function toStep(runId: string, result: { status: string; [key: string]: unknown }): AutofillStep {
    if (result.status === 'suspended') {
      const asking = Asking.parse((result.suspendPayload as Record<string, unknown>)['ask']);
      return { runId, answers: asking.answers, question: asking.question, left: asking.left };
    }
    if (result.status === 'success') {
      const done = Done.parse(result.result);
      return { runId, answers: done.answers, question: null, left: done.left };
    }
    throw result.status === 'failed' ? result.error : new Error(`autofill ended as ${result.status}`);
  }

  return {
    async start(input: z.infer<typeof Input>): Promise<AutofillStep> {
      const run = await workflow().createRun({ resourceId: input.userId });
      return toStep(run.runId, await run.start({ inputData: input }));
    },

    /** Null when the user has no such run; 'done' when it isn't waiting for an answer. */
    async answer(userId: string, runId: string, reply: z.infer<typeof Reply>): Promise<AutofillStep | null | 'done'> {
      const state = await workflow().getWorkflowRunById(runId, { withNestedWorkflows: false });
      if (!state || state.resourceId !== userId) return null;
      if (state.status !== 'suspended') return 'done';
      const run = await workflow().createRun({ runId, resourceId: userId });
      return toStep(runId, await run.resume({ step: 'ask', resumeData: reply }));
    },
  };
}

export type AutofillRuns = ReturnType<typeof autofillRuns>;
