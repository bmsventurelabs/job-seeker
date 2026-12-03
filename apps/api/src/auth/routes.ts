import { Email, ExchangeRequest, GoogleStartQuery, LogoutRequest, RefreshRequest } from '@job-crawler/contracts';
import type { TokenResponse } from '@job-crawler/contracts';
import type { Db } from '@job-crawler/db';
import { type Response, Router } from 'express';
import { jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';
import { readCookie } from '../cookies';
import { HttpError } from '../errors';
import { randomToken, safeEqual } from './crypto';
import type { GoogleAuth } from './google';
import { problemPage } from './pages';
import { perIp } from './rate-limit';
import { AuthStore } from './store';
import { ACCESS_TOKEN_SECONDS, AccessTokens } from './tokens';

export interface AuthDeps {
  db: Db;
  /** The api's own address as the browser reaches it (the Google callback, JWT iss/aud). */
  publicUrl: string;
  /** HS256 key for access tokens and the Google state cookie, at least 32 bytes. */
  jwtSecret: string;
  /** The extensions a sign-in may hand its code to. */
  extensionIds: string[];
  /** Absent until a Google OAuth client is configured: the Google routes then answer 503. */
  google?: GoogleAuth;
  now?: () => Date;
}

const GOOGLE_COOKIE = 'jobcrawler_google';
const GOOGLE_COOKIE_PATH = '/auth/google';
const GOOGLE_STATE_SECONDS = 600;
const GoogleState = z.object({ state: z.string(), verifier: z.string(), challenge: z.string(), extension: z.string() });
const GoogleCallbackQuery = z.object({
  state: z.string().max(200),
  code: z.string().max(2000).optional(),
  error: z.string().max(200).optional(),
});

/** Where a finished browser sign-in goes: launchWebAuthFlow's address for this extension, and nowhere else. */
function extensionRedirect(extension: string, params: Record<string, string>): string {
  return `https://${extension}.chromiumapp.org/?${new URLSearchParams(params)}`;
}

function sendPage(res: Response, status: number, html: string) {
  res.status(status).type('html').setHeader('Cache-Control', 'no-store').send(html);
}

export function authRoutes(deps: AuthDeps) {
  const now = deps.now ?? (() => new Date());
  const store = new AuthStore(deps.db);
  const tokens = new AccessTokens(deps.jwtSecret, deps.publicUrl);
  const stateKey = new TextEncoder().encode(deps.jwtSecret);
  const stateAudience = `${deps.publicUrl}#google-state`;
  const secureCookie = deps.publicUrl.startsWith('https://');

  async function issueTokens(userId: string, deviceName: string | undefined): Promise<TokenResponse> {
    const at = now();
    const { sessionId, refreshToken } = await store.createSession(userId, deviceName, at);
    return { accessToken: await tokens.sign({ userId, sessionId }, at), expiresIn: ACCESS_TOKEN_SECONDS, refreshToken };
  }

  const router = Router();

  // Google: the extension opens /start with launchWebAuthFlow; Google comes back to /callback.

  router.get('/auth/google/start', async (req, res) => {
    if (!deps.google) throw new HttpError(503, 'unavailable', 'Google sign-in is not set up');
    const { challenge, extension } = GoogleStartQuery.parse(req.query);
    if (!deps.extensionIds.includes(extension)) throw new HttpError(400, 'invalid_request', 'Unknown extension');
    const state = randomToken();
    const verifier = randomToken(48);
    const cookie = await new SignJWT({ state, verifier, challenge, extension })
      .setProtectedHeader({ alg: 'HS256' })
      .setAudience(stateAudience)
      .setExpirationTime(Math.floor(now().getTime() / 1000) + GOOGLE_STATE_SECONDS)
      .sign(stateKey);
    res.cookie(GOOGLE_COOKIE, cookie, {
      httpOnly: true,
      secure: secureCookie,
      sameSite: 'lax',
      path: GOOGLE_COOKIE_PATH,
      maxAge: GOOGLE_STATE_SECONDS * 1000,
    });
    res.redirect(302, deps.google.authorizationUrl(state, verifier).toString());
  });

  router.get('/auth/google/callback', async (req, res) => {
    if (!deps.google) throw new HttpError(503, 'unavailable', 'Google sign-in is not set up');
    const query = GoogleCallbackQuery.safeParse(req.query);
    const saved = await readGoogleState(readCookie(req.headers.cookie, GOOGLE_COOKIE));
    res.clearCookie(GOOGLE_COOKIE, { path: GOOGLE_COOKIE_PATH });
    if (!query.success || !saved || !safeEqual(query.data.state, saved.state)) {
      return sendPage(
        res,
        400,
        problemPage('Sign-in failed', 'This sign-in has expired. Go back to Job Crawler and try again.'),
      );
    }
    // Cancelled on Google's page: tell the extension so it stops waiting.
    if (query.data.error || !query.data.code) {
      return res.redirect(302, extensionRedirect(saved.extension, { error: query.data.error ?? 'no_code' }));
    }
    const who = await deps.google.identify(query.data.code, saved.verifier);
    if (!who.emailVerified) {
      return sendPage(res, 400, problemPage('Sign-in failed', 'This Google account has no verified email address.'));
    }
    const user = await store.userByGoogle(who.sub, Email.parse(who.email), { name: who.name, avatarUrl: who.picture });
    const code = await store.createLoginCode(user.id, saved.challenge, now());
    req.log.info({ userId: user.id }, 'google sign-in');
    res.redirect(302, extensionRedirect(saved.extension, { code }));
  });

  async function readGoogleState(cookie: string | undefined) {
    if (!cookie) return null;
    try {
      const { payload } = await jwtVerify(cookie, stateKey, {
        algorithms: ['HS256'],
        audience: stateAudience,
        currentDate: now(),
      });
      return GoogleState.parse(payload);
    } catch {
      return null;
    }
  }

  // Tokens.

  router.post('/auth/exchange', perIp(30, 15), async (req, res) => {
    const { code, verifier, deviceName } = ExchangeRequest.parse(req.body);
    const userId = await store.useLoginCode(code, verifier, now());
    if (!userId) throw new HttpError(400, 'invalid_grant', 'Wrong or expired sign-in code');
    res.json(await issueTokens(userId, deviceName));
  });

  router.post('/auth/refresh', perIp(120, 15), async (req, res) => {
    const { refreshToken } = RefreshRequest.parse(req.body);
    const at = now();
    const result = await store.rotate(refreshToken, at);
    if (!result.ok) {
      if (result.reason === 'reuse') req.log.warn('refresh token reused: session revoked');
      throw new HttpError(401, 'unauthorized', 'Sign in again');
    }
    const body: TokenResponse = {
      accessToken: await tokens.sign({ userId: result.userId, sessionId: result.sessionId }, at),
      expiresIn: ACCESS_TOKEN_SECONDS,
      refreshToken: result.refreshToken,
    };
    res.json(body);
  });

  router.post('/auth/logout', async (req, res) => {
    const { refreshToken } = LogoutRequest.parse(req.body);
    await store.revokeByToken(refreshToken, now());
    res.status(204).end();
  });

  return { router, tokens, store };
}
