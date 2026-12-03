import { inspect } from 'node:util';
import { EMPTY_PROFILE_DATA, ParsedCv } from '@job-crawler/contracts';
import { createDatabase, type Database, schema, startQueue } from '@job-crawler/db';
import { createTestDatabase, postgresAvailable, type TestDatabase } from '@job-crawler/db/testing';
import type { Embedder } from '@job-crawler/embeddings';
import type { Storage } from '@job-crawler/storage';
import { createMockModel } from '@mastra/core/test-utils/llm-mock';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createMastra } from './mastra';
import { CvParserOutput, DAILY_AI_CALLS, flagMissing } from './mastra/parse-cv';
import { embedProfile, parseCvJob, safeError } from './profiles';
import { startWorker, type Worker } from './worker';

const available = await postgresAvailable();
const { profiles, usage, users } = schema;

// Appears in the CV and in the parsed profile, so it can be looked for wherever it must not end up.
const SECRET = 'Zzyzx-Personal-Detail';

const parsed: ParsedCv = {
  profile: {
    ...EMPTY_PROFILE_DATA,
    basics: { ...EMPTY_PROFILE_DATA.basics, fullName: `Ada ${SECRET}`, email: 'ada@example.com' },
    roles: ['Software Engineer'],
    skills: ['TypeScript'],
  },
  missing: ['basics.phone'],
};

/** What the agent says for `parsed`: empty strings, as its schema has no nulls. */
const agentOutput = JSON.parse(JSON.stringify(parsed, (_key, value: unknown) => value ?? '')) as unknown;

/** A stand-in for Claude that says what the test wants. */
function fakeModel() {
  const prompts: string[] = [];
  let failure: Error | null = null;
  const model = createMockModel({
    mockText: agentOutput as Record<string, unknown>,
    version: 'v2',
    spyGenerate: (props: unknown) => void prompts.push(JSON.stringify(props)),
    spyStream: (props: unknown) => void prompts.push(JSON.stringify(props)),
  }) as unknown as Record<'doGenerate' | 'doStream', (...args: unknown[]) => Promise<unknown>>;
  for (const method of ['doGenerate', 'doStream'] as const) {
    const real = model[method].bind(model);
    model[method] = async (...args) => {
      if (failure) {
        prompts.push('called');
        throw failure;
      }
      return real(...args);
    };
  }
  return {
    model: model as never,
    prompts,
    failWith: (err: Error | null) => void (failure = err),
  };
}

function fakeStorage(objects: Map<string, Buffer>) {
  return {
    bucket: 'test',
    presignPut: async () => 'https://bucket.test/put',
    presignGet: async () => 'https://bucket.test/get',
    get: async (key) => objects.get(key) ?? null,
    head: async () => null,
    put: async () => {},
    delete: async () => {},
    deletePrefix: async () => 0,
    ensureBucket: async () => {},
    allowBrowserAccess: async () => {},
  } satisfies Storage;
}

function fakeEmbedder(): Embedder & { texts: string[]; fail: boolean } {
  const fake = {
    model: 'fake',
    dimensions: 3072,
    texts: [] as string[],
    fail: false,
    embed: async (texts: string[]) => {
      if (fake.fail) throw new Error('OpenRouter is down');
      fake.texts.push(...texts);
      return texts.map(() => new Float32Array(3072).fill(0.1));
    },
  };
  return fake;
}

