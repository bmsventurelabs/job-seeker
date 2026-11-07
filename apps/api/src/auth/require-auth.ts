import type { RequestHandler } from 'express';
import { HttpError } from '../errors';
import type { AccessClaims, AccessTokens } from './tokens';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by requireAuth. */
      auth?: AccessClaims;
    }
  }
}

/** `Authorization: Bearer <access token>` or 401. Every route mounted after it needs a signed-in user. */
export function requireAuth(tokens: AccessTokens): RequestHandler {
  return async (req, _res, next) => {
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    const claims = token ? await tokens.verify(token) : null;
    if (!claims) throw new HttpError(401, 'unauthorized', 'Sign in again');
    req.auth = claims;
    next();
  };
}
