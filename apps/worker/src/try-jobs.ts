// Tries the real pipeline on a CV, for the plan's Phase 2 test ("your own top 10 look right to you"), while there are no
// screens yet. Fetches jobs into the database in DATABASE_URL, ranks them for the CV, and prints the top 10. The person
// is a throwaway user, deleted at the end; the jobs stay, as they are shared. Not part of the build.
//   pnpm --filter @job-seeker/worker try-jobs /path/to/cv.pdf
// Add --no-fetch to rank against the jobs already there.
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { missingFields } from '@job-seeker/core';
import { createDatabase, schema } from '@job-seeker/db';
import { createEmbedder } from '@job-seeker/embeddings';
import { mastraModel } from '@job-seeker/llm';
import { Mastra } from '@mastra/core/mastra';
import { desc, eq } from 'drizzle-orm';
import { pino } from 'pino';
import { extractText } from './cv/extract';
import { BOARDS, SEARCH_TERMS } from './jobs/catalogue';
import { createMastra } from './mastra';
import { createCvParser, parseCvText } from './mastra/parse-cv';
import { embedProfile } from './profiles';

const args = process.argv.slice(2);
const file = args.find((arg) => !arg.startsWith('--'));
const { ANTHROPIC_API_KEY: anthropicKey, OPENROUTER_API_KEY: openRouterKey, DATABASE_URL: databaseUrl } = process.env;
if (!file) throw new Error('Usage: try-jobs <file> [--no-fetch]');
for (const [name, value] of Object.entries({ anthropicKey, openRouterKey, databaseUrl })) {
  if (!value) throw new Error(`Set ${name} (apps/worker/.env: ANTHROPIC_API_KEY, OPENROUTER_API_KEY, DATABASE_URL)`);
}

const { profiles, jobs, jobScores, users } = schema;
const database = createDatabase(databaseUrl!, { max: 3 });
const model = { id: mastraModel('haiku'), apiKey: anthropicKey! } as const;
const embedder = createEmbedder({ apiKey: openRouterKey! });
const {
  JSEARCH_API_KEY: jsearchKey,
  ADZUNA_APP_ID: appId,
  ADZUNA_APP_KEY: appKey,
  TAVILY_API_KEY: tavilyKey,
} = process.env;
const mastra = createMastra(databaseUrl!, undefined, {
  db: database.db,
  embedder,
  model,
  sources: {
    jsearchKey,
    adzuna: appId && appKey ? { appId, appKey } : undefined,
    boards: BOARDS,
    tavilyKey,
    terms: SEARCH_TERMS,
  },
});
const logger = pino({ level: 'silent' });
let userId: string | undefined;

try {
  if (!args.includes('--no-fetch')) {
    console.log('Fetching jobs…');
    console.log(await mastra.ingestJobs!());
  }

  const path = resolve(process.env.INIT_CWD ?? process.cwd(), file);
  const cvParser = createCvParser(model);
  // Registered so that it doesn't log failures, CV included, to the console.
  new Mastra({ agents: { cvParser }, logger: false });
  console.log('Reading the CV…');
  const { profile: data } = await parseCvText(cvParser, await extractText(basename(path), await readFile(path)));

  const [user] = await database.db
    .insert(users)
    .values({ email: `try-jobs-${crypto.randomUUID()}@example.invalid` })
    .returning();
  userId = user!.id;
  const [profile] = await database.db
    .insert(profiles)
    .values({ userId, name: 'try-jobs', isActive: true, data, missing: missingFields(data), parseStatus: 'ready' })
    .returning({ id: profiles.id });
  await embedProfile({ db: database.db, embedder, logger }, profile!.id);

  console.log('Ranking…');
  console.log(await mastra.rankJobs!(profile!.id));
  const top = await database.db
    .select({
      score: jobScores.score,
      tier: jobScores.tier,
      reasons: jobScores.reasons,
      missing: jobScores.missingKeywords,
      title: jobs.title,
      company: jobs.company,
      location: jobs.location,
      source: jobs.source,
      url: jobs.url,
    })
    .from(jobScores)
    .innerJoin(jobs, eq(jobs.id, jobScores.jobId))
    .where(eq(jobScores.profileId, profile!.id))
    .orderBy(desc(jobScores.score))
    .limit(10);
  for (const [index, job] of top.entries()) {
    console.log(
      `\n${index + 1}. ${job.score} ${job.tier}  ${job.title}, ${job.company} (${job.location}) [${job.source}]`,
    );
    for (const reason of job.reasons) console.log(`   - ${reason}`);
    if (job.missing.length) console.log(`   Missing: ${job.missing.join(', ')}`);
    console.log(`   ${job.url}`);
  }
  if (top.length === 0) console.log('\nNothing ranked: no jobs passed the filters.');
} catch (err) {
  const status = (err as { statusCode?: unknown }).statusCode;
  console.error(
    `${(err as Error).name}${status ? ` (HTTP ${String(status)})` : ''}: try again, or see the worker's logs`,
  );
  process.exitCode = 1;
} finally {
  if (userId) await database.db.delete(users).where(eq(users.id, userId));
  await mastra.close();
  await database.close();
}
