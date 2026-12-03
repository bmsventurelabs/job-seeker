import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createDatabase, type Database, deleteSpentAuth, ping } from '@job-crawler/db';
import { createTestDatabase, postgresAvailable, type TestDatabase } from '@job-crawler/db/testing';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { createMastra } from '../mastra';
import { mastraRoutes } from '../mastra/routes';
import { pkceChallenge } from './crypto';
import type { GoogleAuth, GoogleIdentity } from './google';
import { ErrorResponse, PRIVACY_POLICY_VERSION } from '@job-crawler/contracts';

const available = await postgresAvailable();
const EXTENSION = 'a'.repeat(32);
const VERIFIER = 'v'.repeat(43);
const CHALLENGE = pkceChallenge(VERIFIER);

describe.skipIf(!available)('sign-in and Mastra (Postgres)', () => {
  let testDb: TestDatabase;
  let database: Database;
  let ai: ReturnType<typeof createMastra>;
  let server: Server;
  let base: string;
  let who: GoogleIdentity = { sub: 'g1', email: 'Ada@Example.com', emailVerified: true, name: 'Ada' };

  // Stands in for Google only: everything after it is real.
  const google: GoogleAuth = {
    authorizationUrl: (state) => new URL(`https://accounts.example/o?state=${state}`),
    identify: async () => who,
  };

  beforeAll(async () => {
    testDb = await createTestDatabase();
    database = createDatabase(testDb.url, { max: 3 });
    ai = createMastra(testDb.url, { db: database.db });
    const app = createApp({
      logger: pino({ level: 'silent' }),
      version: 'test',
      checkDb: () => ping(database.db),
      auth: {
        db: database.db,
        publicUrl: 'http://api.test',
        jwtSecret: 'x'.repeat(32),
        extensionIds: [EXTENSION],
        google,
      },
      mastra: await mastraRoutes(ai.mastra),
    });
    await new Promise<void>((resolve) => (server = app.listen(0, () => resolve())));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server?.close(resolve));
    await ai?.close();
    await database?.close();
    await testDb?.drop();
  });

  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, { headers, redirect: 'manual' });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  /** /start → (Google) → /callback → the redirect back to the extension. */
  async function browserSignIn(challenge = CHALLENGE) {
    const start = await get(`/auth/google/start?challenge=${challenge}&extension=${EXTENSION}`);
    expect(start.status).toBe(302);
    const cookie = start.headers.get('set-cookie')!.split(';')[0]!;
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    return get(`/auth/google/callback?state=${state}&code=from-google`, { cookie });
  }

  async function signIn() {
    const back = await browserSignIn();
    const code = new URL(back.headers.get('location')!).searchParams.get('code')!;
    const res = await post('/auth/exchange', { code, verifier: VERIFIER });
    expect(res.status).toBe(200);
    return (await res.json()) as { accessToken: string; refreshToken: string };
  }

  const bearer = (accessToken: string) => ({ authorization: `Bearer ${accessToken}` });

  /** Signed in, and agreed to the privacy policy, as the panel asks before anything else. */
  async function consentedSignIn() {
    const tokens = await signIn();
    expect((await post('/me/consent', { version: PRIVACY_POLICY_VERSION }, bearer(tokens.accessToken))).status).toBe(
      204,
    );
    return tokens;
  }

  it('answers /healthz with no sign-in', async () => {
    const res = await get('/healthz');
    expect(await res.json()).toEqual({ ok: true, service: 'api', version: 'test', db: 'ok' });
  });

  it('hands the code only to a listed extension', async () => {
    const other = 'b'.repeat(32);
    expect((await get(`/auth/google/start?challenge=${CHALLENGE}&extension=${other}`)).status).toBe(400);
    const back = await browserSignIn();
    expect(back.status).toBe(302);
    expect(back.headers.get('location')).toMatch(new RegExp(`^https://${EXTENSION}\\.chromiumapp\\.org/\\?code=`));
  });

  it('refuses a callback with no state cookie', async () => {
    expect((await get('/auth/google/callback?state=s&code=c')).status).toBe(400);
  });

  it('refuses a Google account with no verified email', async () => {
    who = { ...who, emailVerified: false };
    try {
      expect((await browserSignIn()).status).toBe(400);
    } finally {
      who = { ...who, emailVerified: true };
    }
  });

  it('signs in: the code and the verifier give tokens, and /me knows the user', async () => {
    const { accessToken } = await signIn();
    const res = await get('/me', bearer(accessToken));
    expect(await res.json()).toMatchObject({ email: 'ada@example.com', name: 'Ada' });
  });

  it('asks for consent to the privacy policy before anything else, but lets the person leave without it', async () => {
    const before = who;
    who = { ...who, sub: 'consent', email: 'grace@example.com' };
    try {
      const { accessToken } = await signIn();
      expect(await (await get('/me', bearer(accessToken))).json()).toMatchObject({ consented: false });
      const blocked = await get('/profiles', bearer(accessToken));
      expect(blocked.status).toBe(403);
      expect(ErrorResponse.parse(await blocked.json()).error.code).toBe('consent_required');
      expect((await post('/me/consent', { version: '2020-01-01' }, bearer(accessToken))).status).toBe(400);
      expect((await post('/me/consent', { version: PRIVACY_POLICY_VERSION }, bearer(accessToken))).status).toBe(204);
      expect(await (await get('/me', bearer(accessToken))).json()).toMatchObject({ consented: true });
      // Past the gate: this app has no profile routes mounted, so the next stop is a 404, not a 403.
      expect((await get('/profiles', bearer(accessToken))).status).toBe(404);
    } finally {
      who = before;
    }
  });

  it('burns a login code on a wrong verifier, and never accepts it twice', async () => {
    const back = await browserSignIn();
    const code = new URL(back.headers.get('location')!).searchParams.get('code')!;
    expect((await post('/auth/exchange', { code, verifier: 'w'.repeat(43) })).status).toBe(400);
    expect((await post('/auth/exchange', { code, verifier: VERIFIER })).status).toBe(400);
  });

  it('rotates the refresh token, and reusing an old one ends the session', async () => {
    const first = await signIn();
    const res = await post('/auth/refresh', { refreshToken: first.refreshToken });
    expect(res.status).toBe(200);
    const second = (await res.json()) as { refreshToken: string };
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect((await post('/auth/refresh', { refreshToken: first.refreshToken })).status).toBe(401);
    expect((await post('/auth/refresh', { refreshToken: second.refreshToken })).status).toBe(401);
  });

  it('logs out: the refresh token is dead', async () => {
    const { refreshToken } = await signIn();
    expect((await post('/auth/logout', { refreshToken })).status).toBe(204);
    expect((await post('/auth/refresh', { refreshToken })).status).toBe(401);
  });

  it('keeps spent auth rows until the daily cleanup', async () => {
    await signIn();
    const later = new Date(Date.now() + 2 * 86_400_000);
    expect((await deleteSpentAuth(database.db, later)).loginCodes).toBeGreaterThan(0);
  });

  describe('Mastra', () => {
    const PING = '/mastra/workflows/ping/start-async';

    it('refuses a call with no sign-in, or a made-up token', async () => {
      expect((await post(PING, { inputData: {} })).status).toBe(401);
      expect((await post(PING, { inputData: {} }, bearer('nonsense'))).status).toBe(401);
    });

    it('runs the workflow for the signed-in user and stores the run in Postgres', async () => {
      const { accessToken } = await consentedSignIn();
      const me = (await (await get('/me', bearer(accessToken))).json()) as { id: string };
      const res = await post(PING, { inputData: {} }, bearer(accessToken));
      expect(res.status).toBe(200);
      const run = (await res.json()) as { status: string; result: unknown };
      expect(run.status).toBe('success');
      expect(run.result).toEqual({ ok: true, userId: me.id });
      const { rows } = await database.pool.query(
        `select 1 from mastra.mastra_workflow_snapshot where workflow_name = 'ping'`,
      );
      expect(rows.length).toBeGreaterThan(0);
    });

    it('takes the user from the token, whatever the client claims', async () => {
      const { accessToken } = await consentedSignIn();
      const me = (await (await get('/me', bearer(accessToken))).json()) as { id: string };
      const forged = await post(
        `${PING}?requestContext=${encodeURIComponent(JSON.stringify({ userId: 'query' }))}`,
        { inputData: {}, requestContext: { userId: 'body' } },
        bearer(accessToken),
      );
      expect(((await forged.json()) as { result: unknown }).result).toEqual({ ok: true, userId: me.id });
    });

    it('hides the rest of Mastra’s routes, which would show other users’ runs', async () => {
      const { accessToken } = await consentedSignIn();
      for (const path of ['/mastra/workflows', '/mastra/workflows/ping/runs', '/mastra/agents', '/mastra/logs']) {
        expect((await get(path, bearer(accessToken))).status, path).toBe(404);
      }
    });
  });
});
