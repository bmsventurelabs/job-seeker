import { createServer, type Server } from 'node:http';
import { createEmbedder } from '@job-crawler/embeddings';
import { mastraModel } from '@job-crawler/llm';
import { flushSentry, sentryLogHooks, startSentry } from '@job-crawler/observability';
import { createStorage } from '@job-crawler/storage';
import { pino } from 'pino';
import { loadEnv } from './env';
import { BOARDS, SEARCH_TERMS } from './jobs/catalogue';
import { startWorker, type Worker } from './worker';

const env = loadEnv();
const version = env.GIT_COMMIT_SHA?.slice(0, 7) ?? 'dev';
startSentry({ dsn: env.SENTRY_DSN, service: 'worker', release: version, environment: env.APP_ENV });
const logger = pino({ level: env.LOG_LEVEL, ...sentryLogHooks() });

// Set once started; shutdown stops it if it got that far.
const running: { worker?: Worker; health?: Server } = {};

// Docker sends SIGTERM on redeploy: stop taking jobs, let running ones finish, then exit.
// Handlers go before startup so a SIGTERM while connecting still shuts down cleanly (the Dockerfile's
// tini forwards it). deploy/compose.yml gives 30 s (stop_grace_period) before SIGKILL.
let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'shutting down');
  try {
    running.health?.close();
    await running.worker?.stop(25_000);
    await flushSentry();
    process.exit(0);
  } catch (err) {
    logger.error({ err }, 'shutdown failed');
    process.exit(1);
  }
}
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

const worker = (running.worker = await startWorker({
  databaseUrl: env.DATABASE_URL,
  logger,
  storage: env.storage && createStorage(env.storage),
  model: env.OPENROUTER_API_KEY && { id: mastraModel('haiku'), apiKey: env.OPENROUTER_API_KEY },
  embedder: env.OPENROUTER_API_KEY ? createEmbedder({ apiKey: env.OPENROUTER_API_KEY }) : undefined,
  jobSources: {
    jsearchKey: env.JSEARCH_API_KEY,
    adzuna:
      env.ADZUNA_APP_ID && env.ADZUNA_APP_KEY ? { appId: env.ADZUNA_APP_ID, appKey: env.ADZUNA_APP_KEY } : undefined,
    boards: BOARDS,
    tavilyKey: env.TAVILY_API_KEY,
    terms: SEARCH_TERMS,
  },
}));
if (stopping) await worker.stop(5_000);
else logger.info({ version }, 'worker started');

// The health check (compose.yml sets PORT): 200 while the worker reaches its database.
if (env.PORT && !stopping) {
  running.health = createServer((req, res) => {
    if (req.url !== '/healthz') {
      res.writeHead(404).end();
      return;
    }
    void worker.healthy().then((ok) => {
      res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' }).end(JSON.stringify({ ok, version }));
    });
  }).listen(env.PORT);
}
