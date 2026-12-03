import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  Application,
  ApplicationList,
  CoverLetter,
  EMPTY_PROFILE_DATA,
  ErrorResponse,
  FollowUpEmail,
} from '@job-crawler/contracts';
import { createDatabase, type Database, ping, schema } from '@job-crawler/db';
import { createTestDatabase, postgresAvailable, type TestDatabase } from '@job-crawler/db/testing';
import type { Storage } from '@job-crawler/storage';
import { createMockModel } from '@mastra/core/test-utils/llm-mock';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { CONSENTED } from '../test-consent';
import { AccessTokens } from '../auth/tokens';
import { createMastra } from '../mastra';

const available = await postgresAvailable();
const SECRET = 'x'.repeat(32);
const PUBLIC_URL = 'http://api.test';
const CAP = 2;
// 23:30 on 8 November in South Africa: still the 8th there, though nearly the 9th.
const NOW = new Date('2026-11-08T21:30:00Z');
const { jobs, profiles, users } = schema;

const EMAIL = 'Subject: Following up\n\nDear Hiring Manager,\n\nStill keen.\n\nKind regards,';

/** A stand-in for Claude: writes what the test sets, and records what it was asked. */
function fakeModel() {
  const state = { text: EMAIL, prompts: [] as string[] };
  const base = createMockModel({ mockText: '', version: 'v2' }) as unknown as Record<
    'doGenerate' | 'doStream',
    (...args: unknown[]) => Promise<unknown>
  >;
  for (const method of ['doGenerate', 'doStream'] as const) {
    base[method] = async (...args) => {
      state.prompts.push(JSON.stringify(args));
      const now = createMockModel({ mockText: state.text, version: 'v2' }) as unknown as typeof base;
      return now[method](...args);
    };
  }
  return { model: base as never, state };
}

