import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession } from './session';

const USER = {
  id: '6f1e0c52-3b1a-4c8e-9a55-0b6f9a2d1c11',
  email: 'a@example.com',
  name: null,
  avatarUrl: null,
  consented: true,
};
const tokens = (n: number) => ({ accessToken: `access-${n}`, expiresIn: 900, refreshToken: `refresh-${n}` });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function setup(api: (path: string, init: RequestInit) => Response | Promise<Response>) {
  const items = new Map<string, unknown>();
  const storage = {
    get: async (key: string) => (items.has(key) ? { [key]: items.get(key) } : {}),
    set: async (next: Record<string, unknown>) => void Object.entries(next).forEach(([k, v]) => items.set(k, v)),
    remove: async (key: string) => void items.delete(key),
  };
  let time = 1_000_000;
  const calls: string[] = [];
  const launchWebAuthFlow = vi.fn(
    async (_url: string): Promise<string | undefined> => 'https://x.chromiumapp.org/?code=c1',
  );
  const session = createSession({
    apiUrl: 'http://api.test',
    extensionId: 'a'.repeat(32),
    storage,
    launchWebAuthFlow,
    now: () => time,
    fetch: (async (url: string, init: RequestInit = {}) => {
      const path = url.replace('http://api.test', '');
      calls.push(path);
      return api(path, init);
    }) as typeof fetch,
  });
  return { session, items, calls, launchWebAuthFlow, advance: (ms: number) => (time += ms) };
}

