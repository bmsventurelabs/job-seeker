// For apps/extension's end-to-end test only (never bundled: tsdown.config.ts doesn't list it): the real api, Postgres,
// Mastra and local bucket on a throwaway database, with Google's page and the worker's CV reader stood in. "Google"
// sends the browser straight back to the callback.
import path from 'node:path';
import { createDatabase, ping } from '@job-crawler/db';
import { createTestDatabase } from '@job-crawler/db/testing';
import { createStorage } from '@job-crawler/storage';
import express from 'express';
import { pino } from 'pino';
import { createApp } from './app';
import { type BillingDeps, subscriptionCanceller } from './billing/routes';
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
  S3_BUCKET: 'jobcrawler-e2e',
  S3_ACCESS_KEY_ID: 'jobcrawler',
  S3_SECRET_ACCESS_KEY: 'jobcrawler-dev-secret',
  S3_FORCE_PATH_STYLE: true,
});
await storage.ensureBucket();
await seedJobs(database.db, storage, `${publicUrl}/e2e-pages`);
const parses = new Set<Promise<void>>();
const STAND_IN_FOLLOW_UP =
  'Subject: Following up on my application\n\nDear Hiring Manager,\n\nI’m still keen on the role.\n\nKind regards,\nThandi Nkosi';
const STAND_IN_LETTER = 'Dear Hiring Manager,\n\nI kept the books for four shops.\n\nKind regards,\nThandi Nkosi';
// A suggested answer with a gap for what only the person knows, as the real writer leaves one.
const STAND_IN_ANSWER = 'I closed the month in five days by [how you sped it up].';

// PayFast's published sandbox merchant. The test posts PayFast's notification itself, signed as PayFast signs it;
// where it comes from and PayFast's confirmation are stood in, and cancelling reaches no one.
const billing: BillingDeps = {
  db: database.db,
  publicUrl,
  payfast: { merchantId: '10000100', merchantKey: '46f0cd694581a', passphrase: 'jt7NOE43FZPn', sandbox: true },
  isPayFast: () => true,
  confirm: async () => true,
  cancel: async () => {},
};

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
    // No worker here: a search asked for is accepted, and nothing more happens.
    jobs: { db: database.db, sendJob: async () => null },
    autofill: { db: database.db, runs: ai.autofill, suggest: async () => ({ ok: true, text: STAND_IN_ANSWER }) },
    // A stand-in writer: the letter is the test's, signed as the real writer signs it.
    coverLetters: {
      db: database.db,
      storage,
      write: async () => ({ ok: true, text: STAND_IN_LETTER }),
    },
    settings: { db: database.db, storage, cancelSubscription: subscriptionCanceller(billing) },
    billing,
    applications: {
      db: database.db,
      storage,
      writeFollowUp: async () => ({ ok: true, text: STAND_IN_FOLLOW_UP }),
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
  await storage.deletePrefix('applications/').catch(() => 0);
  await ai.close();
  await database.close();
  await testDb.drop();
  process.exit(0);
}
process.once('SIGTERM', () => void stop());
process.once('SIGINT', () => void stop());