describe.skipIf(!available)('applications (Postgres)', () => {
  let testDb: TestDatabase;
  let database: Database;
  let ai: ReturnType<typeof createMastra>;
  let server: Server;
  let base: string;
  const fake = fakeModel();
  const objects = new Map<string, string>();

  const storage = {
    bucket: 'test',
    presignPut: async () => 'https://bucket.test/put',
    presignGet: async () => 'https://bucket.test/get',
    get: async (key) => (objects.has(key) ? Buffer.from(objects.get(key)!) : null),
    head: async () => null,
    put: async (key, body) => void objects.set(key, String(body)),
    delete: async (key) => void objects.delete(key),
    deletePrefix: async (prefix) => {
      let count = 0;
      for (const key of [...objects.keys()].filter((k) => k.startsWith(prefix))) {
        objects.delete(key);
        count++;
      }
      return count;
    },
    ensureBucket: async () => {},
    allowBrowserAccess: async () => {},
  } satisfies Storage;

  function appWith(write: boolean) {
    return createApp({
      logger: pino({ level: 'silent' }),
      version: 'test',
      checkDb: () => ping(database.db),
      auth: { db: database.db, publicUrl: PUBLIC_URL, jwtSecret: SECRET, extensionIds: ['a'.repeat(32)] },
      profiles: { db: database.db, storage, sendJob: async () => null },
      coverLetters: { db: database.db, storage },
      applications: {
        db: database.db,
        storage,
        writeFollowUp: write ? ai.writeFollowUp : undefined,
        now: () => NOW,
      },
    });
  }

  beforeAll(async () => {
    testDb = await createTestDatabase();
    database = createDatabase(testDb.url, { max: 3 });
    ai = createMastra(testDb.url, { db: database.db, writerModel: fake.model, dailyAiCalls: CAP });
    await new Promise<void>((resolve) => (server = appWith(true).listen(0, () => resolve())));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server?.close(resolve));
    await ai?.close();
    await database?.close();
    await testDb?.drop();
  });

  beforeEach(() => {
    fake.state.text = EMAIL;
    fake.state.prompts.length = 0;
  });

  async function newJob() {
    const [job] = await database.db
      .insert(jobs)
      .values({
        source: 'greenhouse',
        externalId: crypto.randomUUID(),
        url: 'https://example.com/job',
        applyUrl: 'https://example.com/apply',
        title: 'Financial Accountant',
        company: 'Kitebird Labs',
        location: 'Durban',
        remote: false,
        description: 'Own the month-end close.',
        dedupeKey: crypto.randomUUID(),
      })
      .returning();
    return job!.id;
  }

  async function signIn(url = base) {
    const [user] = await database.db
      .insert(users)
      .values({ email: `${crypto.randomUUID()}@example.com`, ...CONSENTED })
      .returning();
    const [profile] = await database.db
      .insert(profiles)
      .values({
        userId: user!.id,
        name: 'Finance',
        isActive: true,
        data: {
          ...EMPTY_PROFILE_DATA,
          basics: {
            ...EMPTY_PROFILE_DATA.basics,
            fullName: 'Thandi Nkosi',
            email: 'thandi@example.com',
            phone: '+27 82 555 0101',
          },
          skills: ['IFRS'],
        },
      })
      .returning();
    const token = await new AccessTokens(SECRET, PUBLIC_URL).sign({ userId: user!.id, sessionId: crypto.randomUUID() });
    const call = (method: string, path: string, body?: unknown) =>
      fetch(`${url}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    return { userId: user!.id, profileId: profile!.id, call };
  }

  it('adds the job applied for, with its cover letter and a follow-up a week out, once', async () => {
    const { userId, profileId, call } = await signIn();
    const jobId = await newJob();
    objects.set(`cover/${userId}/${profileId}/${jobId}.txt`, 'Dear Hiring Manager, …');

    const res = await call('POST', '/applications', { jobId, profileId });
    expect(res.status).toBe(201);
    const made = Application.parse(await res.json());
    expect(made).toMatchObject({
      jobId,
      profileId,
      title: 'Financial Accountant',
      company: 'Kitebird Labs',
      url: 'https://example.com/job',
      status: 'applied',
      appliedAt: '2026-11-08',
      followUpOn: '2026-11-15',
      notes: '',
      hasCoverLetter: true,
    });
    expect(objects.get(`applications/${userId}/${made.id}.txt`)).toBe('Dear Hiring Manager, …');

    // Pressed again: the same application.
    const again = await call('POST', '/applications', { jobId, profileId });
    expect(again.status).toBe(200);
    expect(Application.parse(await again.json()).id).toBe(made.id);

    const letter = await call('GET', `/applications/${made.id}/cover-letter`);
    expect(CoverLetter.parse(await letter.json()).text).toBe('Dear Hiring Manager, …');
    const list = ApplicationList.parse(await (await call('GET', '/applications')).json());
    expect(list.applications.map((a) => a.id)).toEqual([made.id]);
  });

  it('adds one by hand, and lists the newest application first', async () => {
    const { call } = await signIn();
    const older = await call('POST', '/applications', {
      title: 'Bookkeeper',
      company: 'Protea Foods',
      appliedAt: '2026-10-20',
      status: 'interview',
    });
    expect(Application.parse(await older.json())).toMatchObject({
      jobId: null,
      url: null,
      status: 'interview',
      followUpOn: null,
      hasCoverLetter: false,
    });
    const newer = Application.parse(
      await (
        await call('POST', '/applications', {
          title: 'Payroll Clerk',
          company: 'Bluegum',
          url: 'https://bluegum.example/jobs/1',
        })
      ).json(),
    );
    expect(newer).toMatchObject({ appliedAt: '2026-11-08', followUpOn: '2026-11-15', status: 'applied' });

    const list = ApplicationList.parse(await (await call('GET', '/applications')).json());
    expect(list.applications.map((a) => a.title)).toEqual(['Payroll Clerk', 'Bookkeeper']);

    for (const body of [
      { title: ' ', company: 'X' },
      { title: 'X', company: 'Y', url: 'javascript:alert(1)' },
    ]) {
      expect((await call('POST', '/applications', body)).status).toBe(400);
    }
  });

  it('takes the person’s edits, and deletes an application with its letter', async () => {
    const { userId, profileId, call } = await signIn();
    const jobId = await newJob();
    objects.set(`cover/${userId}/${profileId}/${jobId}.txt`, 'A letter');
    const made = Application.parse(await (await call('POST', '/applications', { jobId, profileId })).json());

    const res = await call('PATCH', `/applications/${made.id}`, {
      status: 'interview',
      followUpOn: null,
      notes: 'Interview with Ms Dlamini on Monday.',
    });
    expect(Application.parse(await res.json())).toMatchObject({
      status: 'interview',
      followUpOn: null,
      notes: 'Interview with Ms Dlamini on Monday.',
    });
    expect((await call('PATCH', `/applications/${made.id}`, { status: 'hired' })).status).toBe(400);

    expect((await call('DELETE', `/applications/${made.id}`)).status).toBe(204);
    expect(objects.has(`applications/${userId}/${made.id}.txt`)).toBe(false);
    expect(ApplicationList.parse(await (await call('GET', '/applications')).json()).applications).toEqual([]);
  });

  it('keeps applications to their owner', async () => {
    const owner = await signIn();
    const other = await signIn();
    const jobId = await newJob();
    const made = Application.parse(
      await (await owner.call('POST', '/applications', { jobId, profileId: owner.profileId })).json(),
    );
    for (const [method, path] of [
      ['PATCH', `/applications/${made.id}`],
      ['DELETE', `/applications/${made.id}`],
      ['GET', `/applications/${made.id}/cover-letter`],
      ['POST', `/applications/${made.id}/follow-up-email`],
      ['PATCH', '/applications/not-an-id'],
    ] as const) {
      expect((await other.call(method, path, method === 'GET' ? undefined : { notes: 'x' })).status).toBe(404);
    }
    // Nor can one be added with someone else's profile.
    expect((await other.call('POST', '/applications', { jobId, profileId: owner.profileId })).status).toBe(404);
    expect(ApplicationList.parse(await (await other.call('GET', '/applications')).json()).applications).toEqual([]);
    expect(fake.state.prompts).toHaveLength(0);
  });

  it('keeps an application when its profile is deleted', async () => {
    const { userId, profileId, call } = await signIn();
    const jobId = await newJob();
    objects.set(`cover/${userId}/${profileId}/${jobId}.txt`, 'A letter');
    const made = Application.parse(await (await call('POST', '/applications', { jobId, profileId })).json());
    expect((await call('DELETE', `/profiles/${profileId}`)).status).toBe(204);
    const [kept] = ApplicationList.parse(await (await call('GET', '/applications')).json()).applications;
    expect(kept).toMatchObject({ id: made.id, profileId: null, hasCoverLetter: true });
  });

  it('drafts a follow-up email, signed, without the contact details, within the daily allowance', async () => {
    const { call } = await signIn();
    const made = Application.parse(
      await (
        await call('POST', '/applications', {
          title: 'Bookkeeper',
          company: 'Protea Foods',
          appliedAt: '2026-10-30',
          notes: 'Recruiter: Ms Dlamini',
        })
      ).json(),
    );
    const res = await call('POST', `/applications/${made.id}/follow-up-email`);
    expect(res.status).toBe(200);
    expect(FollowUpEmail.parse(await res.json()).text).toBe(`${EMAIL}\nThandi Nkosi`);

    const [prompt] = fake.state.prompts;
    expect(prompt).toContain('Bookkeeper at Protea Foods');
    expect(prompt).toContain('Applied on 2026-10-30');
    expect(prompt).toContain('Recruiter: Ms Dlamini');
    expect(prompt).not.toContain('Thandi');
    expect(prompt).not.toContain('thandi@example.com');

    await call('POST', `/applications/${made.id}/follow-up-email`);
    const capped = await call('POST', `/applications/${made.id}/follow-up-email`);
    expect(capped.status).toBe(429);
    expect(ErrorResponse.parse(await capped.json()).error.code).toBe('rate_limited');
  });

  it('answers 503 for a follow-up email when no model is set up', async () => {
    const other = appWith(false);
    let without: Server;
    await new Promise<void>((resolve) => (without = other.listen(0, () => resolve())));
    try {
      const { call } = await signIn(`http://127.0.0.1:${(without!.address() as AddressInfo).port}`);
      const made = Application.parse(
        await (await call('POST', '/applications', { title: 'Clerk', company: 'Acme' })).json(),
      );
      expect((await call('POST', `/applications/${made.id}/follow-up-email`)).status).toBe(503);
    } finally {
      await new Promise((resolve) => without!.close(resolve));
    }
  });
});