describe('session', () => {
  let n: number;
  beforeEach(() => {
    n = 1;
  });

  const api = (path: string, init: RequestInit) => {
    if (path === '/auth/exchange') return json(tokens(n));
    if (path === '/auth/refresh') return json(tokens(++n));
    if (path === '/me') {
      const auth = new Headers(init.headers).get('authorization');
      return auth === `Bearer access-${n}` ? json(USER) : json({ error: { code: 'unauthorized', message: 'no' } }, 401);
    }
    return new Response(null, { status: 204 });
  };

  it('signs in through the auth flow with a PKCE challenge, sending the verifier only to the exchange', async () => {
    const sent: unknown[] = [];
    const { session, launchWebAuthFlow, items } = setup((path, init) => {
      if (path === '/auth/exchange') sent.push(JSON.parse(String(init.body)));
      return api(path, init);
    });
    expect(await session.signIn()).toEqual(USER);
    const url = new URL(launchWebAuthFlow.mock.calls[0]![0]);
    expect(url.pathname).toBe('/auth/google/start');
    expect(url.searchParams.get('extension')).toBe('a'.repeat(32));
    expect(url.searchParams.get('challenge')).toMatch(/^[\w-]{43}$/);
    expect(url.toString()).not.toContain((sent[0] as { verifier: string }).verifier);
    expect(sent[0]).toMatchObject({ code: 'c1' });
    expect(items.get('session')).toMatchObject({ refreshToken: 'refresh-1' });
  });

  it('reports a closed sign-in window as cancelled', async () => {
    const { session, launchWebAuthFlow } = setup(api);
    launchWebAuthFlow.mockRejectedValueOnce(new Error('closed'));
    await expect(session.signIn()).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('reports a sign-in with no code as cancelled', async () => {
    const { session, launchWebAuthFlow } = setup(api);
    launchWebAuthFlow.mockResolvedValueOnce('https://x.chromiumapp.org/?error=access_denied');
    await expect(session.signIn()).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('has no user before sign-in, and never calls the api for one', async () => {
    const { session, calls } = setup(api);
    expect(await session.get()).toBeNull();
    expect(calls).toEqual([]);
  });

  it('refreshes an access token about to expire, once for calls at the same time', async () => {
    const { session, calls, advance } = setup(api);
    await session.signIn();
    advance(890_000);
    expect(await Promise.all([session.get(), session.get()])).toEqual([USER, USER]);
    expect(calls.filter((p) => p === '/auth/refresh')).toHaveLength(1);
  });

  it('forgets the session when the refresh token is dead', async () => {
    const { session, items, advance } = setup((path, init) =>
      path === '/auth/refresh' ? json({ error: { code: 'unauthorized', message: 'no' } }, 401) : api(path, init),
    );
    await session.signIn();
    advance(890_000);
    expect(await session.get()).toBeNull();
    expect(items.has('session')).toBe(false);
  });

  it('signs out locally even when the api cannot be reached', async () => {
    const { session, items } = setup((path, init) => {
      if (path === '/auth/logout') throw new Error('offline');
      return api(path, init);
    });
    await session.signIn();
    await session.signOut();
    expect(items.has('session')).toBe(false);
  });

  describe('jobs', () => {
    const PROFILE = '11111111-1111-4111-8111-111111111111';
    const JOB = '22222222-2222-4222-8222-222222222222';
    const detail = {
      id: JOB,
      source: 'lever',
      url: 'https://jobs.example.com/1',
      applyUrl: 'https://jobs.example.com/1/apply',
      title: 'Accountant',
      company: 'Acme',
      location: 'Durban',
      remote: false,
      salaryMin: null,
      salaryMax: null,
      description: 'Keep the books.',
      postedAt: null,
      score: 70,
      tier: 'High',
      reasons: ['Ten years of bookkeeping'],
      missingKeywords: [],
      feedback: null,
      appliedOn: null,
    };

    function signedIn(handle: (path: string, init: RequestInit) => Response | undefined) {
      return setup((path, init) => handle(path, init) ?? api(path, init));
    }

    it('asks for a page of a profile with the token, and never another shape', async () => {
      const seen: RequestInit[] = [];
      const { session, calls } = signedIn((path, init) => {
        if (!path.startsWith('/profiles/')) return undefined;
        seen.push(init);
        return json({ jobs: [], counts: { all: 0, high: 0, saved: 0 } });
      });
      await session.signIn();
      const list = await session.listJobs({ profileId: PROFILE, filter: 'high', limit: 50, offset: 50 });
      expect(list.counts.all).toBe(0);
      expect(calls.at(-1)).toBe(`/profiles/${PROFILE}/jobs?filter=high&limit=50&offset=50`);
      expect(seen[0]!.headers).toMatchObject({ authorization: expect.stringMatching(/^Bearer /) });
    });

    it('reads one job', async () => {
      const { session } = signedIn((path) => (path.endsWith(`/jobs/${JOB}`) ? json(detail) : undefined));
      await session.signIn();
      expect((await session.getJob({ profileId: PROFILE, jobId: JOB })).title).toBe('Accountant');
    });

    it('refuses a job whose link is not a web page, as the panel would open it', async () => {
      const { session } = signedIn((path) =>
        path.endsWith(`/jobs/${JOB}`) ? json({ ...detail, applyUrl: 'javascript:alert(1)' }) : undefined,
      );
      await session.signIn();
      await expect(session.getJob({ profileId: PROFILE, jobId: JOB })).rejects.toThrow();
    });

    it('saves feedback with PUT and takes it back with DELETE', async () => {
      const seen: RequestInit[] = [];
      const { session, calls } = signedIn((path, init) => {
        if (!path.endsWith('/feedback')) return undefined;
        seen.push(init);
        return new Response(null, { status: 204 });
      });
      await session.signIn();
      await session.setJobFeedback({ profileId: PROFILE, jobId: JOB, action: 'saved' });
      await session.setJobFeedback({ profileId: PROFILE, jobId: JOB, action: null });
      expect(calls.at(-1)).toBe(`/profiles/${PROFILE}/jobs/${JOB}/feedback`);
      expect(seen[0]).toMatchObject({ method: 'PUT', body: '{"action":"saved"}' });
      expect(seen[1]).toMatchObject({ method: 'DELETE' });
    });

    it("passes on the api's message when feedback fails", async () => {
      const { session } = signedIn((path) =>
        path.endsWith('/feedback') ? json({ error: { code: 'not_found', message: 'No such job' } }, 404) : undefined,
      );
      await session.signIn();
      await expect(session.setJobFeedback({ profileId: PROFILE, jobId: JOB, action: 'saved' })).rejects.toMatchObject({
        code: 'failed',
        message: 'No such job',
      });
    });

    it('keeps the code when a limit is reached, so the panel can offer the upgrade', async () => {
      const { session } = signedIn((path) =>
        path.endsWith('/feedback')
          ? json({ error: { code: 'plan_limit', message: 'The free plan searches once a day.' } }, 402)
          : undefined,
      );
      await session.signIn();
      await expect(session.setJobFeedback({ profileId: PROFILE, jobId: JOB, action: 'saved' })).rejects.toMatchObject({
        code: 'plan_limit',
      });
    });
  });

  describe('profiles', () => {
    const ID = '33333333-3333-4333-8333-333333333333';
    const profile = {
      id: ID,
      name: 'Accountant',
      isActive: true,
      data: {
        basics: {
          fullName: null,
          email: null,
          phone: null,
          location: null,
          linkedinUrl: null,
          websiteUrl: null,
          summary: null,
        },
        roles: [],
        skills: [],
        experience: [],
        education: [],
        preferences: { expectedSalary: null, noticePeriod: null, allowedToWorkIn: [] },
      },
      missing: [],
      cvFileName: null,
      parseStatus: 'none',
      parseError: null,
      embedded: false,
      createdAt: '2026-11-08T05:00:00.000Z',
      updatedAt: '2026-11-08T05:00:00.000Z',
    };

    function recording() {
      const seen: { path: string; method?: string; body?: unknown }[] = [];
      const setupResult = setup((path, init) => {
        if (!path.startsWith('/profiles')) return api(path, init);
        seen.push({ path, method: init.method, body: init.body ? JSON.parse(init.body as string) : undefined });
        if (init.method === 'DELETE') return new Response(null, { status: 204 });
        if (path.endsWith('/cv'))
          return json({ url: 'http://bucket.test/cv', contentType: 'application/octet-stream' });
        if (path.endsWith('/cv/text') && seen.length > 1)
          return json({ error: { code: 'conflict', message: 'This profile is still being read from its CV' } }, 409);
        return json({ ...profile, parseStatus: path.includes('/cv') ? 'pending' : 'none' });
      });
      return { ...setupResult, seen };
    }

    it('makes, changes, activates and deletes a profile with the right calls', async () => {
      const { session, seen } = recording();
      await session.signIn();
      await session.createProfile({ name: 'Accountant' });
      await session.updateProfile({ profileId: ID, data: profile.data });
      await session.activateProfile({ profileId: ID });
      await session.deleteProfile({ profileId: ID });
      expect(seen).toEqual([
        { path: '/profiles', method: 'POST', body: { name: 'Accountant' } },
        { path: `/profiles/${ID}`, method: 'PATCH', body: { data: profile.data } },
        { path: `/profiles/${ID}/activate`, method: 'POST', body: {} },
        { path: `/profiles/${ID}`, method: 'DELETE', body: undefined },
      ]);
    });

    it('gets an upload URL, then says the file arrived', async () => {
      const { session, seen } = recording();
      await session.signIn();
      const upload = await session.cvUploadUrl({ profileId: ID, fileName: 'cv.pdf', size: 1234 });
      expect(upload.url).toBe('http://bucket.test/cv');
      expect((await session.cvUploaded({ profileId: ID, fileName: 'cv.pdf' })).parseStatus).toBe('pending');
      expect(seen.map(({ path, body }) => [path, body])).toEqual([
        [`/profiles/${ID}/cv`, { fileName: 'cv.pdf', size: 1234 }],
        [`/profiles/${ID}/cv/uploaded`, { fileName: 'cv.pdf' }],
      ]);
    });

    it("sends pasted text, and passes on the api's message when it can't be taken", async () => {
      const { session } = recording();
      await session.signIn();
      expect((await session.cvText({ profileId: ID, text: 'My CV' })).parseStatus).toBe('pending');
      await expect(session.cvText({ profileId: ID, text: 'My CV' })).rejects.toMatchObject({
        message: 'This profile is still being read from its CV',
      });
    });
  });
});
