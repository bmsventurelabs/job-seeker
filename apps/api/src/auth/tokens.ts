import { errors, jwtVerify, SignJWT } from 'jose';
import { randomToken } from './crypto';

export const ACCESS_TOKEN_SECONDS = 15 * 60;

export interface AccessClaims {
  userId: string;
  sessionId: string;
}

/**
 * Access tokens: HS256 JWTs the api signs and checks itself (one issuer, one audience: the api's
 * public URL). They aren't looked up, so a revoked session's token works until it expires.
 */
export class AccessTokens {
  readonly #key: Uint8Array;
  readonly #url: string;

  constructor(secret: string, publicUrl: string) {
    this.#key = new TextEncoder().encode(secret);
    this.#url = publicUrl;
  }

  sign({ userId, sessionId }: AccessClaims, now = new Date()): Promise<string> {
    const iat = Math.floor(now.getTime() / 1000);
    return new SignJWT({ sid: sessionId })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(userId)
      .setIssuer(this.#url)
      .setAudience(this.#url)
      .setIssuedAt(iat)
      .setExpirationTime(iat + ACCESS_TOKEN_SECONDS)
      .sign(this.#key);
  }

  /** The claims, or null for anything not a live token from this api. */
  async verify(token: string, now = new Date()): Promise<AccessClaims | null> {
    try {
      const { payload } = await jwtVerify(token, this.#key, {
        algorithms: ['HS256'],
        issuer: this.#url,
        audience: this.#url,
        currentDate: now,
      });
      if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') return null;
      return { userId: payload.sub, sessionId: payload.sid };
    } catch (err) {
      if (err instanceof errors.JOSEError) return null;
      throw err;
    }
  }
}

// Refresh tokens are `<session id>.<secret>`: the id finds the session, the secret's hash must match its
// current one. Opaque to the desktop.
export function makeRefreshToken(sessionId: string): { token: string; secret: string } {
  const secret = randomToken();
  return { token: `${sessionId}.${secret}`, secret };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function parseRefreshToken(token: string): { sessionId: string; secret: string } | null {
  const dot = token.indexOf('.');
  if (dot < 0) return null;
  const sessionId = token.slice(0, dot);
  const secret = token.slice(dot + 1);
  if (!UUID.test(sessionId) || !/^[\w-]{43}$/.test(secret)) return null;
  return { sessionId, secret };
}
