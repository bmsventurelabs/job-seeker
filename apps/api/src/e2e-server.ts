// For apps/extension's end-to-end test only (never bundled: tsdown.config.ts doesn't list it): the real api, Postgres,
// Mastra and local bucket on a throwaway database, with Google's page and the worker's CV reader stood in. "Google"
// sends the browser straight back to the callback.
import path from 'node:path';
import { createDatabase, ping } from '@job-seeker/db';
import { createTestDatabase } from '@job-seeker/db/testing';
import { createStorage } from '@job-seeker/storage';
import express from 'express';
import { pino } from 'pino';
import { createApp } from './app';
import { seedJobs, standInParse } from './e2e-seed';
import { createMastra } from './mastra';
import { mastraRoutes } from './mastra/routes';

const port = Number(process.env.PORT);
const publicUrl = `http://localhost:${port}`;
const testDb = await createTestDatabase();
const database = createDatabase(testDb.url, { max: 3 });
// No model: autofill asks for everything a saved answer doesn't cover, so the test needs no Claude.
const ai = createMastra(testDb.url, { db: database.db });
// The local MinIO (docker-compose.yml), which lets any site upload as Garage does once the api has set it up.
const storage = createStorage({
  S3_ENDPOINT: process.env.TEST_S3_ENDPOINT ?? 'http://localhost:59010',
  S3_REGION: 'auto',
  S3_BUCKET: 'jobseeker-e2e',
  S3_ACCESS_KEY_ID: 'jobseeker',
  S3_SECRET_ACCESS_KEY: 'jobseeker-dev-secret',
  S3_FORCE_PATH_STYLE: true,
});
await storage.ensureBucket();
await seedJobs(database.db, storage, `${publicUrl}/e2e-pages`);
const parses = new Set<Promise<void>>();
const STAND_IN_LETTER = 'Dear Hiring Manager,\n\nI kept the books for four shops.\n\nKind regards,\nThandi Nkosi';

// The saved-down job pages autofill is tested on. They share the api's origin, which the extension may already read.
const root = express();
root.use('/e2e-pages', express.static(path.resolve(import.meta.dirname, '../../extension/e2e/pages')));
root.use(
  createApp({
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
    profiles: {
      db: database.db,
      storage,
      sendJob: async (name, data) => {
        // A moment later, as the worker would, so the panel shows its "reading" state first.
        if (name === 'cv.parse' && 'profileId' in data) {
          const parse = new Promise<void>((resolve) => setTimeout(resolve, 1500))
            .then(() => standInParse(database.db, storage, data.profileId))
            .finally(() => parses.delete(parse));
          parses.add(parse);
        }
        return null;
      },
    },
    jobs: { db: database.db },
    autofill: { db: database.db, runs: ai.autofill },
    // A stand-in writer: the letter is the test's, signed as the real writer signs it.
    coverLetters: {
      db: database.db,
      storage,
      write: async () => ({ ok: true, text: STAND_IN_LETTER }),
    },
    mastra: await mastraRoutes(ai.mastra),
  }),
);
const server = root.listen(port);

async function stop() {
  server.close();
  await Promise.allSettled(parses);
  await storage.deletePrefix('cv/').catch(() => 0);
  await storage.deletePrefix('cover/').catch(() => 0);
  await ai.close();
  await database.close();
  await testDb.drop();
  process.exit(0);
}
process.once('SIGTERM', () => void stop());
process.once('SIGINT', () => void stop());
