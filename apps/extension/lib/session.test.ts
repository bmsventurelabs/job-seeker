import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession } from './session';

const USER = { id: '6f1e0c52-3b1a-4c8e-9a55-0b6f9a2d1c11', email: 'a@example.com', name: null, avatarUrl: null };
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
});
