import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { EMPTY_PROFILE_DATA, ErrorResponse, MAX_CV_BYTES, Profile, ProfileList } from '@job-crawler/contracts';
import { createDatabase, type Database, ping, schema } from '@job-crawler/db';
import { createTestDatabase, postgresAvailable, type TestDatabase } from '@job-crawler/db/testing';
import type { Storage } from '@job-crawler/storage';
import { eq } from 'drizzle-orm';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { makeUnlimited } from '../test-billing';
import { CONSENTED } from '../test-consent';
import { AccessTokens } from '../auth/tokens';

const available = await postgresAvailable();
const SECRET = 'x'.repeat(32);
const PUBLIC_URL = 'http://api.test';

describe.skipIf(!available)('profiles (Postgres)', () => {
  let testDb: TestDatabase;
  let database: Database;
  let server: Server;
  let base: string;
  let time = new Date();
  const jobs: { name: string; data: unknown }[] = [];
  let failJobs = false;
  const objects = new Map<string, { size: number; body?: string }>();

  const storage = {
    bucket: 'test',
    presignPut: async (key, { contentType, contentLength }) =>
      `https://bucket.test/put/${key}?type=${contentType}&size=${contentLength}`,
    presignGet: async (key, options) => `https://bucket.test/get/${key}?expires=${options?.expiresIn}`,
    get: async () => null,
    head: async (key) => objects.get(key) ?? null,
    put: async (key, body) => void objects.set(key, { size: body.length, body: String(body) }),
    delete: async (key) => void objects.delete(key),
    deletePrefix: async () => 0,
    ensureBucket: async () => {},
    allowBrowserAccess: async () => {},
  } satisfies Storage;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    database = createDatabase(testDb.url, { max: 3 });
    const app = createApp({
      logger: pino({ level: 'silent' }),
      version: 'test',
      checkDb: () => ping(database.db),
      auth: { db: database.db, publicUrl: PUBLIC_URL, jwtSecret: SECRET, extensionIds: ['a'.repeat(32)] },
      profiles: {
        db: database.db,
        storage,
        now: () => time,
        sendJob: async (name, data) => {
          if (failJobs) throw new Error('queue down');
          jobs.push({ name, data });
          return 'job';
        },
      },
    });
    await new Promise<void>((resolve) => (server = app.listen(0, () => resolve())));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server?.close(resolve));
    await database?.close();
    await testDb?.drop();
  });

  beforeEach(() => {
    jobs.length = 0;
    failJobs = false;
    objects.clear();
    time = new Date();
  });

  /** On the unlimited plan unless asked: these tests are about many profiles, which the free plan doesn't have. */
  async function signIn({ free = false } = {}) {
    const [user] = await database.db
      .insert(schema.users)
      .values({ email: `${crypto.randomUUID()}@example.com`, ...CONSENTED })
      .returning();
    if (!free) await makeUnlimited(database.db, user!.id);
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
    return { id: user!.id, call };
  }
  type User = Awaited<ReturnType<typeof signIn>>;

  async function createProfile(user: User, name = 'Engineering') {
    const res = await user.call('POST', '/profiles', { name });
    expect(res.status).toBe(201);
    return Profile.parse(await res.json());
  }
  const list = async (user: User) => ProfileList.parse(await (await user.call('GET', '/profiles')).json()).profiles;
  const errorCode = async (res: Response) => ErrorResponse.parse(await res.json()).error.code;

  it('needs sign-in', async () => {
    expect((await fetch(`${base}/profiles`)).status).toBe(401);
  });

  it('keeps the free plan to one profile', async () => {
    const user = await signIn({ free: true });
    await createProfile(user);
    const res = await user.call('POST', '/profiles', { name: 'Second' });
    expect(res.status).toBe(402);
    expect(await errorCode(res)).toBe('plan_limit');
    expect(await list(user)).toHaveLength(1);
    await makeUnlimited(database.db, user.id);
    await createProfile(user, 'Second');
    expect(await list(user)).toHaveLength(2);
  });

  describe('many profiles, one active', () => {
    it('makes the first active, and flags every core field', async () => {
      const user = await signIn();
      const first = await createProfile(user, 'First');
      const second = await createProfile(user, 'Second');
      expect(first).toMatchObject({ isActive: true, parseStatus: 'none', embedded: false, data: EMPTY_PROFILE_DATA });
      expect(first.missing).toContain('basics.fullName');
      expect(second.isActive).toBe(false);
      expect((await list(user)).map((p) => p.name)).toEqual(['First', 'Second']);
    });

    it('switches the active one', async () => {
      const user = await signIn();
      const first = await createProfile(user);
      const second = await createProfile(user);
      const res = await user.call('POST', `/profiles/${second.id}/activate`);
      expect(Profile.parse(await res.json()).isActive).toBe(true);
      expect((await list(user)).map((p) => [p.id, p.isActive])).toEqual([
        [first.id, false],
        [second.id, true],
      ]);
    });

    it('stays at one active when many are created at once', async () => {
      const user = await signIn();
      await Promise.all(Array.from({ length: 8 }, () => createProfile(user)));
      expect((await list(user)).filter((p) => p.isActive)).toHaveLength(1);
    });

    it('hands active on when the active one is deleted, and removes its file', async () => {
      const user = await signIn();
      const first = await createProfile(user);
      const second = await createProfile(user);
      await user.call('POST', `/profiles/${first.id}/cv/text`, { text: 'My CV' });
      expect(objects.size).toBe(1);
      expect((await user.call('DELETE', `/profiles/${first.id}`)).status).toBe(204);
      expect(objects.size).toBe(0);
      expect((await list(user)).map((p) => [p.id, p.isActive])).toEqual([[second.id, true]]);
    });
  });

  describe('saving', () => {
    const data = {
      ...EMPTY_PROFILE_DATA,
      basics: { ...EMPTY_PROFILE_DATA.basics, fullName: 'Ada Lovelace' },
      skills: ['TypeScript'],
    };

    it('keeps the edits, updates the flags and queues the embedding', async () => {
      const user = await signIn();
      const { id } = await createProfile(user);
      const saved = Profile.parse(await (await user.call('PATCH', `/profiles/${id}`, { data })).json());
      expect(saved.data).toEqual(data);
      expect(saved.missing).not.toContain('basics.fullName');
      expect(saved.missing).not.toContain('skills');
      expect(saved.missing).toContain('basics.email');
      expect(jobs).toEqual([{ name: 'profile.embed', data: { profileId: id } }]);
    });

    it('drops the old vector, since it no longer matches', async () => {
      const user = await signIn();
      const { id } = await createProfile(user);
      await database.db
        .update(schema.profiles)
        .set({ embedding: Array.from({ length: 3072 }, () => 0.1) })
        .where(eq(schema.profiles.id, id));
      expect(Profile.parse(await (await user.call('GET', `/profiles/${id}`)).json()).embedded).toBe(true);
      const saved = Profile.parse(await (await user.call('PATCH', `/profiles/${id}`, { data })).json());
      expect(saved.embedded).toBe(false);
    });

    it('renames without touching the vector', async () => {
      const user = await signIn();
      const { id } = await createProfile(user);
      const saved = Profile.parse(await (await user.call('PATCH', `/profiles/${id}`, { name: 'New' })).json());
      expect(saved.name).toBe('New');
      expect(jobs).toEqual([]);
    });

    it('refuses bad input', async () => {
      const user = await signIn();
      const { id } = await createProfile(user);
      expect((await user.call('PATCH', `/profiles/${id}`, {})).status).toBe(400);
      expect((await user.call('PATCH', `/profiles/${id}`, { data: { skills: 'all' } })).status).toBe(400);
      expect((await user.call('POST', '/profiles', { name: '' })).status).toBe(400);
    });
  });

  describe('CV upload', () => {
    it('signs a PUT for the declared size, then queues the parse once the file has arrived', async () => {
      const user = await signIn();
      const { id } = await createProfile(user);
      const upload = await user.call('POST', `/profiles/${id}/cv`, { fileName: 'cv.PDF', size: 1234 });
      expect(upload.status).toBe(201);
      const { url, contentType } = (await upload.json()) as { url: string; contentType: string };
      expect(url).toContain(`cv/${user.id}/${id}/cv`);
      expect(url).toContain('size=1234');
      expect(contentType).toBe('application/octet-stream');
      expect(jobs).toEqual([]);

      objects.set(`cv/${user.id}/${id}/cv`, { size: 1234 });
      const done = await user.call('POST', `/profiles/${id}/cv/uploaded`, { fileName: 'cv.PDF' });
      expect(done.status).toBe(202);
      expect(Profile.parse(await done.json())).toMatchObject({ parseStatus: 'pending', cvFileName: 'cv.PDF' });
      expect(jobs).toEqual([{ name: 'cv.parse', data: { profileId: id } }]);
    });

    it('never gives out the bucket key', async () => {
      const user = await signIn();
      const { id } = await createProfile(user);
      const res = await user.call('POST', `/profiles/${id}/cv/text`, { text: 'My CV' });
      expect(await res.text()).not.toContain('cv/');
    });

    it('refuses other formats and oversized files', async () => {
      const user = await signIn();
      const { id } = await createProfile(user);
      const post = (body: unknown) => user.call('POST', `/profiles/${id}/cv`, body);
      expect((await post({ fileName: 'cv.exe', size: 10 })).status).toBe(400);
      expect((await post({ fileName: '.pdf', size: 10 })).status).toBe(400);
      expect((await post({ fileName: 'cv.pdf', size: MAX_CV_BYTES + 1 })).status).toBe(400);
    });

    it('refuses "uploaded" when no file arrived or it is too big', async () => {
      const user = await signIn();
      const { id } = await createProfile(user);
      const key = `cv/${user.id}/${id}/cv`;
      const uploaded = () => user.call('POST', `/profiles/${id}/cv/uploaded`, { fileName: 'cv.pdf' });
      expect((await uploaded()).status).toBe(400);
      objects.set(key, { size: MAX_CV_BYTES + 1 });
      expect((await uploaded()).status).toBe(400);
      expect(objects.has(key)).toBe(false);
      expect(jobs).toEqual([]);
    });

    it('takes pasted text through the same path, with no content in the job', async () => {
      const user = await signIn();
      const { id } = await createProfile(user);
      const res = await user.call('POST', `/profiles/${id}/cv/text`, { text: '  Ada Lovelace, engineer  ' });
      expect(Profile.parse(await res.json())).toMatchObject({ parseStatus: 'pending', cvFileName: 'pasted.txt' });
      expect(objects.get(`cv/${user.id}/${id}/cv`)?.body).toBe('Ada Lovelace, engineer');
      expect(jobs).toEqual([{ name: 'cv.parse', data: { profileId: id } }]);
    });

    it('links to the CV file for autofill, for a short while', async () => {
      const user = await signIn();
      const { id } = await createProfile(user);
      expect((await user.call('GET', `/profiles/${id}/cv/file`)).status).toBe(404);
      objects.set(`cv/${user.id}/${id}/cv`, { size: 1234 });
      await user.call('POST', `/profiles/${id}/cv/uploaded`, { fileName: 'Thandi CV.pdf' });
      const res = await user.call('GET', `/profiles/${id}/cv/file`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        url: `https://bucket.test/get/cv/${user.id}/${id}/cv?expires=120`,
        fileName: 'Thandi CV.pdf',
      });
    });

    it('has no file to attach for a pasted CV', async () => {
      const user = await signIn();
      const { id } = await createProfile(user);
      await user.call('POST', `/profiles/${id}/cv/text`, { text: 'My CV' });
      const res = await user.call('GET', `/profiles/${id}/cv/file`);
      expect(res.status).toBe(404);
      expect(await errorCode(res)).toBe('not_found');
    });

    it('refuses a new CV or edits while one is being read', async () => {
      const user = await signIn();
      const { id } = await createProfile(user);
      await user.call('POST', `/profiles/${id}/cv/text`, { text: 'My CV' });
      const again = await user.call('POST', `/profiles/${id}/cv/text`, { text: 'Another' });
      expect(again.status).toBe(409);
      expect(await errorCode(again)).toBe('conflict');
      expect((await user.call('POST', `/profiles/${id}/cv`, { fileName: 'cv.pdf', size: 5 })).status).toBe(409);
      expect((await user.call('PATCH', `/profiles/${id}`, { data: EMPTY_PROFILE_DATA })).status).toBe(409);
      // A rename is fine: the worker doesn't touch the name.
      expect((await user.call('PATCH', `/profiles/${id}`, { name: 'New' })).status).toBe(200);
      expect(jobs).toHaveLength(1);
    });

    it('lets a person start again when the worker died on their CV', async () => {
      const user = await signIn();
      const { id } = await createProfile(user);
      await user.call('POST', `/profiles/${id}/cv/text`, { text: 'My CV' });
      time = new Date(Date.now() + 61 * 60 * 1000);
      expect((await user.call('POST', `/profiles/${id}/cv/text`, { text: 'Again' })).status).toBe(202);
    });

    it('marks the profile failed when the job cannot be queued, so it is not stuck', async () => {
      const user = await signIn();
      const { id } = await createProfile(user);
      failJobs = true;
      expect((await user.call('POST', `/profiles/${id}/cv/text`, { text: 'My CV' })).status).toBe(500);
      const profile = Profile.parse(await (await user.call('GET', `/profiles/${id}`)).json());
      expect(profile.parseStatus).toBe('failed');
      expect(profile.parseError).toBeTruthy();
    });
  });

  // The plan's access rule, as in Side'ish: a route that names a profile answers 404 to anyone but its owner, and
  // changes nothing. A new route with an id in its path belongs here.
  describe('ownership', () => {
    const routes: [string, string, unknown?][] = [
      ['GET', '/profiles/:id'],
      ['PATCH', '/profiles/:id', { name: 'Stolen' }],
      ['PATCH', '/profiles/:id', { data: EMPTY_PROFILE_DATA }],
      ['POST', '/profiles/:id/activate'],
      ['DELETE', '/profiles/:id'],
      ['POST', '/profiles/:id/cv', { fileName: 'cv.pdf', size: 10 }],
      ['POST', '/profiles/:id/cv/uploaded', { fileName: 'cv.pdf' }],
      ['POST', '/profiles/:id/cv/text', { text: 'Stolen' }],
      ['GET', '/profiles/:id/cv/file'],
    ];

    it.each(routes)('%s %s answers 404 to anyone else and changes nothing', async (method, path, body) => {
      const owner = await signIn();
      const stranger = await signIn();
      const { id } = await createProfile(owner, 'Mine');
      const key = `cv/${owner.id}/${id}/cv`;
      objects.set(key, { size: 5, body: 'mine.' });
      const before = await owner.call('GET', `/profiles/${id}`).then((r) => r.json());

      const res = await stranger.call(method, path.replace(':id', id), body);
      expect(res.status).toBe(404);
      expect(await errorCode(res)).toBe('not_found');

      expect(await owner.call('GET', `/profiles/${id}`).then((r) => r.json())).toEqual(before);
      expect(objects.get(key)).toEqual({ size: 5, body: 'mine.' });
      expect(jobs).toEqual([]);
    });

    it('does not list anyone else', async () => {
      const owner = await signIn();
      await createProfile(owner);
      expect(await list(await signIn())).toEqual([]);
    });

    it.each(routes)('%s %s answers 404 to a malformed id', async (method, path, body) => {
      const user = await signIn();
      expect((await user.call(method, path.replace(':id', 'not-an-id'), body)).status).toBe(404);
    });
  });
});

describe.skipIf(!available)('profiles without a bucket (Postgres)', () => {
  it('answers 503 to uploads', async () => {
    const testDb = await createTestDatabase();
    const database = createDatabase(testDb.url, { max: 2 });
    const app = createApp({
      logger: pino({ level: 'silent' }),
      version: 'test',
      checkDb: async () => true,
      auth: { db: database.db, publicUrl: PUBLIC_URL, jwtSecret: SECRET, extensionIds: ['a'.repeat(32)] },
      profiles: { db: database.db, sendJob: async () => null },
    });
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    try {
      const [user] = await database.db
        .insert(schema.users)
        .values({ email: 'a@example.com', ...CONSENTED })
        .returning();
      const token = await new AccessTokens(SECRET, PUBLIC_URL).sign({
        userId: user!.id,
        sessionId: crypto.randomUUID(),
      });
      const res = await fetch(
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/profiles/${crypto.randomUUID()}/cv/text`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ text: 'x' }),
        },
      );
      expect(res.status).toBe(503);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await database.close();
      await testDb.drop();
    }
  });
});
