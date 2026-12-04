import type { Server } from 'node:http';
import { createDatabase, type Database, ping, type Queue, startQueue } from '@job-crawler/db';
import { mastraModel } from '@job-crawler/llm';
import { flushSentry, sentryLogHooks, startSentry } from '@job-crawler/observability';
import { createStorage } from '@job-crawler/storage';
import { pino } from 'pino';
import { createApp } from './app';
import { type BillingDeps, subscriptionCanceller } from './billing/routes';
import { googleAuth } from './auth/google';
import { loadEnv } from './env';
import { createMastra } from './mastra';
import { mastraRoutes } from './mastra/routes';

/** A model failure without its content. */
function agentError(err: unknown) {
  const { name = 'Error', statusCode } = (err ?? {}) as { name?: string; statusCode?: number };
  return new Error(`form-filler: ${name}${statusCode ? ` (HTTP ${statusCode})` : ''}`);
}

const env = loadEnv();
const version = env.GIT_COMMIT_SHA?.slice(0, 7) ?? 'dev';
startSentry({ dsn: env.SENTRY_DSN, service: 'api', release: version, environment: env.APP_ENV });
const logger = pino({ level: env.LOG_LEVEL, ...sentryLogHooks() });

// Filled in as startup proceeds; shutdown closes whatever has been opened.
const open: { database?: Database; mastra?: { close(): Promise<void> }; queue?: Queue; server?: Server } = {};

// Docker sends SIGTERM on redeploy: stop accepting, finish in-flight requests, close connections, exit.
// Handlers go before startup so a SIGTERM while connecting still shuts down cleanly (the Dockerfile's
// tini forwards it). deploy/compose.yml gives 30 s (stop_grace_period) before SIGKILL.
let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'shutting down');
  setTimeout(() => process.exit(1), 25_000).unref();
  const { server, mastra, queue, database } = open;
  if (server) {
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeIdleConnections();
    await closed;
  }
  await mastra?.close().catch((err: unknown) => logger.error({ err }, 'mastra close failed'));
  await queue?.stop(5_000).catch((err: unknown) => logger.error({ err }, 'queue close failed'));
  await database?.close();
  await flushSentry();
  process.exit(0);
}
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

const database = (open.database = createDatabase(env.DATABASE_URL));
const ai = (open.mastra = createMastra(env.DATABASE_URL, {
  db: database.db,
  model: env.OPENROUTER_API_KEY && { id: mastraModel('haiku'), apiKey: env.OPENROUTER_API_KEY },
  writerModel: env.OPENROUTER_API_KEY && { id: mastraModel('sonnet'), apiKey: env.OPENROUTER_API_KEY },
  // Logged by name only: a model error carries the request, which holds the person's profile.
  onAgentError: (err) => logger.error({ err: agentError(err) }, 'form-filler failed; asking the person instead'),
}));
const mastra = await mastraRoutes(ai.mastra);
// The api only sends jobs; the worker handles them.
const queue = (open.queue = await startQueue(env.DATABASE_URL, {
  role: 'sender',
  onError: (err) => logger.error({ err }, 'queue error'),
}));
const storage = env.storage && createStorage(env.storage);
// Locally the MinIO bucket has to be made; production's is made by deploy/garage-init.sh.
if (storage && env.NODE_ENV === 'development') await storage.ensureBucket();
// The extension uploads CVs straight to the bucket and reads them back for autofill, which the bucket has to allow
// (MinIO allows any site, Garage none). Set on every start, so it follows EXTENSION_IDS. A failure leaves uploads and
// attachments broken, not the api.
if (storage && env.NODE_ENV === 'production') {
  await storage
    .allowBrowserAccess(env.EXTENSION_IDS.map((id) => `chrome-extension://${id}`))
    .catch((err: unknown) =>
      logger.error({ err }, 'bucket CORS not set: CV uploads and autofill attachments from the extension will fail'),
    );
}

const google =
  env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
    ? googleAuth(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET, `${env.PUBLIC_URL}/auth/google/callback`)
    : undefined;

if (!stopping) {
  const billing: BillingDeps = {
    db: database.db,
    publicUrl: env.PUBLIC_URL,
    payfast:
      env.PAYFAST_MERCHANT_ID && env.PAYFAST_MERCHANT_KEY && env.PAYFAST_PASSPHRASE
        ? {
            merchantId: env.PAYFAST_MERCHANT_ID,
            merchantKey: env.PAYFAST_MERCHANT_KEY,
            passphrase: env.PAYFAST_PASSPHRASE,
            sandbox: env.PAYFAST_SANDBOX,
          }
        : undefined,
  };
  const server = (open.server = createApp({
    logger,
    version,
    checkDb: () => ping(database.db),
    auth: {
      db: database.db,
      publicUrl: env.PUBLIC_URL,
      jwtSecret: env.AUTH_JWT_SECRET,
      extensionIds: env.EXTENSION_IDS,
      google,
    },
    mastra,
    profiles: { db: database.db, storage, sendJob: queue.send },
    jobs: { db: database.db, sendJob: queue.send },
    autofill: { db: database.db, runs: ai.autofill, suggest: ai.suggestAnswer, guide: ai.pageGuide },
    coverLetters: storage && { db: database.db, storage, write: ai.writeCoverLetter },
    settings: { db: database.db, storage, cancelSubscription: subscriptionCanceller(billing) },
    billing,
    applications: storage && { db: database.db, storage, writeFollowUp: ai.writeFollowUp },
  }).listen(env.PORT, () => {
    logger.info({ port: env.PORT, version, publicUrl: env.PUBLIC_URL, google: !!google }, 'api listening');
  }));
  // Longer than a typical proxy idle timeout (60 s), so the proxy, not Node, closes idle connections.
  server.keepAliveTimeout = 65_000;
}