describe.skipIf(!available)('profile jobs (Postgres)', () => {
  let testDb: TestDatabase;
  let database: Database;
  let client: pg.Client;
  const objects = new Map<string, Buffer>();
  const storage = fakeStorage(objects);
  const silent = pino({ level: 'silent' });

  beforeAll(async () => {
    testDb = await createTestDatabase();
    database = createDatabase(testDb.url, { max: 3 });
    client = new pg.Client({ connectionString: testDb.url });
    await client.connect();
  });

  afterAll(async () => {
    await client?.end();
    await database?.close();
    await testDb?.drop();
  });

  beforeEach(() => objects.clear());

  /** A user with a profile holding this CV. */
  async function profileWithCv(cv: string | null, fileName = 'cv.txt') {
    const [user] = await database.db
      .insert(users)
      .values({ email: `${crypto.randomUUID()}@example.com` })
      .returning();
    const key = `cv/${user!.id}/cv`;
    if (cv !== null) objects.set(key, Buffer.from(cv));
    const [profile] = await database.db
      .insert(profiles)
      .values({
        userId: user!.id,
        name: 'Test',
        data: EMPTY_PROFILE_DATA,
        cvFilePath: key,
        cvFileName: fileName,
        parseStatus: 'pending',
      })
      .returning();
    return { userId: user!.id, profileId: profile!.id };
  }

  const load = async (id: string) => {
    const [row] = await database.db.select().from(profiles).where(eq(profiles.id, id));
    return row!;
  };

  /** Everything Mastra and pg-boss keep, as text. */
  async function storedElsewhere() {
    const { rows: tables } = await client.query<{ schema: string; name: string }>(
      `select table_schema as schema, table_name as name from information_schema.tables
       where table_schema in ('mastra', 'pgboss') and table_type = 'BASE TABLE'`,
    );
    const texts = await Promise.all(
      tables.map(async ({ schema, name }) => {
        const { rows } = await client.query(`select t::text as row from "${schema}"."${name}" t`);
        return rows.map((r: { row: string }) => r.row).join('\n');
      }),
    );
    return texts.join('\n');
  }

  describe('through the queue', () => {
    let worker: Worker;
    const fake = fakeModel();
    const embedder = fakeEmbedder();

    beforeAll(async () => {
      worker = await startWorker({ databaseUrl: testDb.url, logger: silent, storage, model: fake.model, embedder });
    });
    afterAll(() => worker?.stop(5_000));

    it('reads an uploaded CV into the profile, flags what is missing, and embeds it', async () => {
      const { userId, profileId } = await profileWithCv(`Ada ${SECRET}\nada@example.com\nEngineer`);
      const sender = await startQueue(testDb.url, { role: 'sender', onError: () => {} });
      try {
        await sender.send('cv.parse', { profileId });
        await vi.waitFor(async () => expect((await load(profileId)).parseStatus).toBe('ready'), {
          timeout: 20_000,
          interval: 200,
        });
      } finally {
        await sender.stop(1_000);
      }

      const row = await load(profileId);
      expect(row.data).toEqual(parsed.profile);
      expect(row.parseError).toBeNull();
      expect(row.missing).toContain('basics.phone');
      expect(row.missing).toContain('preferences.expectedSalary');
      expect(row.missing).not.toContain('basics.fullName');

      // The CV went to the model, inside its block.
      expect(fake.prompts.join()).toContain('<cv>');
      expect(fake.prompts.join()).toContain(SECRET);

      await vi.waitFor(async () => expect((await load(profileId)).embedding).toHaveLength(3072));
      // Skills and roles went to the embedder; name and email didn't.
      expect(embedder.texts.join()).toContain('TypeScript');
      expect(embedder.texts.join()).not.toContain(SECRET);
      expect(embedder.texts.join()).not.toContain('ada@example.com');

      const [count] = await database.db.select().from(usage).where(eq(usage.userId, userId));
      expect(count?.aiCalls).toBe(1);

      // "Delete my data" can't reach Mastra's and pg-boss's tables, so nothing personal may be there.
      expect(await storedElsewhere()).not.toContain(SECRET);
    });

    it('keeps the parse when the embedding fails, and leaves a job to try again', async () => {
      const { profileId } = await profileWithCv('Ada');
      embedder.fail = true;
      const sender = await startQueue(testDb.url, { role: 'sender', onError: () => {} });
      try {
        await sender.send('cv.parse', { profileId });
        await vi.waitFor(async () => expect((await load(profileId)).parseStatus).toBe('ready'), {
          timeout: 20_000,
          interval: 200,
        });
      } finally {
        embedder.fail = false;
        await sender.stop(1_000);
      }
      expect((await load(profileId)).data).toEqual(parsed.profile);
      await vi.waitFor(async () => {
        const { rows } = await client.query(
          `select 1 from pgboss.job where name = 'profile.embed' and data->>'profileId' = $1`,
          [profileId],
        );
        expect(rows).toHaveLength(1);
      });
    });
  });

  describe('directly', () => {
    const LAST = { lastAttempt: true };
    const NOT_LAST = { lastAttempt: false };

    function setup({ dailyAiCalls }: { dailyAiCalls?: number } = {}) {
      const fake = fakeModel();
      const embedder = fakeEmbedder();
      const embedded: string[] = [];
      const mastra = createMastra(testDb.url, {
        db: database.db,
        storage,
        model: fake.model,
        dailyAiCalls,
        embed: async (id) => {
          embedded.push(id);
          await embedProfile({ db: database.db, embedder, logger: silent }, id);
        },
      });
      return { fake, embedder, embedded, mastra };
    }

    it('fails with a message the person can act on, without calling the model or retrying', async () => {
      const { fake, mastra } = setup();
      const { profileId } = await profileWithCv('not a real pdf', 'cv.pdf');
      await parseCvJob({ db: database.db, logger: silent, parseCv: mastra.parseCv }, profileId, NOT_LAST);
      const row = await load(profileId);
      expect(row.parseStatus).toBe('failed');
      expect(row.parseError).toMatch(/Couldn't read/);
      expect(fake.prompts).toEqual([]);
      await mastra.close();
    });

    it('says so when the upload is gone', async () => {
      const { mastra } = setup();
      const { profileId } = await profileWithCv(null);
      await parseCvJob({ db: database.db, logger: silent, parseCv: mastra.parseCv }, profileId, NOT_LAST);
      expect((await load(profileId)).parseError).toMatch(/did not arrive/);
      await mastra.close();
    });

    it('stops at the daily cap, before the model runs', async () => {
      const { fake, mastra } = setup();
      const { userId, profileId } = await profileWithCv('Ada');
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' });
      await database.db.insert(usage).values({ userId, day: today, aiCalls: DAILY_AI_CALLS });
      await parseCvJob({ db: database.db, logger: silent, parseCv: mastra.parseCv }, profileId, NOT_LAST);
      const row = await load(profileId);
      expect(row.parseStatus).toBe('failed');
      expect(row.parseError).toMatch(/today's limit/);
      expect(fake.prompts).toEqual([]);
      await mastra.close();
    });

    it('counts calls up to the cap and no further, even in parallel', async () => {
      const { mastra } = setup({ dailyAiCalls: 2 });
      const { userId, profileId } = await profileWithCv('Ada');
      await Promise.all(
        Array.from({ length: 4 }, () =>
          parseCvJob({ db: database.db, logger: silent, parseCv: mastra.parseCv }, profileId, NOT_LAST),
        ),
      );
      const [count] = await database.db.select().from(usage).where(eq(usage.userId, userId));
      expect(count?.aiCalls).toBe(2);
      await mastra.close();
    });

    it('keeps the CV out of what it logs and throws when the model fails, as client errors carry the request', async () => {
      const { fake, mastra } = setup();
      const { profileId } = await profileWithCv(`Ada ${SECRET}`);
      fake.failWith(
        Object.assign(new Error(`bad request for ${SECRET}`), {
          name: 'AI_APICallError',
          statusCode: 400,
          requestBodyValues: { messages: [SECRET] },
          responseBody: SECRET,
        }),
      );
      const lines: string[] = [];
      const logger = pino({ level: 'trace' }, { write: (line: string) => void lines.push(line) });
      // In full, with no depth limit: a logged object must not hide the CV a level down and pass by luck.
      const consoleOut = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
        vi.spyOn(console, m).mockImplementation((...args) => void lines.push(inspect(args, { depth: null }))),
      );

      const thrown = await parseCvJob({ db: database.db, logger, parseCv: mastra.parseCv }, profileId, NOT_LAST).then(
        () => null,
        (err: Error) => err,
      );
      for (const spy of consoleOut) spy.mockRestore();

      expect(fake.prompts.length).toBeGreaterThan(0);
      expect(thrown).toBeInstanceOf(Error);
      expect(JSON.stringify({ ...thrown, message: thrown!.message, stack: thrown!.stack })).not.toContain(SECRET);
      expect(lines.join('\n')).not.toContain(SECRET);
      expect(await storedElsewhere()).not.toContain(SECRET);
      await mastra.close();
    });

    it('leaves the profile to the next try, then says so on the last', async () => {
      const { fake, mastra } = setup();
      const { profileId } = await profileWithCv('Ada');
      fake.failWith(new Error('overloaded'));
      const deps = { db: database.db, logger: silent, parseCv: mastra.parseCv };
      await expect(parseCvJob(deps, profileId, NOT_LAST)).rejects.toThrow(/cv.parse failed/);
      expect((await load(profileId)).parseStatus).toBe('parsing');
      await expect(parseCvJob(deps, profileId, LAST)).rejects.toThrow(/cv.parse failed/);
      const row = await load(profileId);
      expect(row.parseStatus).toBe('failed');
      expect(row.parseError).toMatch(/try again/);
      // The profile is as it was: a failed parse loses nothing.
      expect(row.data).toEqual(EMPTY_PROFILE_DATA);
      await mastra.close();
    });

    it('says so when the server has no model or bucket', async () => {
      const { profileId } = await profileWithCv('Ada');
      await parseCvJob({ db: database.db, logger: silent, parseCv: null }, profileId, NOT_LAST);
      expect((await load(profileId)).parseError).toMatch(/not set up/);
    });

    it('ignores a profile deleted while queued', async () => {
      await expect(
        parseCvJob({ db: database.db, logger: silent, parseCv: null }, crypto.randomUUID(), NOT_LAST),
      ).resolves.toBeUndefined();
    });

    it('stores nothing about the run', async () => {
      const { mastra } = setup();
      const { profileId } = await profileWithCv(`Ada ${SECRET}`);
      await parseCvJob({ db: database.db, logger: silent, parseCv: mastra.parseCv }, profileId, NOT_LAST);
      expect((await load(profileId)).parseStatus).toBe('ready');
      expect(await storedElsewhere()).not.toContain(SECRET);
      await mastra.close();
    });
  });

  describe('embedProfile', () => {
    it('throws when the provider fails, so the job retries', async () => {
      const { profileId } = await profileWithCv(null);
      await database.db.update(profiles).set({ data: parsed.profile }).where(eq(profiles.id, profileId));
      const embedder = fakeEmbedder();
      embedder.fail = true;
      await expect(embedProfile({ db: database.db, embedder, logger: silent }, profileId)).rejects.toThrow(/down/);
    });

    it('has nothing to embed on an empty profile', async () => {
      const { profileId } = await profileWithCv(null);
      const embedder = fakeEmbedder();
      await embedProfile({ db: database.db, embedder, logger: silent }, profileId);
      expect(embedder.texts).toEqual([]);
      expect((await load(profileId)).embedding).toBeNull();
    });

    it('does not store a vector for data saved over in the meantime', async () => {
      const { profileId } = await profileWithCv(null);
      await database.db.update(profiles).set({ data: parsed.profile }).where(eq(profiles.id, profileId));
      const embedder = fakeEmbedder();
      const embed = embedder.embed;
      embedder.embed = async (texts) => {
        const newer = { ...parsed.profile, skills: ['Something newer'] };
        await database.db.update(profiles).set({ data: newer, embedding: null }).where(eq(profiles.id, profileId));
        return embed(texts);
      };
      await embedProfile({ db: database.db, embedder, logger: silent }, profileId);
      expect((await load(profileId)).embedding).toBeNull();
    });

    it('does nothing without a key', async () => {
      const { profileId } = await profileWithCv(null);
      await expect(embedProfile({ db: database.db, logger: silent }, profileId)).resolves.toBeUndefined();
    });
  });
});

describe('CvParserOutput', () => {
  // Claude answers 400 above this many nullable or union fields; found on a real call, a stand-in model won't notice.
  it('stays within what Claude accepts as a schema', () => {
    const unions = (schema: z.ZodType) =>
      (JSON.stringify(z.toJSONSchema(schema)).match(/"anyOf"|"oneOf"|"type":\[/g) ?? []).length;
    expect(unions(CvParserOutput)).toBeLessThanOrEqual(16);
    // The count does see them: the stored shape, with its nulls, is over the limit.
    expect(unions(ParsedCv)).toBeGreaterThan(16);
  });
});

describe('flagMissing', () => {
  it('joins what is empty with what the agent flagged, in one order and without repeats', () => {
    const flags = flagMissing(parsed);
    expect(flags.slice(0, 2)).toEqual(['basics.phone', 'basics.location']);
    expect(new Set(flags).size).toBe(flags.length);
    expect(flags).not.toContain('skills');
  });
});

describe('safeError', () => {
  it('names the failure without its content', () => {
    const err = Object.assign(new Error(SECRET), { name: 'AI_APICallError', statusCode: 429, text: SECRET });
    expect(safeError(err).message).toBe('cv.parse failed: AI_APICallError (HTTP 429)');
    expect(JSON.stringify(safeError(err))).not.toContain(SECRET);
  });
});
