// The api's Mastra. Agents arrive with the phases that use them; ping proves the path from a signed-in extension,
// through Mastra's Express integration, to Mastra's storage in Postgres, with no model call and no cost.
import { Mastra } from '@mastra/core/mastra';
import { createStep, createWorkflow } from '@mastra/core/workflows';
import { PostgresStore } from '@mastra/pg';
import { z } from 'zod';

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

export function createMastra(databaseUrl: string) {
  const storage = new PostgresStore({ id: 'api', connectionString: databaseUrl, schemaName: 'mastra', max: 5 });
  const mastra = new Mastra({ workflows: { ping }, storage, logger: false });
  return {
    mastra,
    async close() {
      await mastra.shutdown();
      await storage.close();
    },
  };
}
