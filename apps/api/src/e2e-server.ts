// For apps/extension's end-to-end test only (never bundled: tsdown.config.ts doesn't list it): the real api, Postgres
// and Mastra on a throwaway database, with only Google's page stood in. "Google" sends the browser straight back to
// the callback.
import { createDatabase, ping } from '@job-seeker/db';
import { createTestDatabase } from '@job-seeker/db/testing';
import { pino } from 'pino';
import { createApp } from './app';
import { seedJobs } from './e2e-seed';
import { createMastra } from './mastra';
import { mastraRoutes } from './mastra/routes';

const port = Number(process.env.PORT);
const publicUrl = `http://localhost:${port}`;
const testDb = await createTestDatabase();
const database = createDatabase(testDb.url, { max: 3 });
const ai = createMastra(testDb.url);
await seedJobs(database.db);

const server = createApp({
  logger: pino({ level: 'warn' }),
  version: 'e2e',
  checkDb: () => ping(database.db),
  auth: {
    db: database.db,
    publicUrl,
    jwtSecret: 'e2e-only-secret-0123456789abcdefghij',
    extensionIds: process.env.EXTENSION_IDS!.split(','),
    google: {
      authorizationUrl: (state) => new URL(`${publicUrl}/auth/google/callback?state=${state}&code=from-google`),
      identify: async () => ({ sub: 'e2e', email: 'e2e@example.com', emailVerified: true, name: 'E2E' }),
    },
  },
  profiles: { db: database.db, sendJob: async () => null },
  jobs: { db: database.db },
  mastra: await mastraRoutes(ai.mastra),
}).listen(port);

async function stop() {
  server.close();
  await ai.close();
  await database.close();
  await testDb.drop();
  process.exit(0);
}
process.once('SIGTERM', () => void stop());
process.once('SIGINT', () => void stop());
