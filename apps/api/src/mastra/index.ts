// The api's Mastra: the autofill workflow, which pauses for the person's answers, the writer agent's cover letters, and
// ping, which proves the path from a signed-in extension through Mastra's Express integration to Mastra's storage in
// Postgres, at no cost.
import { Mastra } from '@mastra/core/mastra';
import { createStep, createWorkflow } from '@mastra/core/workflows';
import type { MastraModelConfig } from '@mastra/core/llm';
import { PostgresStore } from '@mastra/pg';
import { z } from 'zod';
import { type AutofillDeps, autofillRuns, createAutofillWorkflow, createFormFiller } from './autofill';
import { createPageGuide, pageGuider } from './page-guide';
import { answerWriter, coverLetterWriter, createWriter, followUpWriter } from './writer';

/** Where routes.ts puts the signed-in user's id. */
export const USER_ID = 'userId';

const Pong = z.object({ ok: z.literal(true), userId: z.string() });

const pong = createStep({
  id: 'pong',
  inputSchema: z.object({}),
  outputSchema: Pong,
  execute: async ({ requestContext }) => ({ ok: true as const, userId: String(requestContext.get(USER_ID)) }),
});

const ping = createWorkflow({ id: 'ping', inputSchema: z.object({}), outputSchema: Pong })
  .then(pong)
  .commit();

export type AiDeps = Omit<AutofillDeps, 'agent'> & {
  /** Claude. Without it, autofill asks the person every required field their saved answers don't cover. */
  model?: MastraModelConfig;
  /** Claude for writing (Sonnet). Without it, cover letters can't be written. */
  writerModel?: MastraModelConfig;
};

export function createMastra(databaseUrl: string, ai: AiDeps) {
  const storage = new PostgresStore({ id: 'api', connectionString: databaseUrl, schemaName: 'mastra', max: 5 });
  const formFiller = ai.model && createFormFiller(ai.model);
  const autofill = createAutofillWorkflow({ ...ai, agent: formFiller });
  const writer = ai.writerModel && createWriter(ai.writerModel);
  const pageGuide = ai.model && createPageGuide(ai.model);
  const mastra = new Mastra({
    agents: {
      ...(formFiller ? { formFiller } : {}),
      ...(writer ? { writer } : {}),
      ...(pageGuide ? { pageGuide } : {}),
    },
    workflows: { ping, autofill },
    storage,
    // Registering the agent here matters: on its own it logs model failures to the console, request included.
    logger: false,
  });
  return {
    mastra,
    autofill: autofillRuns(mastra),
    writeCoverLetter: writer && coverLetterWriter({ db: ai.db, agent: writer, dailyAiCalls: ai.dailyAiCalls }),
    writeFollowUp: writer && followUpWriter({ db: ai.db, agent: writer, dailyAiCalls: ai.dailyAiCalls }),
    suggestAnswer: writer && answerWriter({ db: ai.db, agent: writer, dailyAiCalls: ai.dailyAiCalls }),
    pageGuide: pageGuide && pageGuider({ db: ai.db, agent: pageGuide, dailyAiCalls: ai.dailyAiCalls }),
    async close() {
      await mastra.shutdown();
      await storage.close();
    },
  };
}
