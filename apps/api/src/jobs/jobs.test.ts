import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { EMPTY_PROFILE_DATA, ErrorResponse, JobDetail, JobList } from '@job-crawler/contracts';
import { createDatabase, type Database, ping, schema } from '@job-crawler/db';
import { createTestDatabase, postgresAvailable, type TestDatabase } from '@job-crawler/db/testing';
import { eq } from 'drizzle-orm';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { CONSENTED } from '../test-consent';
import { AccessTokens } from '../auth/tokens';

const available = await postgresAvailable();
const SECRET = 'x'.repeat(32);
const PUBLIC_URL = 'http://api.test';
const { applications, jobFeedback, jobs, jobScores, profiles, users } = schema;

describe.skipIf(!available)('jobs routes (Postgres)', () => {
  let testDb: TestDatabase;
  let database: Database;
  let server: Server;
  let base: string;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    database = createDatabase(testDb.url, { max: 3 });
    const app = createApp({
      logger: pino({ level: 'silent' }),
      version: 'test',
      checkDb: () => ping(database.db),
      auth: { db: database.db, publicUrl: PUBLIC_URL, jwtSecret: SECRET, extensionIds: ['a'.repeat(32)] },
      jobs: { db: database.db },
    });
    await new Promise<void>((resolve) => (server = app.listen(0, () => resolve())));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server?.close(resolve));
    await database?.close();
    await testDb?.drop();
  });

  /** A signed-in user with a profile. */
  async function signIn() {
    const [user] = await database.db
      .insert(users)
      .values({ email: `${crypto.randomUUID()}@example.com`, ...CONSENTED })
      .returning();
    const [profile] = await database.db
      .insert(profiles)
      .values({ userId: user!.id, name: 'Test', data: EMPTY_PROFILE_DATA })
      .returning();
    const token = await new AccessTokens(SECRET, PUBLIC_URL).sign({
      userId: user!.id,
      sessionId: crypto.randomUUID(),
    });
    const call = (method: string, path: string, body?: unknown) =>
      fetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    return { userId: user!.id, profileId: profile!.id, call };
  }

  async function addJob(over: { title?: string; lastSeenAt?: Date; description?: string } = {}) {
    const externalId = crypto.randomUUID();
    const [job] = await database.db
      .insert(jobs)
      .values({
        source: 'greenhouse',
        externalId,
        url: 'https://example.com/job',
        applyUrl: 'https://example.com/job/apply',
        title: over.title ?? 'Accountant',
        company: 'Acme',
        location: 'Cape Town',
        remote: false,
        description: over.description ?? 'Keep the books',
        postedAt: null,
        lastSeenAt: over.lastSeenAt ?? new Date(),
        dedupeKey: externalId,
      })
      .returning();
    return job!.id;
  }

  async function addScore(profileId: string, jobId: string, score: number) {
    await database.db.insert(jobScores).values({
      profileId,
      jobId,
      baseScore: score,
      score,
      tier: score >= 70 ? 'High' : score >= 45 ? 'Medium' : 'Low',
      reasons: ['Main reason', 'Second reason'],
      missingKeywords: ['IFRS'],
      profileHash: 'h',
    });
  }

  const listOf = async (call: Awaited<ReturnType<typeof signIn>>['call'], profileId: string, query = '') => {
    const res = await call('GET', `/profiles/${profileId}/jobs${query}`);
    expect(res.status).toBe(200);
    return JobList.parse(await res.json());
  };

  it('needs sign-in', async () => {
    const { profileId } = await signIn();
    expect((await fetch(`${base}/profiles/${profileId}/jobs`)).status).toBe(401);
  });

  it('lists a profile’s scored jobs, best first, with the main reason and no ad text', async () => {
    const { profileId, call } = await signIn();
    const low = await addJob({ title: 'Low' });
    const high = await addJob({ title: 'High', description: 'Long ad text' });
    await addJob({ title: 'Never scored' });
    await addScore(profileId, low, 30);
    await addScore(profileId, high, 85);

    const list = await listOf(call, profileId);
    expect(list.jobs.map((job) => job.id)).toEqual([high, low]);
    expect(list.jobs[0]).toMatchObject({ score: 85, tier: 'High', reason: 'Main reason', saved: false });
    expect(list.jobs[0]).not.toHaveProperty('description');
    expect(list.counts).toEqual({ all: 2, high: 1, saved: 0 });
  });

  it('filters and pages', async () => {
    const { profileId, call } = await signIn();
    const [a, b, c] = [await addJob(), await addJob(), await addJob()];
    await addScore(profileId, a, 90);
    await addScore(profileId, b, 75);
    await addScore(profileId, c, 50);
    await call('PUT', `/profiles/${profileId}/jobs/${c}/feedback`, { action: 'saved' });

    expect((await listOf(call, profileId, '?filter=high')).jobs.map((job) => job.id)).toEqual([a, b]);
    const saved = await listOf(call, profileId, '?filter=saved');
    expect(saved.jobs.map((job) => job.id)).toEqual([c]);
    expect(saved.jobs[0]!.saved).toBe(true);
    expect(saved.counts).toEqual({ all: 3, high: 2, saved: 1 });
    expect((await listOf(call, profileId, '?limit=1&offset=1')).jobs.map((job) => job.id)).toEqual([b]);
    expect((await call('GET', `/profiles/${profileId}/jobs?filter=nope`)).status).toBe(400);
  });

  it('hides not-for-me at once, and jobs that have closed unless saved', async () => {
    const { profileId, call } = await signIn();
    const rejected = await addJob();
    const closed = await addJob({ lastSeenAt: new Date(Date.now() - 20 * 86_400_000) });
    const closedSaved = await addJob({ lastSeenAt: new Date(Date.now() - 20 * 86_400_000) });
    const open = await addJob();
    for (const id of [rejected, closed, closedSaved, open]) await addScore(profileId, id, 60);
    await call('PUT', `/profiles/${profileId}/jobs/${rejected}/feedback`, { action: 'not_for_me' });
    await call('PUT', `/profiles/${profileId}/jobs/${closedSaved}/feedback`, { action: 'saved' });

    const list = await listOf(call, profileId);
    expect(list.jobs.map((job) => job.id).sort()).toEqual([closedSaved, open].sort());
    expect(list.counts.all).toBe(2);
  });

  it('moves a job applied for to the tracker, and says so on the job', async () => {
    const me = await signIn();
    const someoneElse = await signIn();
    const applied = await addJob();
    const appliedSaved = await addJob();
    const open = await addJob();
    for (const id of [applied, appliedSaved, open]) {
      await addScore(me.profileId, id, 80);
      await addScore(someoneElse.profileId, id, 80);
    }
    await me.call('PUT', `/profiles/${me.profileId}/jobs/${appliedSaved}/feedback`, { action: 'saved' });
    for (const jobId of [applied, appliedSaved]) {
      await database.db
        .insert(applications)
        .values({ userId: me.userId, jobId, title: 'Bookkeeper', company: 'Bluegum', appliedAt: '2026-12-04' });
    }

    const list = await listOf(me.call, me.profileId);
    expect(list.jobs.map((job) => job.id)).toEqual([open]);
    expect(list.counts).toEqual({ all: 1, high: 1, saved: 0 });
    const detail = await me.call('GET', `/profiles/${me.profileId}/jobs/${applied}`);
    expect(JobDetail.parse(await detail.json()).appliedOn).toBe('2026-12-04');
    const fresh = await me.call('GET', `/profiles/${me.profileId}/jobs/${open}`);
    expect(JobDetail.parse(await fresh.json()).appliedOn).toBeNull();

    // Someone else applying changes nothing for anyone else.
    expect((await listOf(someoneElse.call, someoneElse.profileId)).counts.all).toBe(3);
    const theirs = await someoneElse.call('GET', `/profiles/${someoneElse.profileId}/jobs/${applied}`);
    expect(JobDetail.parse(await theirs.json()).appliedOn).toBeNull();
  });

  it('shows a job in full, with its score and feedback', async () => {
    const { profileId, call } = await signIn();
    const id = await addJob({ description: 'The whole ad' });
    await addScore(profileId, id, 72);
    await call('PUT', `/profiles/${profileId}/jobs/${id}/feedback`, { action: 'saved' });

    const res = await call('GET', `/profiles/${profileId}/jobs/${id}`);
    expect(res.status).toBe(200);
    expect(JobDetail.parse(await res.json())).toMatchObject({
      id,
      applyUrl: 'https://example.com/job/apply',
      description: 'The whole ad',
      score: 72,
      tier: 'High',
      reasons: ['Main reason', 'Second reason'],
      missingKeywords: ['IFRS'],
      feedback: 'saved',
    });
  });

  it('shows a job this profile has no score on, without one', async () => {
    const { profileId, call } = await signIn();
    const id = await addJob();
    const res = await call('GET', `/profiles/${profileId}/jobs/${id}`);
    expect(JobDetail.parse(await res.json())).toMatchObject({
      score: null,
      tier: null,
      reasons: [],
      missingKeywords: [],
      feedback: null,
    });
  });

  it('changes and takes back feedback', async () => {
    const { profileId, call } = await signIn();
    const id = await addJob();
    const stored = () => database.db.select().from(jobFeedback).where(eq(jobFeedback.profileId, profileId));

    expect((await call('PUT', `/profiles/${profileId}/jobs/${id}/feedback`, { action: 'saved' })).status).toBe(204);
    await call('PUT', `/profiles/${profileId}/jobs/${id}/feedback`, { action: 'not_for_me' });
    expect(await stored()).toMatchObject([{ jobId: id, action: 'not_for_me' }]);

    expect((await call('DELETE', `/profiles/${profileId}/jobs/${id}/feedback`)).status).toBe(204);
    expect(await stored()).toEqual([]);
  });

  it('refuses bad feedback, and a job or id that does not exist', async () => {
    const { profileId, call } = await signIn();
    const id = await addJob();
    expect((await call('PUT', `/profiles/${profileId}/jobs/${id}/feedback`, { action: 'love' })).status).toBe(400);
    const nobody = crypto.randomUUID();
    const res = await call('PUT', `/profiles/${profileId}/jobs/${nobody}/feedback`, { action: 'saved' });
    expect(res.status).toBe(404);
    expect(ErrorResponse.parse(await res.json()).error.code).toBe('not_found');
    expect((await call('GET', `/profiles/${profileId}/jobs/${nobody}`)).status).toBe(404);
    expect((await call('GET', `/profiles/${profileId}/jobs/not-an-id`)).status).toBe(404);
    expect((await call('GET', `/profiles/not-an-id/jobs`)).status).toBe(404);
  });

  describe('ownership', () => {
    it('hides everything about another user’s profile, as if it did not exist', async () => {
      const owner = await signIn();
      const stranger = await signIn();
      const id = await addJob();
      await addScore(owner.profileId, id, 80);
      await owner.call('PUT', `/profiles/${owner.profileId}/jobs/${id}/feedback`, { action: 'saved' });
      const path = `/profiles/${owner.profileId}/jobs`;

      for (const [method, url, body] of [
        ['GET', path],
        ['GET', `${path}/${id}`],
        ['PUT', `${path}/${id}/feedback`, { action: 'not_for_me' }],
        ['DELETE', `${path}/${id}/feedback`],
      ] as const) {
        const res = await stranger.call(method, url, body);
        expect(res.status, `${method} ${url}`).toBe(404);
        expect(ErrorResponse.parse(await res.json()).error.message).toBe('No such profile');
      }
      // And nothing changed.
      const [row] = await database.db.select().from(jobFeedback).where(eq(jobFeedback.profileId, owner.profileId));
      expect(row?.action).toBe('saved');
    });

    it('never shows one user’s score or feedback through another’s profile', async () => {
      const owner = await signIn();
      const other = await signIn();
      const id = await addJob();
      await addScore(owner.profileId, id, 80);
      await owner.call('PUT', `/profiles/${owner.profileId}/jobs/${id}/feedback`, { action: 'saved' });

      expect((await listOf(other.call, other.profileId)).jobs).toEqual([]);
      const res = await other.call('GET', `/profiles/${other.profileId}/jobs/${id}`);
      expect(JobDetail.parse(await res.json())).toMatchObject({ score: null, feedback: null, reasons: [] });
    });
  });

  it('removes scores and feedback with the profile, and keeps the shared job', async () => {
    const { profileId, call } = await signIn();
    const id = await addJob();
    await addScore(profileId, id, 80);
    await call('PUT', `/profiles/${profileId}/jobs/${id}/feedback`, { action: 'saved' });
    await database.db.delete(profiles).where(eq(profiles.id, profileId));
    expect(await database.db.select().from(jobScores).where(eq(jobScores.profileId, profileId))).toEqual([]);
    expect(await database.db.select().from(jobFeedback).where(eq(jobFeedback.profileId, profileId))).toEqual([]);
    expect(await database.db.select().from(jobs).where(eq(jobs.id, id))).toHaveLength(1);
  });
});
